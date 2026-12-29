// YouTube channels as sources: the channel's RSS feed lists new videos and
// yt-dlp downloads them (video or audio only) so they can be watched offline.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Parser from 'rss-parser';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { config, mayGoOnline } from './config.js';
import { q, fillSlugs } from './db.js';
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
function descriptionHtml(text) {
  const html = text.trim().split(/\n{2,}/).map((para) =>
    '<p>' + esc(para).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`).replace(/\n/g, '<br>') + '</p>',
  ).join('');
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}

export async function fetchYouTubeSite(site) {
  const res = await fetchWithTimeout(site.feed);
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  const feed = await parser.parseString(await res.text());
  const kind = site.media === 'audio' ? 'audio' : 'video';
  const items = pickEpisodes(site, feed.items.filter((it) => it.link), (it) => hash(it.link), (it) => it.link);
  if (items.length) await maybeUpdate();

  let added = 0;
  for (const it of items) { // one at a time: these are big downloads
    const id = hash(it.link);
    try {
      const info = JSON.parse(await ytdlp(['-J', it.link], 120e3));
      if (info.live_status === 'is_upcoming' || info.live_status === 'is_live') {
        log(`  [${site.id}] ${it.link}: live/upcoming, later`);
        continue; // not a failure: try again next run
      }
      if ((info.duration || 0) < MIN_SECONDS) { q.markDead.run(it.link, Date.now()); continue; }

      const ext = kind === 'video' ? 'mp4' : 'm4a';
      const file = path.join(mediaDir, `${id}.${ext}`);
      const t0 = Date.now();
      await ytdlp(['-f', FORMATS[kind], ...(kind === 'video' ? ['--merge-output-format', 'mp4'] : []),
        '-o', path.join(mediaDir, `${id}.%(ext)s`), it.link], 45 * 60e3);
      if (!fs.existsSync(file)) throw new Error('download produced no ' + ext);
      const bytes = fs.statSync(file).size;
      // Before the article is published, so phones on low/medium quality find them ready.
      // If it fails the full version still goes out; makeMissingVariants retries later.
      try { await makeVariants(file); } catch (e) { log(`  [${site.id}] smaller versions failed: ${e.message}`); }

      const thumb = info.thumbnails?.filter((t) => t.url && /\.(jpg|webp)/.test(t.url) && (t.width || 0) <= 1280).sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url
        || it.mediaGroup?.['media:thumbnail']?.[0]?.$?.url;
      const description = info.description || '';
      q.insertMediaArticle.run(id, site.id, it.link, info.title || it.title, info.channel || site.name,
        description.replace(/\s+/g, ' ').trim().slice(0, 300) || null, descriptionHtml(description),
        proxyImage(thumb), site.lang || null, description.split(/\s+/).filter(Boolean).length,
        (info.timestamp ? info.timestamp * 1000 : itemDate(it)) || Date.now(), Date.now(),
        `media/${id}.${ext}`, kind === 'video' ? 'video/mp4' : 'audio/mp4', bytes, Math.round(info.duration || 0));
      fillSlugs();
      added++;
      log(`  [${site.id}] ${kind} ${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${info.title}`);
    } catch (e) {
      // Age-restricted or members-only videos need a signed-in account: never retry.
      if (/confirm your age|members-only|Join this channel|Private video/i.test(e.message)) q.markDead.run(it.link, Date.now());
      else q.putFailure.run(it.link, Date.now());
      for (const f of fs.readdirSync(mediaDir)) if (f.startsWith(id)) fs.rmSync(path.join(mediaDir, f), { force: true });
      log(`  [${site.id}] skip ${it.link}: ${e.message}`);
    }
  }
  return added;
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
