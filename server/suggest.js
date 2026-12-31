/**
 * Suggestions for the links that wait for the admin (source_requests): a feed that may be
 * the one, for the admin to add or not. Nothing here adds anything. Apple's podcast directory
 * is asked by itself when a request comes in: the show's name as the link has it
 * ("…/the-money-show/"), and only a show whose name has all of it. Claude: chat.js.
 */
import { db } from './db.js';
import { config, mayGoOnline, online } from './config.js';
import { log } from './util.js';

db.exec(`CREATE TABLE IF NOT EXISTS source_suggestions (
  request_id TEXT PRIMARY KEY,
  by         TEXT NOT NULL,             -- apple (claude: from before its conversations, not shown)
  state      TEXT NOT NULL,             -- waiting | running | done | failed
  at         INTEGER NOT NULL,          -- of the last change of state
  lang       TEXT,                      -- to answer in
  verdict    TEXT,                      -- can_add | cannot_add | unsure
  feed       TEXT,
  name       TEXT,
  why        TEXT
)`);
const q = {
  get: db.prepare("SELECT * FROM source_suggestions WHERE request_id = ? AND by = 'apple'"),
  put: db.prepare(`INSERT OR REPLACE INTO source_suggestions (request_id, by, state, at, lang, verdict, feed, name, why)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  bare: db.prepare(`SELECT id, input FROM source_requests WHERE status = 'pending'
    AND id NOT IN (SELECT request_id FROM source_suggestions WHERE by = 'apple') LIMIT 20`),
};

const text = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
export const httpUrl = (s) => { try { const u = new URL(String(s)); return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null; } catch { return null; } };

/** A request's suggestion as the admin area shows it, or null. */
export function suggestionOf(id) {
  const s = q.get.get(id);
  if (!s) return null;
  return { by: s.by, state: s.state, at: s.at, verdict: s.verdict, feed: s.feed, name: s.name, why: s.why };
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
      if (!hit || q.get.get(id)) return;
      q.put.run(id, 'apple', 'done', Date.now(), null, 'can_add', httpUrl(hit.feedUrl), text(hit.collectionName, 120), text(hit.artistName, 120));
      log(`suggest: request ${id}: Apple's directory has ${JSON.stringify(hit.collectionName)}`);
    } catch (e) { log(`suggest: Apple's directory didn't answer: ${e.message}`); }
  });
}

/** At start: requests that came in before, one after another. */
export async function askAppleForWaiting() {
  for (const r of q.bare.all()) await askApple(r.id, r.input);
}
