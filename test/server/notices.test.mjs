// The admin's emails: the day's failed sources, and the links people asked for.
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ownData } from './lib.mjs';

ownData({ SMTP_URL: 'log', MAIL_FROM: 'news@example.org', ADMIN_EMAILS: 'admin@example.org', PUBLIC_URL: 'https://example.org', BASE_PATH: '/news', REPORT_HOUR: '8' });
const mails = [];
const say = console.log;
console.log = (...a) => { const m = /mail \(SMTP_URL=log\): (\{.*\})$/.exec(a.join(' ')); if (m) mails.push(JSON.parse(m[1])); else say(...a); };
const { db, q, sourceLog } = await import('../../server/db.js');
await import('../../server/sources.js'); // the tables
const { mailIdeas, mailRequests, report, reportIfDue, startNotices } = await import('../../server/notices.js');

const at = (hour, d = 10) => Date.parse(`2026-06-${d}T${String(hour - 3).padStart(2, '0')}:00:00Z`); // Greek summer time
const add = (id) => db.prepare('INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, ?, 1)').run(id, `https://${id}.example/feed`, JSON.stringify({ id, name: `The ${id}` }), 1);
const fail = (id, t, detail) => db.prepare("INSERT INTO source_log (site_id, at, ok, why, event, detail) VALUES (?, ?, 0, 'run', 'run-failed', ?)").run(id, t, detail);
const ask = (id, input, t = Date.now()) => db.prepare("INSERT INTO source_requests (id, user_id, input, error, detail, created_at) VALUES (?, 'someone', ?, 'nofeed', 'no feed on the page', ?)").run(id, input, t);
beforeEach(() => { mails.length = 0; db.exec('DELETE FROM custom_sources; DELETE FROM source_log; DELETE FROM site_status; DELETE FROM source_requests; DELETE FROM ideas; DELETE FROM notices'); });

test('the report names what still fails first, and what works again', () => {
  const now = at(8);
  for (const s of ['good', 'back', 'broken', 'old']) add(s);
  for (const s of ['good', 'back', 'old']) q.setStatus.run(s, now, now, null, 0);
  q.setStatus.run('broken', now, null, 'feed HTTP 500', 0);
  fail('back', now - 5 * 3600e3, 'timed out'); fail('broken', now - 3600e3, 'feed HTTP 500'); fail('broken', now - 1800e3, 'feed HTTP 500'); fail('old', now - 30 * 3600e3, 'long ago');
  const r = report(now);
  assert.match(r.subject, /1 πηγή δεν ανανεώνεται/);
  assert.match(r.text, /^✗ The broken: δεν ανανεώνεται\n.*24ωρο: 2 .*\n\s+feed HTTP 500\n\n✓ The back: δουλεύει ξανά\n.*24ωρο: 1\n\s+timed out\n\nhttps:\/\/example\.org\/news\/#\/admin\/sources$/);
  assert.doesNotMatch(r.text, /good|The old/);
});

test('it goes out once a day, from eight in the morning, and not at all when nothing failed', async () => {
  add('broken'); q.setStatus.run('broken', at(6), null, 'feed HTTP 500', 0); fail('broken', at(6), 'feed HTTP 500');
  await reportIfDue(at(7)); assert.equal(mails.length, 0, 'too early');
  await reportIfDue(at(8)); await reportIfDue(at(9)); await reportIfDue(at(23)); assert.equal(mails.length, 1);
  assert.equal(mails[0].to[0].address, 'admin@example.org');
  await reportIfDue(at(8, 11)); assert.equal(mails.length, 2, 'still failing the next day');
  q.setStatus.run('broken', at(9, 11), at(9, 11), null, 0);
  await reportIfDue(at(12, 12)); assert.equal(mails.length, 2, 'all well');
});

test('a request is emailed at once, more of them soon after come together, and old ones never', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  try {
    ask('r0', 'https://before.example', Date.now() - 1000); startNotices();
    mock.timers.tick(1000); ask('r1', 'https://one.example'); await mailRequests();
    assert.equal(mails.length, 1); assert.match(mails[0].subject, /ζητήθηκε μια πηγή/);
    assert.match(mails[0].text, /^https:\/\/one\.example\n\s+δεν βρέθηκε feed \(.*\)\n\s+no feed on the page\n\nhttps:\/\/example\.org\/news\/#\/admin\/sources$/);
    assert.doesNotMatch(mails[0].text, /someone|before/, 'nor who asked');
    mock.timers.tick(1000); ask('r2', 'https://two.example'); await mailRequests(); mock.timers.tick(1000); ask('r3', 'https://three.example'); await mailRequests();
    assert.equal(mails.length, 1, 'not one each');
    mock.timers.tick(10 * 60e3); for (let i = 0; i < 20; i++) await new Promise((go) => setImmediate(go));
    assert.equal(mails.length, 2); assert.match(mails[1].subject, /ζητήθηκαν 2 πηγές/); assert.match(mails[1].text, /two\.example[^]*three\.example/);
  } finally { mock.timers.reset(); }
});

test('suggestions are emailed as written, more of them soon after together, old ones never', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const idea = (id, text, t = Date.now()) => db.prepare("INSERT INTO ideas (id, text, app, at) VALUES (?, ?, 'web 0.75.0', ?)").run(id, text, t);
  try {
    idea('old', 'From before', Date.now() - 1000); startNotices();
    mock.timers.tick(1000); idea('a', 'A sleep timer.\nFor podcasts.'); await mailIdeas();
    assert.equal(mails.length, 1); assert.match(mails[0].subject, /μια πρόταση/);
    assert.match(mails[0].text, /^A sleep timer\.\nFor podcasts\.\n {3}\(.* · web 0\.75\.0\)\n\nhttps:\/\/example\.org\/news\/#\/admin\/ideas$/);
    mock.timers.tick(1000); idea('b', 'Second'); await mailIdeas(); mock.timers.tick(1000); idea('c', 'Third'); await mailIdeas();
    assert.equal(mails.length, 1, 'not one each');
    mock.timers.tick(10 * 60e3); for (let i = 0; i < 20; i++) await new Promise((go) => setImmediate(go));
    assert.equal(mails.length, 2); assert.match(mails[1].subject, /2 προτάσεις/); assert.match(mails[1].text, /Second[^]*Third/);
  } finally { mock.timers.reset(); }
});
