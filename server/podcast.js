// Podcasts as sources: the feed's <enclosure> is the audio file, downloaded
// as is (no yt-dlp needed) so episodes can be played offline.
import fs from 'node:fs';
import { mediaTurn, poolOf } from './throttle.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Parser from 'rss-parser';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { config } from './config.js';
import { q, fillSlugs, indexEpisodeTitle, sourceLog } from './db.js';
import { proxyImage } from './images.js';
import { makeVariants, mediaDir, pickEpisodes, ytdlp } from './youtube.js';
import { fetchWithTimeout, hash, log, itemDate } from './util.js';

const { window } = new JSDOM('');
const DOMPurify = createDOMPurify(window);
const parser = new Parser({ customFields: { item: [['itunes:image', 'itunesImage'], ['itunes:duration', 'itunesDuration']] } });

const MAX_BYTES = 600 * 1048576; // ~10 hours of 128 kbps audio
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'm4a' };
const TYPE = { mp3: 'audio/mpeg', m4a: 'audio/mp4' };

/** "1:02:03", "62:03" or "3723" → seconds. */
function seconds(d) {
  if (!d) return 0;
  return String(d).split(':').reduce((s, p) => s * 60 + (Number(p) || 0), 0);
}

function extOf(enc) {
  if (enc.type === 'ytdlp') return 'm4a';
  const byType = EXT[(enc.type || '').toLowerCase()];
  if (byType) return byType;
  const m = /\.(mp3|m4a)(?:$|[?#])/i.exec(decodeURIComponent(enc.url));
  return m ? m[1].toLowerCase() : null;
}

/** Drop the empty paragraphs podcast hosts use as spacing; fix "www.x.gr" links. */
export const tidy = (html) => html
  .replace(/<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, '')
  .replace(/href="(www\.[^"]+)"/gi, 'href="https://$1"')
  .trim();

async function download(url, file, onBytes) {
  const res = await fetch(url, { headers: { 'user-agent': config.userAgent }, redirect: 'follow', signal: AbortSignal.timeout(45 * 60e3) });
  if (!res.ok || !res.body) throw new Error(`audio HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  if (total > MAX_BYTES) throw new Error('episode too big');
  let got = 0, told = 0;
  const tmp = file + '.part';
  await pipeline(Readable.fromWeb(res.body), async function* (src) {
    for await (const chunk of src) {
      got += chunk.length;
      if (got > MAX_BYTES) throw new Error('episode too big');
      if (onBytes && got - told > 256 * 1024) { told = got; onBytes(got, total); }
      yield chunk;
    }
  }, fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return got;
}

/** Audio from SoundCloud or Mixcloud (NTS), through yt-dlp, as m4a. */
async function downloadYtdlp(url, file) {
  const tmp = file.replace(/\.m4a$/, '.part.m4a');
  await ytdlp(['-f', 'bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio', '-x', '--audio-format', 'm4a',
    '--max-filesize', String(MAX_BYTES), '-o', tmp, url], 60 * 60e3);
  if (!fs.existsSync(tmp)) throw new Error('yt-dlp gave no file');
  fs.renameSync(tmp, file);
  return fs.statSync(file).size;
}

/** Length of an audio file in seconds, for feeds that don't give one. */
async function probeSeconds(file) {
  try {
    const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    return Math.round(Number(stdout) || 0);
  } catch { return 0; }
}

const text = (html) => { const d = window.document.createElement('div'); d.innerHTML = DOMPurify.sanitize(html || ''); return d.textContent.trim(); };

/**
 * Shows on a WordPress site whose RSS is empty but whose REST API lists the
 * episodes with their audio file: turned into the same items an RSS
 * feed gives. `feed` is the API's list URL, e.g. /wp-json/wp/v2/podcast?show=1182.
 */
async function wordpressFeed(site) {
  const url = new URL(site.feed);
  url.searchParams.set('per_page', '100'); // the most WordPress gives: older episodes for the list
  url.searchParams.set('_embed', 'wp:featuredmedia');
  const res = await fetchWithTimeout(url.href);
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  const posts = await res.json();
  return {
    title: site.name,
    items: posts.filter((p) => p.media_url && p.media_type === 'audio').map((p) => ({
      guid: p.guid?.rendered || p.link,
      title: text(p.title?.rendered),
      link: p.link,
      isoDate: p.date_gmt ? p.date_gmt + 'Z' : p.date,
      enclosure: { url: p.media_url, type: '' },
      'content:encoded': p.content?.rendered || '',
      contentSnippet: text(p.excerpt?.rendered),
      itunesImage: { $: { href: p._embedded?.['wp:featuredmedia']?.[0]?.source_url } },
      itunesDuration: p.acf?.media_duration || '',
    })),
  };
}

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * An NTS Radio show: its API lists the episodes (12 a page), and each one's
 * audio is on SoundCloud or Mixcloud, which yt-dlp downloads.
 * `feed` is the show's API URL, e.g. https://www.nts.live/api/v2/shows/<show>.
 */
async function ntsFeed(site) {
  const get = async (url) => {
    const res = await fetchWithTimeout(url);
    if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
    return res.json();
  };
  const show = await get(site.feed);
  const episodes = [];
  for (let offset = 0; offset < 1000; offset += 12) {
    const page = await get(`${site.feed}/episodes?offset=${offset}&limit=12`);
    episodes.push(...page.results);
    if (page.results.length < 12 || episodes.length >= page.metadata.resultset.count) break;
  }
  return {
    title: show.name || site.name,
    image: { url: show.media?.picture_large },
    items: episodes.filter((e) => e.status === 'published' && e.audio_sources?.[0]?.url).map((e) => {
      const day = new Date(e.broadcast).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
      return {
        guid: `nts:${e.show_alias}/${e.episode_alias}`,
        title: `${e.name} · ${day}`,
        link: `https://www.nts.live/shows/${e.show_alias}/episodes/${e.episode_alias}`,
        isoDate: e.broadcast,
        enclosure: { url: e.audio_sources[0].url, type: 'ytdlp' },
        'content:encoded': e.description_html || '',
        contentSnippet: e.description || '',
        itunesImage: { $: { href: e.media?.picture_large } },
        tracklist: `${site.feed.replace(/\/shows\/.*/, '')}/shows/${e.show_alias}/episodes/${e.episode_alias}/tracklist`,
      };
    }),
  };
}

