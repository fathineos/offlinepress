/**
 * The admin's conversations with Claude about adding a source: one for each link that
 * waits (its request's id), and one for the sources the admin adds by themselves ('main'). Claude answers through the
 * helper (scripts/claude-helper.mjs), once for each message the admin sends.
 * It only suggests: nothing here adds anything, and this server has no access to that sign-in. A link that was tried and failed is noted
 * in the conversation with the server's reason, so that Claude knows it at the next message.
 */
import { db } from './db.js';
import { log } from './util.js';
import { httpUrl, suggestionOf } from './suggest.js';

db.exec(`CREATE TABLE IF NOT EXISTS claude_chats (
  id    TEXT PRIMARY KEY,               -- a request's id, or main
  state TEXT NOT NULL,                  -- idle | waiting | running
  at    INTEGER NOT NULL,               -- of the last change of state
  lang  TEXT
);
CREATE TABLE IF NOT EXISTS claude_messages (
  chat_id TEXT NOT NULL,
  at      INTEGER NOT NULL,
  who     TEXT NOT NULL,                -- admin | claude | server (a link tried, and why it failed) | failed (Claude didn't answer)
  text    TEXT NOT NULL,
  feed    TEXT,                         -- Claude's suggestion
  name    TEXT
);
CREATE INDEX IF NOT EXISTS idx_claude_messages ON claude_messages(chat_id, at)`);
const q = {
  chat: db.prepare('SELECT * FROM claude_chats WHERE id = ?'),
  put: db.prepare('INSERT OR REPLACE INTO claude_chats (id, state, at, lang) VALUES (?, ?, ?, ?)'),
  next: db.prepare("SELECT * FROM claude_chats WHERE state = 'waiting' AND at > ? ORDER BY at LIMIT 1"),
  add: db.prepare('INSERT INTO claude_messages (chat_id, at, who, text, feed, name) VALUES (?, ?, ?, ?, ?, ?)'),
  messages: db.prepare('SELECT at, who, text, feed, name FROM (SELECT rowid AS n, * FROM claude_messages WHERE chat_id = ? ORDER BY rowid DESC LIMIT 40) ORDER BY n'),
  spoke: db.prepare("SELECT 1 FROM claude_messages WHERE chat_id = ? AND who = 'admin'"),
  clear: db.prepare('DELETE FROM claude_messages WHERE chat_id = ?'),
  drop: db.prepare('DELETE FROM claude_chats WHERE id = ?'),
  old: db.prepare('SELECT id FROM claude_chats WHERE at < ?'),
  request: db.prepare('SELECT input, error, detail, status FROM source_requests WHERE id = ?'),
  lastTry: db.prepare('SELECT error, detail FROM source_imports WHERE input = ? AND error IS NOT NULL AND at >= ? ORDER BY at DESC LIMIT 1'),
};
const TAKES_MS = 4 * 60e3, KEEP_MS = 30 * 86400e3, MAX = 2000;
export const CHAT_ID = /^(main|r[a-f0-9]{12})$/;
const known = (id) => id === 'main' || !!q.request.get(id);
const text = (s, max) => String(s || '').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

function forget(id) { q.clear.run(id); q.drop.run(id); }
const busy = (c) => !!c && ['waiting', 'running'].includes(c.state) && Date.now() - c.at < TAKES_MS;

/** GET /api/admin/chat/<id>: {busy, messages}. */
export function readChat(id) {
  if (!known(id)) return [404, { error: 'notfound' }];
  const c = q.chat.get(id);
  if (c && ['waiting', 'running'].includes(c.state) && !busy(c)) { // no answer came
    q.put.run(id, 'idle', Date.now(), c.lang); q.add.run(id, Date.now(), 'failed', '', null, null);
  }
  return [200, { busy: busy(q.chat.get(id)), messages: q.messages.all(id) }];
}

