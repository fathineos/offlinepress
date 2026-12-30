import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config, online } from './config.js';
import { db, q } from './db.js';
import { fetchWithTimeout, hash, log } from './util.js';

const dir = path.join(config.dataDir, 'images');
fs.mkdirSync(dir, { recursive: true });

sharp.cache(false);
sharp.concurrency(2);

/**
 * Sizes served to phones, chosen with the app's "Download quality" setting.
 * "high" looks the same as the original on a phone screen. Phones never get
 * the original, so the server deletes it once all three are made.
 */
export const QUALITIES = {
  high: { width: 1080, quality: 70 },
  medium: { width: 720, quality: 55 },
  low: { width: 480, quality: 40 },
};

/** Register an absolute image URL and return the proxy path the client will use. */
export function proxyImage(absUrl) {
  if (!absUrl || !/^https?:\/\//i.test(absUrl)) return null;
  const h = hash(absUrl);
  q.putImage.run(h, absUrl, Date.now());
  prepareImages([h]);
  return `img/${h}`;
}

const inflight = new Map();

function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().catch((e) => { log(`img ${key}: ${e.message}`); return null; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const cached = (file) => fs.existsSync(file) && fs.existsSync(file + '.type')
  ? { file, type: fs.readFileSync(file + '.type', 'utf8') } : null;

function write(file, buf, type) {
  fs.writeFileSync(file + '.tmp', buf);
  fs.renameSync(file + '.tmp', file);
  fs.writeFileSync(file + '.type', type);
  return { file, type };
}

const variantFile = (h, quality) => path.join(dir, `${h}.${quality}`);
const hasAll = (h) => Object.keys(QUALITIES).every((v) => cached(variantFile(h, v)));

/** Download the original as the site serves it. Only URLs recorded while extracting
 * articles can be fetched, so the proxy can't be used to reach arbitrary hosts. */
async function download(h) {
  const row = q.getImage.get(h);
  if (!row) return null;
  const res = await fetchWithTimeout(row.url, { headers: { accept: 'image/avif,image/webp,image/*;q=0.8', referer: new URL(row.url).origin + '/' } });
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || !type.startsWith('image/') || type === 'image/svg+xml') return null;
  const len = Number(res.headers.get('content-length') || 0);
  if (len > config.maxImageBytes) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > config.maxImageBytes) return null;
  return { buf, type };
}

/**
 * Resize/re-encode one original into every quality as WebP. Animated images,
 * and ones that wouldn't get smaller, are kept as the original bytes.
 */
async function makeVariants(h, src, type) {
  let animated = false;
  try { animated = ((await sharp(src, { failOn: 'none' }).metadata()).pages || 1) > 1; } catch { animated = true; }
  for (const [quality, { width, quality: qual }] of Object.entries(QUALITIES)) {
    const file = variantFile(h, quality);
    if (cached(file)) continue;
    let out = null;
    if (!animated) {
      try {
        out = await sharp(src, { failOn: 'none' }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: qual, effort: 4 }).toBuffer();
      } catch (e) { log(`img ${h}: can't convert (${e.message}), keeping original`); }
    }
    if (out && out.length < src.length) write(file, out, 'image/webp');
    else write(file, src, type);
  }
}

// Images the site wouldn't give us: not asked again for a while, so phones
// syncing don't each wait on the same failing download.
const FAILED_FOR_MS = 6 * 3600e3;
const failed = new Map(); // hash -> when it failed

/** Make sure all qualities exist; the original is then deleted (or never kept). */
function ensureVariants(h) {
  if (hasAll(h)) return true;
  if (Date.now() - (failed.get(h) || 0) < FAILED_FOR_MS) return false;
  return once(h, async () => {
    const orig = path.join(dir, h);
    let src;
    if (cached(orig)) src = { buf: fs.readFileSync(orig), type: fs.readFileSync(orig + '.type', 'utf8') };
    else src = await download(h).catch((e) => { failed.set(h, Date.now()); throw e; });
    if (!src) { failed.set(h, Date.now()); return false; }
    failed.delete(h);
    await makeVariants(h, src.buf, src.type);
    fs.rmSync(orig, { force: true });
    fs.rmSync(orig + '.type', { force: true });
    return true;
  });
}

// Images are made ready when their article arrives, not when the first phone
// asks: a sync then only reads files from disk. A few at a time, in the background.
const PREPARE_AT_ONCE = 3;
const toPrepare = [];
const queued = new Set();
let preparing = 0;
// Pictures of sources people added, which may go online under NO_EXTERNAL (staging):
// the queue and a phone asking later run outside the work that found them.
const mayGo = new Set();
async function prepared(h) {
  const ok = await (mayGo.has(h) ? online.run(true, () => ensureVariants(h)) : ensureVariants(h));
  if (ok) mayGo.delete(h);
  return ok;
}

/** Queue images (hashes) to be downloaded and converted now. */
export function prepareImages(hashes) {
  const go = online.getStore() === true;
  for (const h of hashes) {
    if (go && !hasAll(h)) mayGo.add(h);
    if (queued.has(h) || hasAll(h)) continue;
    queued.add(h);
    toPrepare.push(h);
  }
  while (preparing < PREPARE_AT_ONCE && toPrepare.length) {
    preparing++;
    (async () => {
      while (toPrepare.length) {
        const h = toPrepare.shift();
        try { await prepared(h); } catch { /* logged; a phone asking retries */ }
        queued.delete(h);
      }
      preparing--;
    })();
  }
}