/** NTS episodes: the tracklist, as a list under the description. */
async function tracklistHtml(it) {
  if (!it.tracklist) return '';
  try {
    const res = await fetchWithTimeout(it.tracklist);
    if (!res.ok) return '';
    const tracks = (await res.json()).results || [];
    if (!tracks.length) return '';
    return '<h3>Tracklist</h3><ol>' + tracks.map((t) => `<li>${esc(t.artist)} – ${esc(t.title)}</li>`).join('') + '</ol>';
  } catch { return ''; }
}

async function readFeed(site) {
  if (site.feedType === 'wordpress') return wordpressFeed(site);
  if (site.feedType === 'nts') return ntsFeed(site);
  const res = await fetchWithTimeout(site.feed);
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  return parser.parseString(await res.text());
}

const episodeId = (it) => hash(it.guid || it.enclosure.url);
const storing = new Set(); // episode ids downloading now (a fetch and a request can't both)
/** How far each episode being stored has got: id -> { phase: 'downloading' | 'converting', bytes, total, step, steps }. */
export const storeProgress = new Map();

/** Remember every episode the feed lists, so the app can offer the older ones too. */
function recordEpisodes(site, items, feed, cover) {
  const now = Date.now();
  for (const it of items) {
    q.upsertEpisode.run(episodeId(it), site.id, it.title || '', itemDate(it) || null,
      seconds(it.itunesDuration || it.itunes?.duration) || null, Number(it.enclosure.length) || null,
      JSON.stringify({ ...it, feedTitle: feed.title || site.name, cover: cover || null }), now);
    indexEpisodeTitle(episodeId(it), it.title || '');
  }
}

/**
 * A listed episode the server hasn't downloaded, shaped like an article (show
 * notes, picture, length) with no file yet: what the app shows before asking for it.
 */
export function episodePreview(site, e) {
  const it = JSON.parse(e.item);
  const summary = (it.contentSnippet || '').replace(/\s+/g, ' ').trim();
  return {
    id: e.id, siteId: site.id, url: it.link || it.enclosure?.url || site.url, title: e.title || it.title,
    byline: it.feedTitle || site.name, excerpt: summary.slice(0, 300) || null,
    content: tidy(DOMPurify.sanitize(it['content:encoded'] || it.content || '', {
      FORBID_TAGS: ['style', 'form', 'iframe', 'video', 'audio', 'svg', 'img'], ALLOW_DATA_ATTR: false,
    })),
    image: proxyImage(it.itunesImage?.$?.href || it.cover), lang: site.lang || null,
    publishedAt: e.published_at, fetchedAt: e.seen_at,
    // Streams from the podcast's host until downloaded (not those only yt-dlp can fetch).
    media: { url: null, streamUrl: !config.noExternal && it.enclosure?.type !== 'ytdlp' && /^https:\/\//.test(it.enclosure?.url || '') ? it.enclosure.url : null,
      type: TYPE[extOf(it.enclosure)] || 'audio/mpeg', bytes: e.bytes, duration: e.duration },
    preview: true,
  };
}

