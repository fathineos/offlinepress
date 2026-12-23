import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { q } from './db.js';
import { fetchWithTimeout, log } from './util.js';

const dir = path.join(config.dataDir, 'images');
fs.mkdirSync(dir, { recursive: true });

const inflight = new Map();

/**
 * Return { file, type } for a proxied image, downloading it on first request.
 * Only URLs recorded while extracting articles can be fetched, so the proxy
 * can't be used to reach arbitrary hosts.
 */
export async function getImage(h) {
  if (!/^[a-f0-9]{24}$/.test(h)) return null;
  const file = path.join(dir, h);
  const meta = file + '.type';
  if (fs.existsSync(file) && fs.existsSync(meta)) return { file, type: fs.readFileSync(meta, 'utf8') };

  const row = q.getImage.get(h);
  if (!row) return null;
  if (inflight.has(h)) return inflight.get(h);

  const p = (async () => {
    const res = await fetchWithTimeout(row.url, { headers: { accept: 'image/avif,image/webp,image/*;q=0.8', referer: new URL(row.url).origin + '/' } });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !type.startsWith('image/') || type === 'image/svg+xml') return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > config.maxImageBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > config.maxImageBytes) return null;
    fs.writeFileSync(file, buf);
    fs.writeFileSync(meta, type);
    return { file, type };
  })().catch((e) => { log(`img ${h}: ${e.message}`); return null; })
    .finally(() => inflight.delete(h));
  inflight.set(h, p);
  return p;
}

export function pruneImageCache(cutoffMs) {
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    try { if (fs.statSync(f).mtimeMs < cutoffMs) fs.unlinkSync(f); } catch {}
  }
}