/** POST /api/admin/chat/<id> {text, lang}: the admin says something; Claude is asked to answer. */
export function say(id, body) {
  if (!known(id)) return [404, { error: 'notfound' }];
  const said = text(body?.text, MAX);
  if (!said) return [400, { error: 'empty' }];
  if (busy(q.chat.get(id))) return [409, { error: 'busy' }];
  if (!helperThere()) return [503, { error: 'helper' }];
  for (const c of q.old.all(Date.now() - KEEP_MS)) if (c.id !== id) forget(c.id);
  // It starts with a link: one that failed before, and isn't that one, has nothing to do with it.
  if (/https?:\/\//.test(said) && !q.spoke.get(id) && !q.messages.all(id).some((m) => said.includes(m.text.split('\n')[0]))) q.clear.run(id);
  q.add.run(id, Date.now(), 'admin', said, null, null);
  q.put.run(id, 'waiting', Date.now(), body?.lang === 'el' ? 'el' : 'en');
  for (const look of holding) look();
  return readChat(id);
}

/** DELETE /api/admin/chat/<id>: a new conversation. */
export function endChat(id) { forget(id); return [200, { busy: false, messages: [] }]; }

/** A link the admin tried to add, that failed: noted for Claude. Before the first message, only the last one. */
export function noteTry(id, url, error, since) {
  if (!CHAT_ID.test(id) || !known(id) || !error || !url) return;
  const why = q.lastTry.get(url, since);
  if (!q.spoke.get(id)) q.clear.run(id);
  if (!q.chat.get(id)) q.put.run(id, 'idle', Date.now(), null);
  q.add.run(id, Date.now(), 'server', text(`${url}\n${why?.error || error}: ${why?.detail || ''}`, 900), null, null);
}

const HOLD_MS = 25e3; // the helper's question is held this long when there's no work
const GONE_MS = 45e3; // not heard from for this long: it isn't running
let heard = 0; // when the helper last asked for work
const holding = new Set(); // its held questions: call to look again
export const helperThere = () => holding.size > 0 || Date.now() - heard < GONE_MS;

/** The helper asks for work: at once when there is some, else held until there is or HOLD_MS. */
export async function nextForHelper(res) {
  heard = Date.now();
  const job = nextChat();
  if (job) return job;
  await new Promise((resolve) => {
    const end = () => { clearTimeout(timer); holding.delete(end); res.off('close', end); resolve(); };
    const timer = setTimeout(end, HOLD_MS);
    holding.add(end);
    res.on('close', end);
  });
  heard = Date.now();
  return res.destroyed ? null : nextChat();
}

/** The conversation that waits for an answer, or null. Never who asked for the link. */
function nextChat() {
  const c = q.next.get(Date.now() - TAKES_MS);
  if (!c) return null;
  q.put.run(c.id, 'running', Date.now(), c.lang);
  const r = q.request.get(c.id) || null, had = r && suggestionOf(c.id);
  return { id: `chat-${c.id}`, lang: c.lang, about: r && { link: r.input, error: `${r.error}: ${r.detail || ''}`.slice(0, 600), found: had ? { from: 'Apple’s podcast directory', name: had.name, feed: had.feed } : null },
    messages: q.messages.all(c.id).filter((m) => m.who !== 'failed').map(({ who, text: said, feed }) => ({ who, text: said, ...(feed ? { feed } : {}) })) };
}

/** Claude's answer, from the helper: {reply, feed, name}, or {error}. */
export function chatAnswer(id, b) {
  const c = q.chat.get(id);
  if (c?.state !== 'running') return [409, { error: 'notasked' }];
  const reply = text(b?.reply, 3000);
  const feed = reply ? httpUrl(b.feed) : null;
  q.add.run(id, Date.now(), reply ? 'claude' : 'failed', reply || text(b?.error, 200), feed, feed ? text(b.name, 120) || null : null);
  q.put.run(id, 'idle', Date.now(), c.lang);
  log(`chat ${id}: Claude ${reply ? `answered${feed ? ' with ' + feed : ''}` : `couldn't answer: ${text(b?.error, 200)}`}`);
  return [200, { ok: true }];
}