/** Download one episode and store it. Returns true when stored. */
export async function storeEpisode(site, it, why = 'run') {
  const id = episodeId(it);
  if (storing.has(id) || q.hasArticle.get(id)) return false;
  storing.add(id);
  // The audio host's limits (throttle.js): a run that may not now leaves it for the next one.
  let done, failure = null;
  try { done = await mediaTurn(it.enclosure.url, poolOf(why), site.id); } catch (e) {
    storing.delete(id);
    log(`  [${site.id}] later ${it.title}: ${e.message}`);
    sourceLog(site.id, null, 'later', { title: it.title, detail: e.message, why });
    throw e;
  }
  try {
    const ext = extOf(it.enclosure);
    if (!ext) { q.markDead.run(it.enclosure.url, Date.now()); log(`  [${site.id}] skip ${it.title}: not mp3/m4a (${it.enclosure.type})`); sourceLog(site.id, null, 'not-audio', { title: it.title, detail: it.enclosure.type, why }); return false; }
    const file = path.join(mediaDir, `${id}.${ext}`);
    const t0 = Date.now();
    // Who and what, for the admin area's "Server is working on".
    const who = { siteId: site.id, title: it.title || '', startedAt: Date.now() };
    storeProgress.set(id, { ...who, phase: 'downloading', bytes: 0, total: Number(it.enclosure.length) || 0 });
    const bytes = it.enclosure.type === 'ytdlp' ? await downloadYtdlp(it.enclosure.url, file)
      : await download(it.enclosure.url, file, (got, total) => storeProgress.set(id, { ...who, phase: 'downloading', bytes: got, total: total || Number(it.enclosure.length) || 0 }));
    try {
      await makeVariants(file, (step, steps) => storeProgress.set(id, { ...who, phase: 'converting', step, steps }));
    } catch (e) { log(`  [${site.id}] smaller versions failed: ${e.message}`); sourceLog(site.id, false, 'smaller-failed', { title: it.title, detail: e.message, why }); }

    const html = tidy(DOMPurify.sanitize((it['content:encoded'] || it.content || '') + await tracklistHtml(it), {
      FORBID_TAGS: ['style', 'form', 'iframe', 'video', 'audio', 'svg', 'img'], ALLOW_DATA_ATTR: false,
    }));
    const summary = (it.contentSnippet || '').replace(/\s+/g, ' ').trim();
    q.insertMediaArticle.run(id, site.id, it.link || it.enclosure.url, it.title, it.feedTitle || site.name,
      summary.slice(0, 300) || null, html, proxyImage(it.itunesImage?.$?.href || it.cover), site.lang || null,
      summary.split(' ').filter(Boolean).length, itemDate(it) || Date.now(), Date.now(),
      `media/${id}.${ext}`, TYPE[ext], bytes, seconds(it.itunesDuration || it.itunes?.duration) || await probeSeconds(file));
    fillSlugs();
    log(`  [${site.id}] podcast ${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${it.title}`);
    sourceLog(site.id, true, 'downloaded', { title: it.title, why, bytes, seconds: Math.round((Date.now() - t0) / 1000) });

    return true;
  } catch (e) {
    failure = e;
    q.putFailure.run(it.enclosure.url, Date.now());
    for (const f of fs.readdirSync(mediaDir)) if (f.startsWith(id)) fs.rmSync(path.join(mediaDir, f), { force: true });
    log(`  [${site.id}] skip ${it.title}: ${e.message}`);
    sourceLog(site.id, false, 'download-failed', { title: it.title, detail: e.message, why });
    throw e;
  } finally {
    storing.delete(id);
    storeProgress.delete(id);
    done(failure);
  }
}

/** Only the list of episodes (no downloads): for a show's page opened before its first run. */
export async function listPodcastSite(site) {
  const feed = await readFeed(site);
  recordEpisodes(site, feed.items.filter((it) => it.enclosure?.url), feed, feed.itunes?.image || feed.image?.url);
}

export async function fetchPodcastSite(site, why = 'run') {
  const feed = await readFeed(site);
  const cover = feed.itunes?.image || feed.image?.url;
  const all = feed.items.filter((it) => it.enclosure?.url);
  recordEpisodes(site, all, feed, cover);

  const items = pickEpisodes(site, all, episodeId, (it) => it.enclosure.url);
  let added = 0;
  for (const it of items) { // one at a time: big downloads
    try { if (await storeEpisode(site, { ...it, feedTitle: feed.title, cover }, why)) added++; } catch (e) { if (e.later) break; /* logged */ }
  }
  return added;
}
