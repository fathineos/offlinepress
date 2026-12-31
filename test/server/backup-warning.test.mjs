// A backup that fails is noticed: scripts/backup.sh writes how it ended, the helper passes it
// on, and the server remembers it for the admin, also when nothing is heard any more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ownData } from './lib.mjs';

ownData();
const FILE = path.join(process.env.DATA_DIR, 'backups.json'), DAY = 86400e3;
let n = 0;
/** The server's part, as after a restart. */
const started = () => import(`../../server/backups.js?${n++}`);
const T0 = Date.now(), list = (b, ago) => b.backupSaid('list', { snapshots: [{ id: '0'.repeat(64), at: T0 - ago, bytes: 1 }] });

test('a run that failed: until one works, also after a restart', async () => {
  let b = await started();
  assert.equal(b.backupWarning(), null, 'no backups set up: nothing to say');
  list(b, DAY);
  assert.equal(b.backupWarning(), null);
  const at = Date.now() - 1000;
  assert.equal(b.backupSaid('last', { ok: false, at, error: 'the NAS is off' })[0], 200);
  let w = b.backupWarning();
  assert.equal(w.at, at); assert.equal(w.error, 'the NAS is off'); assert.equal(w.good, T0 - DAY);
  assert.deepEqual(b.backupState().warning, w);
  b = await started();
  assert.deepEqual(b.backupWarning(), w, 'remembered');
  list(b, DAY);
  assert.deepEqual(b.backupWarning(), w, 'an older good one changes nothing');
  b.backupSaid('last', { ok: true, at: Date.now() });
  assert.equal(b.backupWarning(), null, 'one worked since');
  b.backupSaid('last', { ok: false, at, error: 'the NAS is off' });
  assert.equal(b.backupWarning(), null, 'old news told again');
  assert.equal(b.backupSaid('last', { ok: false })[0], 400);
});

test('none for two days, with nothing heard: the timer or the helper stopped', async () => {
  const good = Date.now() - 3 * DAY;
  fs.writeFileSync(FILE, JSON.stringify({ good, failed: null }));
  assert.deepEqual((await started()).backupWarning(), { good });
  fs.writeFileSync(FILE, JSON.stringify({ good: Date.now() - 1.5 * DAY, failed: null }));
  assert.equal((await started()).backupWarning(), null);
  fs.writeFileSync(FILE, 'not json');
  assert.equal((await started()).backupWarning(), null, 'a damaged file stops nothing');
});

test('backup.sh writes how it ended, and the helper tells the server', async () => {
  // Docker and restic, played by two small scripts.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-backup-')), bin = path.join(dir, 'bin'), work = path.join(dir, 'work'), last = path.join(work, 'last');
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, 'conf'));
  fs.writeFileSync(path.join(dir, 'conf/config'), 'RESTIC_REPOSITORY=/nowhere\n'); fs.writeFileSync(path.join(dir, 'conf/password'), 'x');
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const restic = (body) => fs.writeFileSync(path.join(bin, 'restic'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, OFFLINEPRESS_BACKUP: path.join(dir, 'conf'), OFFLINEPRESS_BACKUP_WORK: work };
  const run = () => { const r = spawnSync('/app/scripts/backup.sh', ['run'], { env, encoding: 'utf8' }); return { ...r, last: fs.readFileSync(last, 'utf8').split('\n') }; };

  restic('exit 0');
  let r = run();
  assert.equal(r.status, 0, r.stderr); assert.equal(r.last[0], 'ok'); assert.ok(Math.abs(Date.now() - r.last[1]) < 5000);
  restic('echo "Fatal: repository does not exist" >&2; echo "Is there a repository there?" >&2; exit 10');
  r = run();
  assert.equal(r.status, 10, 'and the timer still sees it fail'); assert.match(r.stderr, /Is there/);
  assert.equal(r.last[0], 'failed'); assert.equal(r.last[2], 'Fatal: repository does not exist');
  restic('exit 1');
  assert.equal(run().last[2], 'stopped with 1', 'also without a word');
  fs.renameSync(path.join(dir, 'conf/config'), path.join(dir, 'conf/away'));
  r = run();
  assert.equal(r.last[0], 'failed'); assert.match(r.last[2], /config/, 'also before it begins');
  fs.renameSync(path.join(dir, 'conf/away'), path.join(dir, 'conf/config'));
  assert.deepEqual(fs.readdirSync(work).filter((f) => /\.\d+$/.test(f)), [], 'nothing left behind');

  restic('[ "$1" = snapshots ] && echo "[]"; exit 0');
  let status = 200, asked = 0;
  const said = [], server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
      if (req.url.endsWith('/last')) said.push(JSON.parse(body));
      if (req.url.endsWith('/next')) asked++;
      setTimeout(() => { res.writeHead(req.url.endsWith('/next') ? 204 : req.url.endsWith('/last') ? status : 200); res.end(req.url.endsWith('/next') ? '' : '{}'); }, 50);
    });
  });
  await new Promise((go) => server.listen(0, '127.0.0.1', go));
  const helper = spawn('node', ['/app/scripts/backup-helper.mjs', `http://127.0.0.1:${server.address().port}`], { env: { ...env, ADMIN_TOKEN: 'x' }, stdio: 'ignore' });
  const until = async (what, ok) => { for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise((go) => setTimeout(go, 50)); } assert.fail(what); };
  try {
    await until('told', () => said.length);
    assert.equal(said[0].ok, false); assert.match(said[0].error, /config/);
    await new Promise((go) => setTimeout(go, 300));
    assert.equal(said.length, 1, 'told once');
    run();
    await until('told of the next', () => said.length === 2);
    assert.equal(said[1].ok, true);
    status = 409; // a server that doesn't know of it: the helper goes on with its work
    run(); await until('refused', () => said.length === 3);
    const before = asked; await until('goes on', () => asked > before + 1);
    assert.equal(said.length, 3);
  } finally { helper.kill(); server.closeAllConnections(); server.close(); }
});
