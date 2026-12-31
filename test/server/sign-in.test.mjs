// Signing in by email: the code, the link, their limits, and the session. The server
// writes the emails to its log (SMTP_URL=log); time passes by changing its database.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ownData, start, sleep } from './lib.mjs';

ownData();
let server, db, ip = 0;
before(async () => {
  server = await start({ SMTP_URL: 'log', MAIL_FROM: 'news@example.org', BASE_PATH: '/news', ADMIN_EMAILS: 'admin@example.org' });
  db = new DatabaseSync(path.join(process.env.DATA_DIR, 'offlinepress.db'), { timeout: 5000 });
});
after(() => server.stop());
beforeEach(() => { db.exec('DELETE FROM logins'); ip++; });

const call = async (at, body, headers = {}) => {
  const r = await fetch(`${server.url}/news${at}`, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
    headers: { 'x-forwarded-for': `198.51.100.${ip}`, ...headers }, body: typeof body === 'object' ? JSON.stringify(body) : body });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: r.status, json, text, headers: r.headers, cookie: r.headers.get('set-cookie') };
};
const mails = () => [...server.log().matchAll(/mail \(SMTP_URL=log\): (\{.*\})\n/g)].map((m) => JSON.parse(m[1]));
/** Ask for a code; gives the login's id, the code and the link's path. */
async function ask(email, lang = 'en') {
  const had = mails().length;
  const r = await call('/api/login', { email, lang });
  assert.equal(r.status, 200, r.text);
  while (mails().length === had) await sleep(20);
  const mail = mails().at(-1);
  return { id: r.json.id, mail, code: /\b(\d{6})\b/.exec(mail.subject)[1], link: /\/news(\/auth\/email\?t=\S+)/.exec(mail.text)[1] };
}
const wrong = (code) => (code === '111111' ? '222222' : '111111');
const older = (ms) => db.prepare('UPDATE logins SET created_at = created_at - ?').run(ms);
const session = (r) => ({ cookie: r.cookie.split(';')[0] });

test('the code from the email signs in, once', async () => {
  const l = await ask('Someone@Example.org ');
  assert.equal(l.mail.to[0].address, 'someone@example.org');
  const r = await call('/api/login/verify', { id: l.id, code: l.code });
  assert.equal(r.status, 200);
  assert.match(r.cookie, /^op_session=[^;]+; Path=\/news\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/);
  assert.equal((await call('/api/me', undefined, session(r))).json.user.id, r.json.id);
  assert.equal((await call('/api/login/verify', { id: l.id, code: l.code })).json.error, 'expired');
});

test('the address is not in the database', async () => {
  await ask('private@example.org');
  for (const t of ['users', 'logins', 'sessions']) assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()).includes('private@'), t);
});

test('behind https the session cookie is only sent there', async () => {
  const l = await ask('secure@example.org');
  const r = await call('/api/login/verify', { id: l.id, code: l.code }, { 'x-forwarded-proto': 'https' });
  assert.match(r.cookie, /; Secure$/);
});

test('the same address finds the same account', async () => {
  const ids = [];
  for (const email of ['again@example.org', 'AGAIN@example.org']) {
    const l = await ask(email);
    ids.push((await call('/api/login/verify', { id: l.id, code: l.code })).json.id);
    older(61e3);
  }
  assert.equal(ids[0], ids[1]);
});

test('five wrong codes, and the right one no longer works', async () => {
  const l = await ask('wrong@example.org');
  for (const left of [4, 3, 2, 1]) {
    const r = await call('/api/login/verify', { id: l.id, code: wrong(l.code) });
    assert.deepEqual(r.json, { error: 'code', triesLeft: left });
  }
  assert.equal((await call('/api/login/verify', { id: l.id, code: wrong(l.code) })).json.error, 'expired');
  const r = await call('/api/login/verify', { id: l.id, code: l.code });
  assert.equal(r.json.error, 'expired');
  assert.equal(r.cookie, null);
});

