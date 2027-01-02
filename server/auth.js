/**
 * Accounts: sign in with an email address, proved by email. The server emails a
 * 6-digit code, which signs this browser in (a session cookie; the server keeps only
 * its hash). No passwords.
 *
 * The server doesn't keep the address: it sends the email at once and keeps only a
 * keyed hash of it (HMAC, with a key in its own file beside the database), enough to
 * find the account when the same address signs in again, and no use for guessing
 * addresses from a copy of the database alone. The device that signed in shows it.
 *
 * Without an account, anyone reads every source the server offers, as before; an
 * account will add sources of their own. Without SMTP_URL and MAIL_FROM, signing in
 * is off.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { db } from './db.js';
import { log } from './util.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id         TEXT PRIMARY KEY,
    email_hash TEXT UNIQUE NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
  CREATE TABLE IF NOT EXISTS logins (
    id         TEXT PRIMARY KEY,
    email_hash TEXT NOT NULL,
    code_hash  TEXT NOT NULL,
    link_hash  TEXT NOT NULL UNIQUE, -- emails had a link too, once: now its own id
    tries      INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    ip_hash    TEXT,
    lang       TEXT
  );
  CREATE INDEX IF NOT EXISTS logins_email ON logins (email_hash, created_at);
`);

const q = {
  userByEmail: db.prepare('SELECT id FROM users WHERE email_hash = ?'),
  addUser: db.prepare('INSERT INTO users (id, email_hash, created_at, last_seen) VALUES (?, ?, ?, ?)'),
  seenUser: db.prepare('UPDATE users SET last_seen = ? WHERE id = ?'),
  user: db.prepare('SELECT id, created_at, email_hash FROM users WHERE id = ?'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)'),
  session: db.prepare('SELECT user_id, last_seen FROM sessions WHERE token_hash = ?'),
  touchSession: db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?'),
  dropSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  dropOldSessions: db.prepare('DELETE FROM sessions WHERE last_seen < ?'),
  addLogin: db.prepare('INSERT INTO logins (id, email_hash, code_hash, link_hash, created_at, ip_hash, lang) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  login: db.prepare('SELECT * FROM logins WHERE id = ?'),
  tried: db.prepare('UPDATE logins SET tries = tries + 1 WHERE id = ?'),
  dropLogin: db.prepare('DELETE FROM logins WHERE id = ?'),
  // Used: it stops working, but still counts towards the limits until it's a day old.
  useLogin: db.prepare("UPDATE logins SET tries = 1000, code_hash = '' WHERE id = ?"),
  dropOldLogins: db.prepare('DELETE FROM logins WHERE created_at < ?'),
  sentTo: db.prepare('SELECT count(*) n, max(created_at) last FROM logins WHERE email_hash = ? AND created_at > ?'),
  sentFrom: db.prepare('SELECT count(*) n FROM logins WHERE ip_hash = ? AND created_at > ?'),
};

const COOKIE = 'op_session';
const SESSION_DAYS = 365; // unused this long: signed out
const CODE_MIN = 120; // a code works this long
const codeTime = (lang) => {
  const h = CODE_MIN / 60;
  if (!Number.isInteger(h)) return lang === 'el' ? `${CODE_MIN} λεπτά` : `${CODE_MIN} minutes`;
  return lang === 'el' ? (h === 1 ? '1 ώρα' : `${h} ώρες`) : (h === 1 ? '1 hour' : `${h} hours`);
};
const TRIES = 5; // wrong codes before it stops working
const RESEND_S = 60; // between two emails to one address
const PER_EMAIL_HOUR = 10, PER_IP_HOUR = 10;

/** Whether signing in is on: a mail server to send the codes. */
export const signInEnabled = () => Boolean(config.signInNoCode || (config.smtpUrl && config.mailFrom));