/** At startup: images of stored articles that aren't ready yet (from before this, or interrupted). */
export async function prepareStoredImages() {
  // The folder listed once: looking for each picture's six files took seconds, holding up the server.
  const files = new Set(await fs.promises.readdir(dir));
  const whole = (h) => Object.keys(QUALITIES).every((v) => files.has(`${h}.${v}`) && files.has(`${h}.${v}.type`));
  prepareImages(q.allImageHashes.all().map((r) => r.hash).filter((h) => !whole(h)));
}

/**
 * At start, under NO_EXTERNAL with OWN_SOURCES_ONLINE (staging): the missing pictures of
 * sources people added, which may go online (as they could not before this).
 */
export function prepareOwnSourceImages() {
  if (!config.noExternal || !config.ownSourcesOnline) return;
  const hashes = new Set();
  for (const r of db.prepare('SELECT image, content FROM articles WHERE site_id IN (SELECT id FROM custom_sources)').iterate()) {
    for (const m of `${r.image || ''} ${r.content || ''}`.matchAll(/img\/([a-f0-9]{24})/g)) if (!hasAll(m[1])) hashes.add(m[1]);
  }
  if (hashes.size) { log(`pictures: ${hashes.size} of sources people added to download`); online.run(true, () => prepareImages([...hashes])); }
}

/** Size on disk of an image at a quality, or null when it isn't ready. */
export function imageSize(h, quality) {
  try { return fs.statSync(variantFile(h, quality)).size; } catch { return null; }
}

/** A picture's bytes and type, or null when it isn't there. Not the …Sync calls: a phone syncing asks
 *  for many at once, and a slow disk would hold up everyone else's requests. */
async function read(file) {
  try {
    const [buf, type] = await Promise.all([fs.promises.readFile(file), fs.promises.readFile(file + '.type', 'utf8')]);
    return { buf, type };
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/** Return { buf, type } for an image at the given quality, making them on first request. */
export async function getImage(h, quality = 'high') {
  if (!/^[a-f0-9]{24}$/.test(h) || !Object.hasOwn(QUALITIES, quality)) return null;
  const hit = await read(variantFile(h, quality));
  if (hit) return hit;
  // Archived: only the low version is kept, whatever quality was asked for.
  if (q.getImage.get(h)?.demoted) return read(variantFile(h, 'low'));
  if (!(await prepared(h))) return null;
  return read(variantFile(h, quality));
}

/**
 * One-off clean-up for caches from before originals were deleted: make the
 * missing qualities of every original still on disk, then delete it.
 */
export async function convertOriginals() {
  const originals = fs.readdirSync(dir).filter((f) => /^[a-f0-9]{24}$/.test(f));
  if (!originals.length) return;
  const t0 = Date.now();
  let freed = 0;
  for (const h of originals) {
    try { freed += fs.statSync(path.join(dir, h)).size; await ensureVariants(h); } catch (e) { log(`img ${h}: ${e.message}`); }
  }
  log(`images: converted ${originals.length} originals, freed ${(freed / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

const rm = (h, versions) => {
  for (const v of versions) for (const f of [v ? `${h}.${v}` : h]) {
    fs.rmSync(path.join(dir, f), { force: true });
    fs.rmSync(path.join(dir, f + '.type'), { force: true });
  }
};

/** Delete these pictures now, every version and their rows (a removed source's). */
export function dropImages(hashes) {
  const all = ['', ...Object.keys(QUALITIES)];
  for (const h of hashes) {
    q.deleteImage.run(h);
    const i = toPrepare.indexOf(h);
    if (i >= 0) toPrepare.splice(i, 1);
    queued.delete(h);
    rm(h, all);
    // One being made now is written after this: delete it once done, unless used again meanwhile.
    inflight.get(h)?.finally(() => { if (!q.getImage.get(h)) rm(h, all); });
  }
}

/**
 * Pictures no live article has used since `cutoffMs`: those of archived
 * articles keep only their low version; the rest are deleted.
 * Returns { dropped, demoted }.
 */
export function pruneImageCache(cutoffMs) {
  const now = Date.now();
  for (const [h, at] of failed) if (now - at > FAILED_FOR_MS) failed.delete(h);
  const drop = q.imagesToDrop.all(cutoffMs, now);
  for (const { hash: h } of drop) rm(h, ['', ...Object.keys(QUALITIES)]);
  q.pruneImages.run(cutoffMs, now);
  const demote = q.imagesToDemote.all(cutoffMs, now);
  for (const { hash: h } of demote) { rm(h, ['', 'high', 'medium']); q.setDemoted.run(h); }
  return { dropped: drop.length, demoted: demote.length };
}

/**
 * At startup: picture files no database row knows (from before pruning went
 * by the database, or an interrupted run), older than `cutoffMs`. Streams the
 * folder, so a large archive doesn't hold up the server.
 */
export async function pruneOrphanImages(cutoffMs) {
  let n = 0, seen = 0;
  const known = new Map();
  for await (const e of await fs.promises.opendir(dir)) {
    if (++seen % 5000 === 0) { known.clear(); await new Promise((r) => setImmediate(r)); } // let requests through
    const h = e.name.slice(0, 24);
    if (!/^[a-f0-9]{24}$/.test(h)) continue;
    if (!known.has(h)) known.set(h, !!q.getImage.get(h));
    if (known.get(h)) continue;
    const f = path.join(dir, e.name);
    try { if ((await fs.promises.stat(f)).mtimeMs < cutoffMs) { await fs.promises.unlink(f); n++; } } catch {}
  }
  if (n) log(`images: removed ${n} files no article uses`);
}
