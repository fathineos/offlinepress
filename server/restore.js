// Putting a backup in place (admin area → Backup → Restore). The backup helper leaves the files in
// DATA_DIR/restore; the server restarts, and this runs before anything opens the database
// (first import of index.js, and of nothing else: the command-line tools never swap files
// under a running server). What was there goes to DATA_DIR/before-restore. If the server
// doesn't get as far as answering with the restored files, the next start puts the old ones back.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { log } from './util.js';

const at = (...p) => path.join(config.dataDir, ...p);
const DB = 'offlinepress.db', WITH_DB = [DB + '-wal', DB + '-shm'];
const ITEMS = [DB, 'account-key', 'logos'];
const READY = at('restore', 'READY'), TRYING = at('restore-trying'), INFO = at('restored.json');

/** Move `from`'s items in, the ones there now to `to`. Cut off halfway, it can run again. */
function swap(from, to) {
  fs.mkdirSync(at(to), { recursive: true });
  for (const item of ITEMS) {
    if (!fs.existsSync(at(from, item))) continue;
    for (const f of item === DB ? [...WITH_DB, DB] : [item]) if (fs.existsSync(at(f))) fs.renameSync(at(f), at(to, f));
    for (const f of item === DB ? WITH_DB : []) if (fs.existsSync(at(from, f))) fs.renameSync(at(from, f), at(f));
    fs.renameSync(at(from, item), at(item));
  }
}

if (fs.existsSync(TRYING) && !fs.existsSync(READY)) {
  log('restore: the server did not start with the restored files; putting the old ones back');
  swap('before-restore', 'failed-restore');
  fs.writeFileSync(INFO, JSON.stringify({ ...restored(), failed: true }));
  fs.rmSync(TRYING);
} else if (fs.existsSync(READY)) {
  const of = JSON.parse(fs.readFileSync(READY, 'utf8') || '{}').of;
  fs.writeFileSync(TRYING, '');
  swap('restore', 'before-restore');
  fs.writeFileSync(INFO, JSON.stringify({ of, at: Date.now() }));
  fs.rmSync(at('restore'), { recursive: true });
  log(`restore: the backup of ${new Date(of).toISOString()} is in place`);
}

/** The last restore: { of: the backup's time, at, failed }, or null. */
export function restored() { try { return JSON.parse(fs.readFileSync(INFO, 'utf8')); } catch { return null; } }
/** The server answers: these files are fine. True right after a restore. */
export function restoreWorked() {
  if (!fs.existsSync(TRYING)) return false;
  fs.rmSync(TRYING);
  return true;
}
/** The files are in DATA_DIR/restore, checked: the next start puts them in place. */
export function readyToRestore(of) {
  if (!fs.existsSync(at('restore', DB))) throw new Error('no database in the restored files');
  for (const d of ['before-restore', 'failed-restore']) fs.rmSync(at(d), { recursive: true, force: true });
  fs.writeFileSync(READY, JSON.stringify({ of }));
}
