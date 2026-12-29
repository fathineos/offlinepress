// YouTube channels as sources: the channel's RSS feed lists new videos and
// yt-dlp downloads them (video or audio only) so they can be watched offline.
import fs from 'node:fs';
import { mediaTurn, poolOf } from './throttle.js';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Parser from 'rss-parser';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { config, mayGoOnline } from './config.js';
import { q, fillSlugs, indexEpisodeTitle, sourceLog } from './db.js';
import { proxyImage } from './images.js';
import { fetchWithTimeout, hash, log, itemDate } from './util.js';

export const mediaDir = path.join(config.dataDir, 'media');
fs.mkdirSync(mediaDir, { recursive: true });

const DOMPurify = createDOMPurify(new JSDOM('').window);
const parser = new Parser({
  customFields: { item: [['yt:videoId', 'videoId'], ['media:group', 'mediaGroup']] },
});

// 360p video + low-bitrate AAC merged to mp4 (~100 MB/hour); the progressive
// 360p stream as fallback. Audio-only is HE-AAC (~23 MB/hour).
const FORMATS = {
  // H.264 only: every phone decodes it in hardware (AV1/VP9 often not).
  video: 'bv[height<=360][vcodec^=avc1][protocol=https]+ba[ext=m4a][abr<=70]/bv[height<=360][vcodec^=avc1][protocol=https]+ba[ext=m4a]/18',
  audio: 'ba[ext=m4a][abr<=70]/ba[ext=m4a]',
};
// Smaller versions for the app's "Download quality" setting, re-encoded here
// from the download (which is "high"). For a talk show, per hour: video
// ~100 MB high, ~70 medium, ~35 low; podcasts ~30 MB medium, ~12 low.
const x264 = (height, fps, crf) => ['-vf', `scale=-2:${height},fps=${fps}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-profile:v', 'main'];
const aac = (kbps, channels) => ['-c:a', 'aac', '-b:a', `${kbps}k`, '-ac', String(channels), '-movflags', '+faststart'];
export const MEDIA_VARIANTS = {
  medium: { video: [...x264(360, 20, 32), ...aac(48, 1)], audio: ['-vn', ...aac(64, 2)] },
  low: { video: [...x264(240, 15, 32), ...aac(32, 1)], audio: ['-vn', ...aac(32, 1)] },
};
const MIN_SECONDS = 90; // skip Shorts
const RETRY_LIMIT = 3;

function run(cmd, args, timeoutMs) {
  // yt-dlp only ever talks to other servers (downloads, its own updates).
  if (!mayGoOnline() && cmd === config.ytdlp) return Promise.reject(new Error('no outside requests here (NO_EXTERNAL): yt-dlp'));
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else reject(new Error((err.trim().split('\n').filter((l) => /ERROR/.test(l)).pop() || err.trim().split('\n').pop() || `exit ${code}`).slice(0, 300)));
    });
  });
}

export const ytdlp = (args, timeoutMs) => run(config.ytdlp, ['--js-runtimes', 'node', '--no-progress', '--no-playlist', ...args], timeoutMs);

let lastUpdate = 0;
/** The standalone yt-dlp binary can update itself; YouTube changes often. */
async function maybeUpdate() {
  if (Date.now() - lastUpdate < 86400e3) return;
  lastUpdate = Date.now();
  try { log('yt-dlp: ' + (await run(config.ytdlp, ['-U'], 120e3)).trim().split('\n').pop()); }
  catch (e) { log('yt-dlp update failed: ' + e.message); }
}

/** ("media/<id>.mp4", "low") → "<id>.low.mp4" (audio: "<id>.low.m4a"): a smaller version's file name. */
export const variantName = (name, quality) => path.basename(name)
  .replace(/\.(mp4|m4a|mp3)$/, (_, ext) => `.${quality}.${ext === 'mp4' ? 'mp4' : 'm4a'}`);

/** Make the smaller versions of a downloaded file (each skipped if it exists). */
export async function makeVariants(file, onStep) {
  const all = Object.keys(MEDIA_VARIANTS);
  for (const [i, quality] of all.entries()) { onStep?.(i, all.length); await makeVariant(file, quality); }
}

const making = new Map(); // output file -> its encode, so two callers share one

function makeVariant(file, quality) {
  const out = path.join(mediaDir, variantName(file, quality));
  if (!making.has(out)) making.set(out, encode(file, quality, out).finally(() => making.delete(out)));
  return making.get(out);
}

// ffmpeg is the heaviest work the server does: at most ENCODE_CONCURRENCY at
// once (each niced, so news extraction and phones come first).
let encoding = 0;
const encodeQueue = [];
function slot() {
  if (encoding < config.encodes) { encoding++; return Promise.resolve(); }
  return new Promise((resolve) => encodeQueue.push(resolve)); // handed a slot by release()
}
function release() {
  const nextInLine = encodeQueue.shift();
  if (nextInLine) nextInLine(); else encoding--;
}

async function encode(file, quality, out) {
  if (fs.existsSync(out)) return fs.statSync(out).size;
  await slot();
  try { return await encodeNow(file, quality, out); } finally { release(); }
}

async function encodeNow(file, quality, out) {
  if (fs.existsSync(out)) return fs.statSync(out).size;
  const tmp = out.replace(/(\.\w+)$/, '.tmp$1');
  const t0 = Date.now();
  try {
    await run('nice', ['-n', '10', 'ffmpeg', '-v', 'error', '-y', '-i', file, '-threads', '4',
      ...MEDIA_VARIANTS[quality][file.endsWith('.mp4') ? 'video' : 'audio'], tmp], 60 * 60e3);
    fs.renameSync(tmp, out);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const bytes = fs.statSync(out).size;
  log(`  ${quality} version ${(bytes / 1048576).toFixed(0)} MB (from ${(fs.statSync(file).size / 1048576).toFixed(0)}) in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  return bytes;
}