let mailer = null;
const transport = () => (mailer ||= config.smtpUrl === 'log'
  ? nodemailer.createTransport({ jsonTransport: true }) // to the server log, for trying it out locally
  : nodemailer.createTransport(config.smtpUrl));

/** Can the admin be emailed? Never from staging (NO_EXTERNAL), which has the live server's settings. */
export const mailsAdmins = () => Boolean(config.smtpUrl && config.mailFrom && config.adminEmails.length && (!config.noExternal || config.smtpUrl === 'log'));
/** An email to the addresses in ADMIN_EMAILS, each on its own. */
export async function mailAdmins({ subject, text }) {
  for (const to of config.adminEmails) {
    const info = await transport().sendMail({ from: config.mailFrom, to, subject, text });
    if (config.smtpUrl === 'log') log('mail (SMTP_URL=log):', info.message);
  }
}

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The key for address (and IP) hashes, made once. Losing it means nobody finds their account again. */
const KEY_FILE = path.join(config.dataDir, 'account-key');
const key = (() => {
  try { return fs.readFileSync(KEY_FILE); } catch { /* first start */ }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, k, { mode: 0o600, flag: 'wx' });
  return k;
})();
const keyed = (s) => crypto.createHmac('sha256', key).update(s).digest('hex');

/** A plausible address, lower-cased (one account per address however it's typed). */
const cleanEmail = (e) => {
  const s = String(e || '').trim().toLowerCase();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : null;
};

/** The app's public address (https://host/prefix), to tell whether it's https. */
function origin(req, prefix) {
  if (config.publicUrl) return config.publicUrl + prefix;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return `${proto}://${host}${prefix}`;
}
export const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* not ours: we write them encoded */ }
  }
  return out;
}

/** The session cookie, for this app only (its path: /news/ and /newsbeta/ don't see each other's). */
function sessionCookie(req, prefix, value, maxAge) {
  const https = origin(req, prefix).startsWith('https:');
  return `${COOKIE}=${encodeURIComponent(value)}; Path=${prefix}/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${https ? '; Secure' : ''}`;
}

/** Sign in as the owner of the address with this hash (an account is made the first time). */
function signIn(req, prefix, emailHash) {
  const now = Date.now();
  let id = q.userByEmail.get(emailHash)?.id;
  if (id) q.seenUser.run(now, id);
  else {
    id = crypto.randomBytes(12).toString('base64url');
    q.addUser.run(id, emailHash, now, now);
    log(`account: new user ${id}`);
  }
  const token = crypto.randomBytes(32).toString('base64url');
  q.addSession.run(hash(token), id, now, now);
  return { id, cookie: sessionCookie(req, prefix, token, SESSION_DAYS * 86400) };
}

const MAIL = {
  en: {
    subject: 'Your OfflinePress sign-in code: {code}',
    text: 'Your code to sign in to OfflinePress is {code}.\n\nIt works for {time}. If you did not ask to sign in, ignore this email: nothing happens without the code.',
  },
  el: {
    subject: 'Ο κωδικός σύνδεσής σας στο OfflinePress: {code}',
    text: 'Ο κωδικός για να συνδεθείτε στο OfflinePress είναι {code}.\n\nΙσχύει για {time}. Αν δεν ζητήσατε σύνδεση, αγνοήστε αυτό το email: χωρίς τον κωδικό δεν γίνεται τίποτα.',
  },
};
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);

/**
 * POST /api/login {email, lang}: email a code. Answers {id} (the app
 * sends it back with the code), or {error: 'email' | 'wait' (seconds in retryAfter)
 * | 'off' | 'send'}.
 */
