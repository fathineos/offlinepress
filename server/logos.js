/**
 * Sources' icons (round, in home's row of sources): <data dir>/logos/<source id>.webp.
 * They are the server's data, not the app's: put there by the admin (Admin, Sources) or
 * with scripts/logos.sh. A source without one shows its initials.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';

const dir = path.join(config.dataDir, 'logos');
const fileOf = (id) => path.join(dir, `${id}.webp`);

/** Its address in the app, new whenever the file changes (phones keep it), or null. */
export function logoOf(id) {
  const st = fs.statSync(fileOf(id), { throwIfNoEntry: false });
  return st ? `logo/${id}.webp?v=${Math.round(st.mtimeMs).toString(36)}${st.size.toString(36)}` : null;
}
export function readLogo(id) {
  try { return fs.readFileSync(fileOf(id)); } catch { return null; }
}
/** A picture as the source's icon (the app sends it cropped to a square). False if it isn't one. */
export async function saveLogo(id, buf) {
  try {
    const img = sharp(buf, { limitInputPixels: 4096 * 4096 });
    if (!['png', 'jpeg', 'webp'].includes((await img.metadata()).format)) return false;
    const out = await img.rotate().resize(192, 192, { fit: 'cover' }).flatten({ background: '#fff' }).webp({ quality: 86 }).toBuffer();
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${fileOf(id)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, fileOf(id));
    return true;
  } catch { return false; }
}
export const dropLogo = (id) => fs.rmSync(fileOf(id), { force: true });