/** Smaller versions for stored episodes that are missing one (older downloads, failures). */
export async function makeMissingVariants() {
  for (const { media_url } of q.mediaFiles.all()) {
    const file = path.join(mediaDir, path.basename(media_url));
    if (!fs.existsSync(file)) continue;
    try { await makeVariants(file); } catch (e) { log(`smaller versions of ${media_url} failed: ${e.message}`); }
  }
}

/**
 * The feed items to download so the show has its newest N episodes: newest
 * first, counting ones already stored, skipping ones that keep failing.
 */
export function pickEpisodes(site, items, idOf, failKey) {
  const n = site.maxItems || config.episodesPerShow;
  const sorted = [...items].sort((a, b) => (itemDate(b) || 0) - (itemDate(a) || 0));
  const out = [];
  let have = 0;
  for (const it of sorted) {
    if (have >= n) break;
    if (q.hasArticle.get(idOf(it))) { have++; continue; }
    const f = q.getFailure.get(failKey(it));
    if (f && f.attempts >= RETRY_LIMIT) continue;
    out.push(it);
    have++;
  }
  return out;
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Plain-text YouTube description → safe HTML paragraphs with links. */
export function descriptionHtml(text) {
  const html = text.trim().split(/\n{2,}/).map((para) =>
    '<p>' + esc(para).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`).replace(/\n/g, '<br>') + '</p>',
  ).join('');
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}

/** The page YouTube shows for a source's feed: the playlist, or the channel's videos. */
export function youtubePage(feed) {
  const pl = /[?&]playlist_id=([\w-]+)/.exec(feed)?.[1];
  if (pl) return `https://www.youtube.com/playlist?list=${pl}`;
  const ch = /[?&]channel_id=(UC[\w-]+)/.exec(feed)?.[1];
  return ch ? `https://www.youtube.com/channel/${ch}/videos` : null;
}

const LIST_MAX = 200; // a channel's newest; a playlist this long is rare
/**
 * Everything a playlist or channel has (its newest LIST_MAX), as yt-dlp lists it
 * without opening each video: {title, description, entries: [{id, title, duration}]}.
 * The feed gives only the newest 15, and no description.
 */
export async function listVideos(feed, n = LIST_MAX) {
  const page = youtubePage(feed);
  if (!page) return null;
  const out = await run(config.ytdlp, ['--js-runtimes', 'node', '--flat-playlist', '-J', '--playlist-end', String(n), page], 120e3);
  const j = JSON.parse(out);
  return {
    title: j.title || null,
    description: j.description || null,
    entries: (j.entries || []).filter((e) => e.id && e.title && !/^\[(private|deleted) video\]$/i.test(e.title))
      .map((e) => ({ id: e.id, title: e.title, duration: e.duration || null })),
  };
}

const watchUrl = (videoId) => `https://www.youtube.com/watch?v=${videoId}`;

/**
 * Remember every video the source has (stored or not), as podcasts do, so the
 * app can list them all and ask for older ones. In the playlist's order: the
 * feed's newest have dates, older ones only their place.
 */
function recordVideos(site, feedItems, listing) {
  const now = Date.now();
  const byLink = new Map(feedItems.map((it) => [it.link, it]));
  const rows = listing?.entries.map((e) => ({ link: watchUrl(e.id), title: e.title, duration: e.duration })) || [];
  for (const it of feedItems) if (!rows.some((r) => r.link === it.link)) rows.push({ link: it.link, title: it.title });
  for (const r of rows) {
    const it = byLink.get(r.link);
    const item = {
      link: r.link, title: it?.title || r.title, isoDate: it?.isoDate || null,
      description: it?.mediaGroup?.['media:description']?.[0] || null,
      thumb: it?.mediaGroup?.['media:thumbnail']?.[0]?.$?.url || `https://i.ytimg.com/vi/${new URL(r.link).searchParams.get('v')}/hqdefault.jpg`,
    };
    const id = hash(r.link);
    q.upsertEpisode.run(id, site.id, item.title || '', (it && itemDate(it)) || null, r.duration || null, null, JSON.stringify(item), now);
    indexEpisodeTitle(id, item.title || '');
  }
  return rows.length;
}

/** A video listed but not downloaded, shaped like an article: what the app shows before asking for it. */
export function videoPreview(site, e) {
  const it = JSON.parse(e.item);
  const text = it.description || '';
  return {
    id: e.id, siteId: site.id, url: it.link, title: e.title || it.title, byline: site.name,
    excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 300) || null, content: text ? descriptionHtml(text) : '',
    image: proxyImage(it.thumb), lang: site.lang || null, publishedAt: e.published_at, fetchedAt: e.seen_at,
    media: { url: null, streamUrl: null, type: site.media === 'audio' ? 'audio/mp4' : 'video/mp4', bytes: null, duration: e.duration },
    preview: true,
  };
}

export const videoProgress = new Map(); // id -> {phase, …}, while one asked for is being got

/** Download one video (or its audio) and store it as an article. Returns true when stored. */
export async function storeVideo(site, it, why = 'run') {
  const kind = site.media === 'audio' ? 'audio' : 'video';
  const id = hash(it.link);
  if (q.hasArticle.get(id)) return false;
  // YouTube's limits (throttle.js): a run that may not now leaves it for the next one.
  let done, failure = null;
  try { done = await mediaTurn(it.link, poolOf(why), site.id); } catch (e) {
    log(`  [${site.id}] later ${it.link}: ${e.message}`);
    sourceLog(site.id, null, 'later', { title: it.title || it.link, detail: e.message, why });
    throw e;
  }
  try {
    const who = { siteId: site.id, title: it.title || '', startedAt: Date.now() };
    videoProgress.set(id, { ...who, phase: 'starting' });
    // With our format, so its sizes are those of what we download.
    const info = JSON.parse(await ytdlp(['-J', '-f', FORMATS[kind], it.link], 120e3));
    // yt-dlp says how big it will be (about); the bytes so far are its part files (activity()).
    const fmts = info.requested_formats || [info];
    videoProgress.set(id, { ...who, title: info.title || who.title, phase: 'downloading',
      total: fmts.reduce((t, f) => t + (f.filesize || f.filesize_approx || 0), 0) || info.filesize_approx || 0 });
    if (info.live_status === 'is_upcoming' || info.live_status === 'is_live') {
      log(`  [${site.id}] ${it.link}: live/upcoming, later`);
      sourceLog(site.id, null, 'later', { title: info.title || it.title, why });
      return false; // not a failure: try again next run
    }
    if ((info.duration || 0) < MIN_SECONDS) { q.markDead.run(it.link, Date.now()); sourceLog(site.id, null, 'short', { title: info.title || it.title, why }); return false; }

    const ext = kind === 'video' ? 'mp4' : 'm4a';
    const file = path.join(mediaDir, `${id}.${ext}`);
    const t0 = Date.now();
    await ytdlp(['-f', FORMATS[kind], ...(kind === 'video' ? ['--merge-output-format', 'mp4'] : []),
      '-o', path.join(mediaDir, `${id}.%(ext)s`), it.link], 45 * 60e3);
    if (!fs.existsSync(file)) throw new Error('download produced no ' + ext);
    const bytes = fs.statSync(file).size;
    // Before the article is published, so phones on low/medium quality find them ready.
    // If it fails the full version still goes out; makeMissingVariants retries later.
    try {
      await makeVariants(file, (step, steps) => videoProgress.set(id, { ...who, title: info.title || who.title, phase: 'converting', step, steps }));
    } catch (e) { log(`  [${site.id}] smaller versions failed: ${e.message}`); sourceLog(site.id, false, 'smaller-failed', { title: info.title || it.title, detail: e.message, why }); }

    const thumb = info.thumbnails?.filter((t) => t.url && /\.(jpg|webp)/.test(t.url) && (t.width || 0) <= 1280).sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url
      || it.mediaGroup?.['media:thumbnail']?.[0]?.$?.url || it.thumb;
    const description = info.description || '';
    q.insertMediaArticle.run(id, site.id, it.link, info.title || it.title, info.channel || site.name,
      description.replace(/\s+/g, ' ').trim().slice(0, 300) || null, descriptionHtml(description),
      proxyImage(thumb), site.lang || null, description.split(/\s+/).filter(Boolean).length,
      (info.timestamp ? info.timestamp * 1000 : itemDate(it)) || Date.now(), Date.now(),
      `media/${id}.${ext}`, kind === 'video' ? 'video/mp4' : 'audio/mp4', bytes, Math.round(info.duration || 0));
    fillSlugs();
    log(`  [${site.id}] ${kind} ${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${info.title}`);
    sourceLog(site.id, true, 'downloaded', { title: info.title || it.title, why, bytes, seconds: Math.round((Date.now() - t0) / 1000) });
    return true;
  } catch (e) {
    failure = e;
    // Age-restricted or members-only videos need a signed-in account: never retry.
    if (/confirm your age|members-only|Join this channel|Private video/i.test(e.message)) q.markDead.run(it.link, Date.now());
    else q.putFailure.run(it.link, Date.now());
    for (const f of fs.readdirSync(mediaDir)) if (f.startsWith(id)) fs.rmSync(path.join(mediaDir, f), { force: true });
    log(`  [${site.id}] skip ${it.link}: ${e.message}`);
    sourceLog(site.id, false, 'download-failed', { title: videoProgress.get(id)?.title || it.title || it.link, detail: e.message, why });
    throw e;
  } finally {
    videoProgress.delete(id);
    done(failure);
  }
}

/**
 * A run for one channel or playlist: list every video it has, and download the
 * newest few (maxItems). Returns {added, listing} (listing: null if yt-dlp couldn't list it).
 */
/** The feed (dates, the newest 15) and yt-dlp's list (all of them), recorded: either will do. */
async function readAndRecord(site, why) {
  let feedItems = [], feedError = null, listing = null;
  try {
    const res = await fetchWithTimeout(site.feed);
    if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
    feedItems = (await parser.parseString(await res.text())).items.filter((it) => it.link);
  } catch (e) { feedError = e; }
  await maybeUpdate();
  try { listing = await listVideos(site.feed); } catch (e) {
    log(`  [${site.id}] could not list its videos: ${e.message}`);
    sourceLog(site.id, false, 'list-failed', { detail: e.message, why });
  }
  if (feedError && !listing) throw feedError;
  const listed = recordVideos(site, feedItems, listing);
  log(`  [${site.id}] lists ${listed} videos${feedError ? ` (feed: ${feedError.message})` : ''}`);
  if (feedError) sourceLog(site.id, null, 'feed-failed', { detail: `${feedError.message}; ${listed}`, why });
  return { feedItems, listing };
}

/** Only the list of videos (no downloads): for a channel's page opened before its first run. */
export const listYouTubeSite = (site) => readAndRecord(site, 'request');

export async function fetchYouTubeSite(site, why = 'run') {
  const { feedItems, listing } = await readAndRecord(site, why);
  // Without the feed, the newest from the list (a channel's come newest first, as most playlists' do).
  const items = pickEpisodes(site, feedItems.length ? feedItems : listing.entries.map((e) => ({ link: watchUrl(e.id), title: e.title })),
    (it) => hash(it.link), (it) => it.link);

  let added = 0;
  for (const it of items) { // one at a time: these are big downloads
    try { if (await storeVideo(site, it, why)) added++; } catch (e) { if (e.later) break; /* logged; tried again next run */ }
  }
  return { added, listing };
}

/** Delete media files no stored article points to (pruned rows, partial downloads). */
export function pruneMedia() {
  const keep = new Set(q.mediaFiles.all().flatMap((r) => [path.basename(r.media_url),
    ...Object.keys(MEDIA_VARIANTS).map((v) => variantName(r.media_url, v))]));
  // Files changed in the last half hour may belong to a download still under
  // way (an episode a device asked for, its smaller versions): next time.
  const recent = Date.now() - 30 * 60e3;
  let n = 0;
  for (const f of fs.readdirSync(mediaDir)) {
    if (keep.has(f)) continue;
    const file = path.join(mediaDir, f);
    try { if (fs.statSync(file).mtimeMs > recent) continue; } catch { continue; }
    fs.rmSync(file, { force: true, recursive: true });
    n++;
  }
  return n;
}
