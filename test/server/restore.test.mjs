// Putting a backup in place at the start, and the old files back when that fails.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownData } from './lib.mjs';

ownData();
const dir = process.env.DATA_DIR, at = (...p) => path.join(dir, ...p);
let n = 0;
const startAgain = () => import(`../../server/restore.js?${++n}`); // it works when loaded, as at a start
const put = (file, text) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); };
const read = (file) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : null);
const OF = Date.UTC(2026, 11, 30, 5, 30);

beforeEach(() => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(at(f), { recursive: true });
  put('offlinepress.db', 'old db'); put('offlinepress.db-wal', 'old wal'); put('account-key', 'old key'); put('logos/a.webp', 'old icon'); put('media/x.mp3', 'sound');
});
const bringBackup = () => { put('restore/offlinepress.db', 'new db'); put('restore/account-key', 'new key'); put('restore/logos/a.webp', 'new icon'); };

test('a start with nothing to restore changes nothing', async () => {
  const r = await startAgain();
  assert.equal(read('offlinepress.db'), 'old db');
  assert.equal(r.restored(), null);
  assert.equal(r.restoreWorked(), false);
});

test('files still arriving are left alone', async () => {
  bringBackup();
  await startAgain();
  assert.equal(read('offlinepress.db'), 'old db');
});

test('a backup without a database is refused', async () => {
  put('restore/account-key', 'new key');
  const r = await startAgain();
  assert.throws(() => r.readyToRestore(OF));
});

test('the backup is put in place, the old files kept, the media left', async () => {
  bringBackup();
  (await startAgain()).readyToRestore(OF);
  const r = await startAgain();
  assert.deepEqual([read('offlinepress.db'), read('account-key'), read('logos/a.webp'), read('media/x.mp3')], ['new db', 'new key', 'new icon', 'sound']);
  assert.equal(read('offlinepress.db-wal'), null, 'the old log must not be read into the new database');
  assert.deepEqual([read('before-restore/offlinepress.db'), read('before-restore/offlinepress.db-wal')], ['old db', 'old wal']);
  assert.equal(r.restored().of, OF);
  assert.equal(r.restoreWorked(), true);
  const next = await startAgain(); // it answered: the next start leaves it
  assert.equal(read('offlinepress.db'), 'new db');
  assert.equal(next.restored().failed, undefined);
});

test('when the server does not come up with it, the next start puts the old files back', async () => {
  bringBackup();
  (await startAgain()).readyToRestore(OF);
  await startAgain(); // stops before it answers: restoreWorked() is never called
  const r = await startAgain();
  assert.deepEqual([read('offlinepress.db'), read('offlinepress.db-wal'), read('account-key'), read('logos/a.webp')], ['old db', 'old wal', 'old key', 'old icon']);
  assert.equal(r.restored().failed, true);
  assert.equal(read('failed-restore/offlinepress.db'), 'new db');
  assert.equal(r.restoreWorked(), false);
});
