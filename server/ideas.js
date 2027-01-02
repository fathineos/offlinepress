// What people would like the app to do: Settings, About, "Suggest a feature". The admin reads them in
// the admin area's Suggestions and gets an email (notices.js). Who wrote one isn't kept: the limits
// against abuse are in memory only.
import { db } from './db.js';
import { config } from './config.js';
import { clientIp, userOf } from './auth.js';
import { addressOf } from './traffic.js';

export const IDEA_MAX = 500; // characters; the apps' boxes stop there too
const DAY = 86400e3, PER_PERSON = 5, PER_ADDRESS = 20, PER_DAY = 200; // a day; an address can be a whole office's
db.exec(`CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY, -- made by the app, so that one sent again after a lost answer isn't there twice
  text TEXT NOT NULL,
  app TEXT,            -- 'web 0.75.0', 'android 0.1.9'
  at INTEGER NOT NULL,
  done_at INTEGER
)`);
const q = {
  get: db.prepare('SELECT id FROM ideas WHERE id = ?'),
  add: db.prepare('INSERT INTO ideas (id, text, app, at) VALUES (?, ?, ?, ?)'),
  since: db.prepare('SELECT count(*) n FROM ideas WHERE at > ?'),
  all: db.prepare('SELECT id, text, app, at, done_at AS done FROM ideas ORDER BY at DESC, rowid DESC LIMIT 1000'),
  reword: db.prepare('UPDATE ideas SET text = ? WHERE id = ?'),
  done: db.prepare('UPDATE ideas SET done_at = ? WHERE id = ?'),
  drop: db.prepare('DELETE FROM ideas WHERE id = ?'),
};

/** Offered only where someone can read them. */
export const takesIdeas = () => config.adminEmails.length > 0;

let sent = []; // { who, at } of the last day
const from = (who) => sent.filter((s) => s.who === who).length;

/** POST /api/ideas {id, text, app}: [status, answer]. */
export function addIdea(req, device, body) {
  if (!takesIdeas()) return [404, { error: 'off' }];
  const id = body?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(id) || typeof body.text !== 'string') return [400, { error: 'text' }];
  const text = body.text.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return [400, { error: 'text' }];
  if (text.length > IDEA_MAX) return [400, { error: 'long', max: IDEA_MAX }];
  if (q.get.get(id)) { q.reword.run(text, id); return [200, { ok: true }]; } // it came the first time; perhaps changed since
  const now = Date.now(), user = userOf(req), who = user ? 'user:' + user : device, address = 'at:' + addressOf(clientIp(req));
  sent = sent.filter((s) => s.at > now - DAY);
  if (from(who) >= PER_PERSON || from(address) >= PER_ADDRESS || q.since.get(now - DAY).n >= PER_DAY) return [429, { error: 'limit' }];
  q.add.run(id, text, /^(web|android|ios) [\w.-]{1,20}$/.test(body.app) ? body.app : null, now);
  sent.push({ who, at: now }, { who: address, at: now });
  return [201, { ok: true }];
}

/* The admin's. */
export const listIdeas = () => q.all.all();
export const setIdeaDone = (id, done) => (q.done.run(done ? Date.now() : null, id).changes ? [200, { ok: true }] : [404, { error: 'notfound' }]);
export const dropIdea = (id) => { q.drop.run(id); return [200, { ok: true }]; };
