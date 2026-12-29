/**
 * Sources' icons (round, in home's row of sources): <data dir>/logos/<source id>.webp.
 * They are the server's data, not the app's: put there with scripts/logos.sh. A source
 * without one shows its initials.
 */
import fs from 'node:fs';
import path from 'node:path';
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
export const dropLogo = (id) => fs.rmSync(fileOf(id), { force: true });