test('a code and its link work for two hours', async () => {
  const l = await ask('late@example.org');
  older(121 * 60e3);
  assert.equal((await call('/api/login/verify', { id: l.id, code: l.code })).json.error, 'expired');
  assert.equal((await call(l.link)).status, 400);
});

test('one email a minute to an address', async () => {
  await ask('soon@example.org');
  const r = await call('/api/login', { email: 'soon@example.org' });
  assert.equal(r.status, 429);
  assert.ok(r.json.retryAfter > 50 && r.json.retryAfter <= 60);
  older(61e3);
  await ask('soon@example.org');
});

test('ten emails an hour to an address, used ones too', async () => {
  for (let i = 0; i < 10; i++) {
    ip = 100 + i; // from anywhere
    const l = await ask('often@example.org');
    if (i === 0) await call('/api/login/verify', { id: l.id, code: l.code });
    older(61e3);
  }
  const r = await call('/api/login', { email: 'often@example.org' });
  assert.deepEqual([r.status, r.json.retryAfter], [429, 3600]);
  older(3600e3);
  await ask('often@example.org');
});

test('ten emails an hour asked for from one place', async () => {
  for (let i = 0; i < 10; i++) await ask(`many${i}@example.org`);
  assert.equal((await call('/api/login', { email: 'many10@example.org' })).status, 429);
  ip = 200;
  await ask('many10@example.org');
});

test('something that is no address gets no email', async () => {
  const had = mails().length;
  for (const email of ['', 'nobody', 'a@b', 'two words@example.org', undefined]) assert.equal((await call('/api/login', { email })).json.error, 'email');
  assert.equal(mails().length, had);
});

test('the link shows a button, and only pressing it signs in', async () => {
  const l = await ask('link@example.org', 'el');
  const page = await call(l.link); // a mail scanner opens it too
  assert.equal(page.status, 200);
  assert.equal(page.cookie, null);
  assert.match(page.text, /<html lang="el">.*<form method="post"/s);
  const press = () => call('/auth/email', l.link.split('?')[1], { 'content-type': 'application/x-www-form-urlencoded' });
  const r = await press();
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `/news/#/sites?login=${l.id}`);
  assert.ok((await call('/api/me', undefined, session(r))).json.user);
  assert.equal((await press()).status, 400, 'once only');
  assert.equal((await call('/api/login/verify', { id: l.id, code: l.code })).json.error, 'expired', 'its code is used up too');
});

test('signing out ends that session only', async () => {
  const both = [];
  for (let i = 0; i < 2; i++) {
    const l = await ask('two@example.org');
    both.push(session(await call('/api/login/verify', { id: l.id, code: l.code })));
    older(61e3);
  }
  assert.match((await call('/api/logout', {}, both[0])).cookie, /^op_session=;.*Max-Age=0/);
  assert.equal((await call('/api/me', undefined, both[0])).json.user, null);
  assert.ok((await call('/api/me', undefined, both[1])).json.user);
});

test('a session not used for a year has ended', async () => {
  const l = await ask('away@example.org');
  const s = session(await call('/api/login/verify', { id: l.id, code: l.code }));
  db.prepare('UPDATE sessions SET last_seen = ?').run(Date.now() - 366 * 86400e3);
  assert.equal((await call('/api/me', undefined, s)).json.user, null);
});

test('only the addresses in ADMIN_EMAILS open the admin area', async () => {
  for (const [email, status] of [['admin@example.org', 200], ['other@example.org', 403]]) {
    const l = await ask(email);
    const s = session(await call('/api/login/verify', { id: l.id, code: l.code }));
    assert.equal((await call('/api/me', undefined, s)).json.user.admin, status === 200 ? true : undefined);
    for (const at of ['/api/admin/sources', '/api/admin/requests', '/api/admin/backup', '/api/stats']) assert.equal((await call(at, undefined, s)).status, status, `${email} ${at}`);
  }
  assert.equal((await call('/api/admin/sources')).status, 403);
});
