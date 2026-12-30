// The admin area's Backup: what the backup helper (scripts/backup-helper.mjs, outside the
// container) should do, and what it says. The server itself can't reach the backups: it hands
// out one job at a time and keeps the helper's list of them. All in memory: the helper sends
// the list again when it connects.
import crypto from 'node:crypto';
import { log } from './util.js';
import { queueState } from './turns.js';
import { readyToRestore, restored } from './restore.js';

const HOLD_MS = 25e3, GONE_MS = 60e3, QUIET_MS = 3 * 60e3, LIST_MS = 5 * 60e3, IDLE_MS = 10 * 60e3;
const holding = new Set();
let heard = 0, list = null, listAsked = 0;
let job = null; // { id, kind: 'backup' | 'restore' | 'delete', snapshot, of, days, count, state: 'waiting' | 'running' | 'done' | 'failed', step, error, at }

const there = () => holding.size > 0 || Date.now() - heard < GONE_MS;
const busy = () => {
  if (job?.state === 'running' && job.step !== 'idle' && Date.now() - heard > QUIET_MS) Object.assign(job, { state: 'failed', error: 'helper' });
  if (job?.state === 'waiting' && !there()) Object.assign(job, { state: 'failed', error: 'helper' });
  return job && (job.state === 'waiting' || job.state === 'running');
};
const wake = () => { for (const look of holding) look(); };

export function backupState() {
  const now = busy();
  if (there() && !now && (!list || Date.now() - list.at > LIST_MS) && Date.now() - listAsked > 30e3) { listAsked = Date.now(); wantList = true; wake(); }
  return { helper: there(), list, job, restored: restored() };
}
let wantList = false;

/** Old backups can be deleted from a week on. (scripts/backup.sh holds to that too, whatever the server says.) */
const OLD_DAYS = [7, 30, 90];

/** The admin pressed Back up now, chose a backup to restore, or how old those to delete are. */
export function askBackup(body) {
  if (!there()) return [503, { error: 'helper' }];
  if (busy()) return [409, { error: 'busy' }];
  const kind = body?.kind;
  if (kind !== 'backup' && kind !== 'restore' && kind !== 'delete') return [400, { error: 'kind' }];
  if (kind === 'delete' && !OLD_DAYS.includes(body.days)) return [400, { error: 'days' }];
  const chosen = kind === 'restore' ? list?.snapshots.find((s) => s.id === body.snapshot) : null;
  if (kind === 'restore' && !chosen) return [404, { error: 'notfound' }];
  const old = kind === 'delete' ? (list?.snapshots || []).filter((s) => s.at < list.snapshots[0].at - body.days * 86400e3).length : undefined;
  if (old === 0) return [404, { error: 'notfound' }];
  job = { id: crypto.randomBytes(6).toString('hex'), kind, snapshot: chosen?.id, of: chosen?.at, days: old ? body.days : undefined, count: old, state: 'waiting', step: null, error: null, at: Date.now() };
  log(kind === 'backup' ? 'backup: asked for by the admin' : kind === 'delete' ? `backup: the admin asked to delete the ${old} older than ${body.days} days` : `restore: the admin chose the backup of ${new Date(chosen.at).toISOString()}`);
  wake();
  return [200, backupState()];
}

const take = () => {
  if (job?.state === 'waiting') { job.state = 'running'; return { id: job.id, kind: job.kind, snapshot: job.snapshot, days: job.days }; }
  if (wantList) { wantList = false; return { id: 'list', kind: 'list' }; }
  return null;
};
/** The helper asks for work, and waits up to 25 seconds for some. */
export async function nextBackupJob(res) {
  heard = Date.now();
  let next = take();
  if (!next) {
    await new Promise((resolve) => {
      const end = () => { clearTimeout(timer); holding.delete(end); res.off('close', end); resolve(); };
      const timer = setTimeout(end, HOLD_MS);
      holding.add(end);
      res.on('close', end);
    });
    if (res.destroyed) return null;
    heard = Date.now();
    next = take();
  }
  return next;
}

/** The helper's word on a job ({state, step, error}), or its list of backups ({snapshots}). */
export function backupSaid(id, body) {
  heard = Date.now();
  if (id === 'list') {
    if (!Array.isArray(body?.snapshots)) return [400, { error: 'snapshots' }];
    list = { at: Date.now(), snapshots: body.snapshots.filter((s) => /^[a-f0-9]{64}$/.test(s?.id) && Number(s.at)).slice(0, 200)
      .map((s) => ({ id: s.id, at: Number(s.at), bytes: Number(s.bytes) || 0, before: !!s.before })).sort((a, b) => b.at - a.at) };
    return [200, { ok: true }];
  }
  if (job?.id !== id || job.state !== 'running') return [409, { error: 'gone' }];
  if (body?.state === 'failed') { Object.assign(job, { state: 'failed', error: String(body.error || '').slice(0, 300) }); log(`${job.kind}: failed: ${job.error}`); }
  else if (body?.state === 'done' && job.kind !== 'restore') { job.state = 'done'; job.at = Date.now(); log(job.kind === 'delete' ? 'backup: old ones deleted' : 'backup: done'); }
  else if (body?.state === 'done') { job.step = 'idle'; restart(job); }
  else if (/^[a-z]{1,20}$/.test(body?.step)) job.step = body.step;
  return [200, { ok: true }];
}

/** The files are here: once nobody is syncing (10 minutes at most), restart with them. */
async function restart(mine) {
  try {
    for (const t0 = Date.now(); queueState().syncing && Date.now() - t0 < IDLE_MS;) await new Promise((r) => setTimeout(r, 2000));
    readyToRestore(mine.of);
    log('restore: restarting to put the backup in place');
    setTimeout(() => process.exit(0), 500);
  } catch (e) { Object.assign(mine, { state: 'failed', error: e.message }); log('restore: ' + e.message); }
}