export async function startLogin(req, prefix, body) {
  if (!signInEnabled()) return [503, { error: 'off' }];
  const email = cleanEmail(body?.email);
  if (!email) return [400, { error: 'email' }];
  // Staging: signed in at once, without a code (the admin too).
  if (config.signInNoCode) {
    const s = signIn(req, prefix, keyed(email));
    return [200, { ok: true, id: s.id }, { 'set-cookie': s.cookie }];
  }
  if (!config.smtpUrl || !config.mailFrom) return [503, { error: 'off' }];
  const now = Date.now(), hour = now - 3600e3, eh = keyed(email), ih = keyed('ip:' + clientIp(req));
  const to = q.sentTo.get(eh, hour);
  if (to.last && now - to.last < RESEND_S * 1000) return [429, { error: 'wait', retryAfter: Math.ceil(RESEND_S - (now - to.last) / 1000) }];
  if (to.n >= PER_EMAIL_HOUR || q.sentFrom.get(ih, hour).n >= PER_IP_HOUR) return [429, { error: 'wait', retryAfter: 3600 }];
  const id = crypto.randomBytes(12).toString('base64url');
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const lang = MAIL[body?.lang] ? body.lang : 'en';
  q.addLogin.run(id, eh, hash(id + code), id, now, ih, lang);
  const v = { code, time: codeTime(lang) };
  try {
    const info = await transport().sendMail({ from: config.mailFrom, to: email, subject: fill(MAIL[lang].subject, v), text: fill(MAIL[lang].text, v) });
    if (config.smtpUrl === 'log') log('mail (SMTP_URL=log):', info.message);
  } catch (e) {
    q.dropLogin.run(id);
    log('sign-in email failed:', e.message);
    return [502, { error: 'send' }];
  }
  return [200, { id }];
}

/** POST /api/login/verify {id, code}: the code from the email. {ok, id} with the cookie, or {error: 'code' (triesLeft) | 'expired'}. */
export function verifyLogin(req, prefix, body) {
  const l = typeof body?.id === 'string' && q.login.get(body.id);
  if (!l || Date.now() - l.created_at > CODE_MIN * 60e3 || l.tries >= TRIES) return [400, { error: 'expired' }];
  const code = String(body.code || '').replace(/\D/g, '');
  if (!same(hash(l.id + code), l.code_hash)) {
    q.tried.run(l.id);
    const left = TRIES - l.tries - 1;
    return [400, { error: left > 0 ? 'code' : 'expired', triesLeft: left }];
  }
  q.useLogin.run(l.id);
  const s = signIn(req, prefix, l.email_hash);
  return [200, { ok: true, id: s.id }, { 'set-cookie': s.cookie }];
}

/** The signed-in user's id for this request, or null. */
export function userOf(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const h = hash(token), s = q.session.get(h);
  if (!s) return null;
  const now = Date.now();
  if (now - s.last_seen > SESSION_DAYS * 86400e3) { q.dropSession.run(h); return null; }
  if (now - s.last_seen > 3600e3) q.touchSession.run(now, h); // at most once an hour
  return s.user_id;
}

const adminHashes = new Set(config.adminEmails.map(cleanEmail).filter(Boolean).map(keyed));
/** Is this user one of ADMIN_EMAILS? */
export const isAdmin = (userId) => Boolean(userId && adminHashes.has(q.user.get(userId)?.email_hash));

/** GET /api/me: who is signed in here (user: null when not), and whether signing in is on. */
export function me(req) {
  const id = userOf(req);
  const u = id && q.user.get(id);
  return { signIn: signInEnabled(), user: u ? { id: u.id, since: u.created_at, ...(adminHashes.has(u.email_hash) ? { admin: true } : {}) } : null };
}

/** POST /api/logout: ends this browser's session (others stay signed in). */
export function logout(req, prefix) {
  const token = cookies(req)[COOKIE];
  if (token) q.dropSession.run(hash(token));
  return sessionCookie(req, prefix, '', 0);
}

/** Once an hour: old sign-in codes go (kept a day, for the hourly limits); sessions unused for a year go. */
setInterval(() => {
  q.dropOldLogins.run(Date.now() - 86400e3);
  q.dropOldSessions.run(Date.now() - SESSION_DAYS * 86400e3);
}, 3600e3).unref();
