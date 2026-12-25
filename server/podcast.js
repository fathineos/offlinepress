// Podcasts as sources: the feed's <enclosure> is the audio file, downloaded
// as is (no yt-dlp needed) so episodes can be played offline.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Parser from 'rss-parser';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { config } from './config.js';
import { q } from './db.js';
import { proxyImage } from './extract.js';
import { makeVariants, mediaDir, pickEpisodes } from './youtube.js';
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

async function download(url, file) {
  const res = await fetch(url, { headers: { 'user-agent': config.userAgent }, redirect: 'follow', signal: AbortSignal.timeout(45 * 60e3) });
  if (!res.ok || !res.body) throw new Error(`audio HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('episode too big');
  let got = 0;
  const tmp = file + '.part';
  await pipeline(Readable.fromWeb(res.body), async function* (src) {
    for await (const chunk of src) {
      got += chunk.length;
      if (got > MAX_BYTES) throw new Error('episode too big');
      yield chunk;
    }
  }, fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return got;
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
 * episodes with their audio file (ERT εcho): turned into the same items an RSS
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

async function readFeed(site) {
  if (site.feedType === 'wordpress') return wordpressFeed(site);
  const res = await fetchWithTimeout(site.feed);
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  return parser.parseString(await res.text());
}

const episodeId = (it) => hash(it.guid || it.enclosure.url);
const storing = new Set(); // episode ids downloading now (a fetch and a request can't both)

/** Remember every episode the feed lists, so the app can offer the older ones too. */
function recordEpisodes(site, items, feed, cover) {
  const now = Date.now();
  for (const it of items) {
    q.upsertEpisode.run(episodeId(it), site.id, it.title || '', itemDate(it) || null,
      seconds(it.itunesDuration || it.itunes?.duration) || null, Number(it.enclosure.length) || null,
      JSON.stringify({ ...it, feedTitle: feed.title || site.name, cover: cover || null }), now);
  }
}

/** Download one episode and store it. Returns true when stored. */
export async function storeEpisode(site, it) {
  const id = episodeId(it);
  if (storing.has(id) || q.hasArticle.get(id)) return false;
  storing.add(id);
  try {
    const ext = extOf(it.enclosure);
    if (!ext) { q.markDead.run(it.enclosure.url, Date.now()); log(`  [${site.id}] skip ${it.title}: not mp3/m4a (${it.enclosure.type})`); return false; }
    const file = path.join(mediaDir, `${id}.${ext}`);
    const t0 = Date.now();
    const bytes = await download(it.enclosure.url, file);
    try { await makeVariants(file); } catch (e) { log(`  [${site.id}] smaller versions failed: ${e.message}`); }

    const html = tidy(DOMPurify.sanitize((it['content:encoded'] || it.content || ''), {
      FORBID_TAGS: ['style', 'form', 'iframe', 'video', 'audio', 'svg', 'img'], ALLOW_DATA_ATTR: false,
    }));
    const summary = (it.contentSnippet || '').replace(/\s+/g, ' ').trim();
    q.insertMediaArticle.run(id, site.id, it.link || it.enclosure.url, it.title, it.feedTitle || site.name,
      summary.slice(0, 300) || null, html, proxyImage(it.itunesImage?.$?.href || it.cover), site.lang || null,
      summary.split(' ').filter(Boolean).length, itemDate(it) || Date.now(), Date.now(),
      `media/${id}.${ext}`, TYPE[ext], bytes, seconds(it.itunesDuration || it.itunes?.duration) || await probeSeconds(file));
    log(`  [${site.id}] podcast ${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${it.title}`);
    return true;
  } catch (e) {
    q.putFailure.run(it.enclosure.url, Date.now());
    for (const f of fs.readdirSync(mediaDir)) if (f.startsWith(id)) fs.rmSync(path.join(mediaDir, f), { force: true });
    log(`  [${site.id}] skip ${it.title}: ${e.message}`);
    throw e;
  } finally {
    storing.delete(id);
  }
}

export async function fetchPodcastSite(site) {
  const feed = await readFeed(site);
  const cover = feed.itunes?.image || feed.image?.url;
  const all = feed.items.filter((it) => it.enclosure?.url);
  recordEpisodes(site, all, feed, cover);

  const items = pickEpisodes(site, all, episodeId, (it) => it.enclosure.url);
  let added = 0;
  for (const it of items) { // one at a time: big downloads
    try { if (await storeEpisode(site, { ...it, feedTitle: feed.title, cover })) added++; } catch { /* logged */ }
  }
  return added;
}
