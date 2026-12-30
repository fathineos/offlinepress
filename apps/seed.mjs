// More made-up data, for the native app's tests only (after test/seed.mjs): someone with a source of
// their own, and links they asked for.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { db, q } from '/app/server/db.js';

const now = Date.now(), hash = (email) => crypto.createHmac('sha256', fs.readFileSync('/data/account-key')).update(email).digest('hex');
const ask = db.prepare('INSERT INTO source_requests (id, user_id, input, error, status, source_id, note, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
// Three, so that the tests don't change each other's.
for (const [i, who] of ['owner', 'other', 'third'].entries()) {
  const n = 'abc'[i];
  db.prepare('INSERT INTO users (id, email_hash, created_at, last_seen) VALUES (?, ?, ?, ?)').run(who, hash(`${who}@example.com`), now, now);
  const site = { id: `c000000${n}0`, name: 'My Weekly', lang: 'en', url: 'https://weekly.example', feed: `https://weekly.example/feed-${n}`, limited: true };
  db.prepare('INSERT INTO custom_sources (id, feed, site, created_at) VALUES (?, ?, ?, ?)').run(site.id, site.feed, JSON.stringify(site), now);
  db.prepare('INSERT INTO user_sources (user_id, source_id, added_at) VALUES (?, ?, ?)').run(who, site.id, now);
  q.insertArticle.run(n.repeat(24), site.id, `https://weekly.example/${n}`, 'The week in gardens', 'A. Writer', 'Short.', '<p>Short.</p>', null, 'en', 90, now, now);
  ask.run(`r0000000000${n}1`, who, 'https://hills.example/', 'nofeed', 'pending', null, null, now, null);
  ask.run(`r0000000000${n}2`, who, 'https://www.paper.example/listed/', 'nofeed', 'added', 'soon', 'It lists its episodes elsewhere.', now, now);
  ask.run(`r0000000000${n}3`, who, 'https://closed.example/', 'blocked', 'declined', null, 'The site asks not to be read by apps.', now, now);
}
// The listed episodes get their details, so that their pages open before they're downloaded.
db.prepare("UPDATE episodes SET item = ? WHERE site_id = 'talks'").run(JSON.stringify({ link: 'https://talks.example/older', contentSnippet: 'Notes of an older one.', content: '<p>Notes of an older one.</p>', enclosure: { url: 'https://talks.example/older.mp3', type: 'audio/mpeg' } }));
