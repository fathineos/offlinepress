import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';
import { q } from './db.js';
import { fetchWithTimeout, log } from './util.js';

const dir = path.join(config.dataDir, 'images');
fs.mkdirSync(dir, { recursive: true });

sharp.cache(false);
sharp.concurrency(2);

/**
 * Sizes served to phones. "high" looks the same as the original on a phone
 * screen; "low" is for data saver mode. Phones never get the original file.
 */
export const QUALITIES = {
  high: { width: 1080, quality: 70 },
  low: { width: 480, quality: 40 },
};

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

/**
 * The original as the site serves it, downloaded once. Only URLs recorded
 * while extracting articles can be fetched, so the proxy can't be used to
 * reach arbitrary hosts.
 */
function getOriginal(h) {
  const file = path.join(dir, h);
  const hit = cached(file);
  if (hit) return hit;
  const row = q.getImage.get(h);
  if (!row) return null;
  return once(h, async () => {
    const res = await fetchWithTimeout(row.url, { headers: { accept: 'image/avif,image/webp,image/*;q=0.8', referer: new URL(row.url).origin + '/' } });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !type.startsWith('image/') || type === 'image/svg+xml') return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > config.maxImageBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > config.maxImageBytes) return null;
    return write(file, buf, type);
  });
}

/**
 * Return { file, type } for an image at the given quality, resized and
 * re-encoded as WebP on first request. Animated images, and ones that come
 * out bigger than the original, are served as the original.
 */
export async function getImage(h, quality = 'high') {
  if (!/^[a-f0-9]{24}$/.test(h) || !QUALITIES[quality]) return null;
  const file = path.join(dir, `${h}.${quality}`);
  const hit = cached(file);
  if (hit) return hit;

  const orig = await getOriginal(h);
  if (!orig) return null;
  return once(`${h}.${quality}`, async () => {
    const src = fs.readFileSync(orig.file);
    const { width, quality: qual } = QUALITIES[quality];
    let out;
    try {
      const img = sharp(src, { failOn: 'none' });
      const meta = await img.metadata();
      if ((meta.pages || 1) > 1) return write(file, src, orig.type); // animated
      out = await img.rotate().resize({ width, withoutEnlargement: true }).webp({ quality: qual, effort: 4 }).toBuffer();
    } catch (e) {
      log(`img ${h}: can't convert (${e.message}), serving original`);
      return write(file, src, orig.type);
    }
    return out.length < src.length ? write(file, out, 'image/webp') : write(file, src, orig.type);
  });
}

export function pruneImageCache(cutoffMs) {
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    try { if (fs.statSync(f).mtimeMs < cutoffMs) fs.unlinkSync(f); } catch {}
  }
}
