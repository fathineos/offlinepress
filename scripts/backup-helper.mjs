/**
 * The admin area's Backup: the part that runs scripts/backup.sh. It runs outside the server's
 * container, on the same computer, waits for the admin to press a button, does that one thing
 * and says how it goes. It also passes on how the last run ended, the nightly ones too, for the
 * admin's warning. See "Backup" in README.md.
 *
 *   node scripts/backup-helper.mjs [<server address>]     default: http://127.0.0.1:8080 + BASE_PATH
 *
 * ADMIN_TOKEN and BASE_PATH come from the environment or .env. The server only ever sends
 * "back up", "list", "restore <id>" or "delete those older than <days>" (backup.sh keeps the last
 * 7 days whatever it hears): no commands and no paths.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = { ...process.env };
try {
  for (const line of fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = /^(ADMIN_TOKEN|BASE_PATH)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] ??= m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch { /* no .env */ }
if (!env.ADMIN_TOKEN) { console.error('ADMIN_TOKEN is not set'); process.exit(2); }
const base = (process.argv[2] || 'http://127.0.0.1:8080' + (env.BASE_PATH || '')).replace(/\/+$/, '');
const SCRIPT = fileURLToPath(new URL('backup.sh', import.meta.url));

const log = (s) => console.log(new Date().toISOString(), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (p, body) => {
  const r = await fetch(base + '/api/helper/backup/' + p, { method: 'POST', body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(60e3) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
};

/** Run the script; `onStep` hears its "step: …" lines. Its output, or an error with its last words. */
function run(args, onStep = () => {}) {
  return new Promise((resolve, reject) => {
    const { ADMIN_TOKEN, ...rest } = env; // the script has no use for it
    const child = spawn(SCRIPT, args, { env: rest, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', line = '';
    child.stdout.on('data', (d) => {
      out += d; line += d;
      for (let i; (i = line.indexOf('\n')) >= 0; line = line.slice(i + 1)) { const m = /^step: (\w+)$/.exec(line.slice(0, i)); if (m) onStep(m[1]); }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => (code ? reject(new Error(err.trim().split('\n').pop() || 'stopped with ' + code)) : resolve(out)));
  });
}

async function sendList() {
  const all = JSON.parse(await run(['snapshots', '--json', '--tag', 'offlinepress']) || '[]');
  await post('list', { snapshots: all.map((s) => ({ id: s.id, at: Date.parse(s.time), bytes: s.summary?.total_bytes_processed, before: s.tags?.includes('before-restore') })) });
}

const LAST = path.join(env.OFFLINEPRESS_BACKUP_WORK || path.join(os.homedir(), '.cache/offlinepress-backup'), 'last');
let told = null;
/** How the last run ended (backup.sh writes it), when the server hasn't heard yet. */
async function tellLast() {
  let said;
  try { said = fs.readFileSync(LAST, 'utf8'); } catch { return; } // no run yet
  if (said === told) return;
  const [how, at, ...error] = said.trim().split('\n');
  try { await post('last', { ok: how === 'ok', at: Number(at), error: error.join(' ') }); }
  catch (e) { if (!/^HTTP 4/.test(e.message)) throw e; } // a server from before this: it has no warning
  told = said;
}

async function work(job) {
  if (job.kind === 'list') return sendList();
  log(job.kind + (job.snapshot ? ' ' + job.snapshot.slice(0, 8) : job.days ? ` older than ${job.days} days` : ''));
  let step = { backup: 'saving', delete: 'deleting' }[job.kind] || null;
  const say = () => post(job.id, { step }).catch(() => {});
  const beat = setInterval(say, 20e3); // still at it
  try {
    say();
    await run({ backup: ['run'], restore: ['fetch', job.snapshot], delete: ['drop', String(job.days)] }[job.kind], (s) => { step = s; say(); });
    if (job.kind !== 'restore') await sendList();
    await post(job.id, { state: 'done' });
    log(job.kind + ': done');
  } catch (e) {
    log(`${job.kind}: ${e.message}`);
    await post(job.id, { state: 'failed', error: e.message }).catch(() => {});
  } finally { clearInterval(beat); }
}

for (let up = false; ;) {
  try {
    if (!up) told = null; // the server may have started anew
    await tellLast();
    const r = await post('next');
    if (!up) { log(`waiting for the admin of ${base}`); up = true; sendList().catch((e) => log('list: ' + e.message)); }
    if (r.status === 200) await work(await r.json()).catch((e) => log(e.message));
  } catch (e) {
    if (up !== null) log(`${base}: ${e.cause?.code || e.message}; trying again every 10 s`);
    up = null;
    await sleep(10e3);
  }
}
