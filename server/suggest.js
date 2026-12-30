/**
 * Suggestions for the links that wait for the admin (source_requests): a feed that
 * may be the one, for the admin to add or not. Nothing here adds anything.
 *
 * - Apple's podcast directory, by itself, when a request comes in: the show's name as
 *   the link has it ("…/the-money-show/"), and only a show whose name has all of it.
 * - Claude, only when the admin presses the button: scripts/claude-helper.mjs, on a
 *   computer signed in to Claude Code, waits for work here (with ADMIN_TOKEN), and
 *   sends back what Claude found. This server has no access to that sign-in.
 *
 * One suggestion per request, the last one: source_suggestions.
 */
import { db } from './db.js';
import { config, mayGoOnline, online } from './config.js';
import { log } from './util.js';

db.exec(`CREATE TABLE IF NOT EXISTS source_suggestions (
  request_id TEXT PRIMARY KEY,
  by         TEXT NOT NULL,             -- apple | claude
  state      TEXT NOT NULL,             -- waiting | running | done | failed
  at         INTEGER NOT NULL,          -- of the last change of state
  lang       TEXT,                      -- to answer in
  verdict    TEXT,                      -- can_add | cannot_add | unsure
  feed       TEXT,
  name       TEXT,
  why        TEXT
)`);
const q = {
  get: db.prepare('SELECT * FROM source_suggestions WHERE request_id = ?'),
  put: db.prepare(`INSERT OR REPLACE INTO source_suggestions (request_id, by, state, at, lang, verdict, feed, name, why)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  next: db.prepare(`SELECT s.request_id AS id, s.lang, r.input, r.error, r.detail FROM source_suggestions s
    JOIN source_requests r ON r.id = s.request_id
    WHERE s.by = 'claude' AND s.state = 'waiting' AND s.at > ? AND r.status = 'pending' ORDER BY s.at LIMIT 1`),
  take: db.prepare("UPDATE source_suggestions SET state = 'running', at = ? WHERE request_id = ?"),
  request: db.prepare('SELECT * FROM source_requests WHERE id = ?'),
  bare: db.prepare(`SELECT id, input FROM source_requests WHERE status = 'pending'
    AND id NOT IN (SELECT request_id FROM source_suggestions) LIMIT 20`),
};

const HOLD_MS = 25e3; // the helper's question is held this long when there's no work
const GONE_MS = 45e3; // not heard from for this long: it isn't running
const TAKES_MS = 4 * 60e3; // no answer after this long: it failed

const text = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const httpUrl = (s) => { try { const u = new URL(String(s)); return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null; } catch { return null; } };

/** A request's suggestion as the admin area shows it, or null. */
export function suggestionOf(id) {
  const s = q.get.get(id);
  if (!s) return null;
  const late = ['waiting', 'running'].includes(s.state) && Date.now() - s.at > TAKES_MS;
  return { by: s.by, state: late ? 'failed' : s.state, at: s.at, verdict: s.verdict, feed: s.feed, name: s.name, why: s.why };
}

/* ---------- Apple's directory ---------- */

const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The show's name as a link has it: its last part of two words or more. */
export function nameInLink(input) {
  try {
    const u = new URL(/^https?:/i.test(input) ? input : 'https://' + input);
    const parts = u.pathname.split('/').map((p) => plain(decodeURIComponent(p).replace(/\.\w{2,5}$/, ''))).filter((p) => p.includes(' '));
    const last = parts.at(-1);
    return last && last.length >= 6 && last.length <= 80 ? last : null;
  } catch { return null; }
}

/** Look a new request's link up in Apple's directory. Only the name in the link is sent. */
export async function askApple(id, input) {
  const name = nameInLink(input);
  if (!name) return;
  await online.run(true, async () => {
    if (!mayGoOnline()) return;
    try {
      const res = await fetch('https://itunes.apple.com/search?' + new URLSearchParams({ media: 'podcast', limit: '10', term: name }),
        { headers: { 'user-agent': config.userAgent }, signal: AbortSignal.timeout(15e3) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const hit = (await res.json()).results?.find((r) => httpUrl(r.feedUrl) && ` ${plain(r.collectionName)} `.includes(` ${name} `));
      if (!hit || q.get.get(id)) return; // Claude was asked meanwhile
      q.put.run(id, 'apple', 'done', Date.now(), null, 'can_add', httpUrl(hit.feedUrl), text(hit.collectionName, 120), text(hit.artistName, 120));
      log(`suggest: request ${id}: Apple's directory has ${JSON.stringify(hit.collectionName)}`);
    } catch (e) { log(`suggest: Apple's directory didn't answer: ${e.message}`); }
  });
}

/** At start: requests that came in before, one after another. */
export async function askAppleForWaiting() {
  for (const r of q.bare.all()) await askApple(r.id, r.input);
}

/* ---------- Claude, through the helper ---------- */

let heard = 0; // when the helper last asked for work
const holding = new Set(); // its held questions: call to look again
export const helperThere = () => holding.size > 0 || Date.now() - heard < GONE_MS;

/** The admin pressed "Check with Claude". */
export function askClaude(id, lang) {
  const r = q.request.get(id);
  if (!r) return [404, { error: 'notfound' }];
  if (r.status !== 'pending') return [409, { error: 'answered' }];
  if (!helperThere()) return [503, { error: 'helper' }];
  const had = suggestionOf(id);
  if (!had || !['waiting', 'running'].includes(had.state)) {
    q.put.run(id, 'claude', 'waiting', Date.now(), lang === 'el' ? 'el' : 'en', null, null, null, null);
    for (const look of holding) look();
  }
  return [200, suggestionOf(id)];
}

/** The helper asks for work: at once when there is some, else held until there is or HOLD_MS. Never who asked. */
export async function nextForHelper(res) {
  heard = Date.now();
  const find = () => q.next.get(Date.now() - TAKES_MS);
  let job = find();
  if (!job) {
    await new Promise((resolve) => {
      const end = () => { clearTimeout(timer); holding.delete(end); res.off('close', end); resolve(); };
      const timer = setTimeout(end, HOLD_MS);
      holding.add(end);
      res.on('close', end);
    });
    heard = Date.now();
    if (res.destroyed) return null;
    job = find();
  }
  if (job) q.take.run(Date.now(), job.id);
  return job || null;
}

/** What Claude found, from the helper. */
export function claudeSaid(id, b) {
  const s = q.get.get(id);
  if (s?.by !== 'claude' || s.state !== 'running') return [409, { error: 'notasked' }];
  const feed = httpUrl(b?.feed);
  const known = ['can_add', 'cannot_add', 'unsure'].includes(b?.verdict);
  const verdict = b?.verdict === 'can_add' && !feed ? 'unsure' : b?.verdict;
  if (known) q.put.run(id, 'claude', 'done', Date.now(), s.lang, verdict, feed, text(b.name, 120), text(b.why, 500));
  else q.put.run(id, 'claude', 'failed', Date.now(), s.lang, null, null, null, text(b?.error, 200));
  log(`suggest: request ${id}: Claude ${known ? `says ${verdict}${feed ? ' ' + feed : ''}` : `couldn't check: ${text(b?.error, 200)}`}`);
  return [200, { ok: true }];
}
