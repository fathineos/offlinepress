// What the server answers the apps: the sync, search, votes, share links, media, who may see what.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownData, start } from './lib.mjs';

ownData();
const { db, fillSlugs } = await import('../../server/db.js');
const { hash } = await import('../../server/util.js');
const DAY = 86400e3, NOW = Date.now(), BASE = NOW - DAY;

const source = (id, extra = {}, shared = 1) => db.prepare('INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, 1, ?)')
  .run(id, `https://${id}.example.org/feed`, JSON.stringify({ id, name: `Source ${id}`, url: `https://${id}.example.org`, feed: `https://${id}.example.org/feed`, lang: 'en', ...extra }), shared);
const article = (site, name, at, { title = `Title ${name}`, content = '<p>Text</p>', image = null, media = null } = {}) => {
  db.prepare(`INSERT INTO articles (id, site_id, url, title, excerpt, content, image, lang, word_count, published_at, fetched_at, media_url, media_type, media_bytes)
    VALUES (?, ?, ?, ?, 'Excerpt', ?, ?, 'en', 1, ?, ?, ?, ?, ?)`).run(hash(name), site, `https://example.org/${name}`, title, content, image, at, at, media && `media/${hash(name)}.mp3`, media && 'audio/mpeg', media);
  return hash(name);
};

for (const id of ['n1', 'n2', 'n3', 'n4', 'ties', 'once', 'small']) source(id);
source('show', { type: 'podcast' });
source('c00000001', {}, 0);
db.exec('BEGIN');
for (const s of ['n1', 'n2', 'n3', 'n4']) for (let i = 0; i < 250; i++) article(s, `${s}-${i}`, BASE + i);
for (let i = 0; i < 230; i++) article('ties', `ties-${i}`, BASE + Math.floor(i / 30)); // thirty stored in the same moment
for (let i = 0; i < 230; i++) article('once', `once-${i}`, BASE + (i < 220 ? 0 : 1)); // more than a batch in one
db.exec('COMMIT');
const pic = hash('picture');
const lakes = article('small', 'lakes', BASE, { title: 'Οι Λίμνες <b>& εμείς</b>', content: `<p>Water</p><img src="img/${pic}">` });
const other = article('small', 'other', BASE + 1, { title: 'Harbour news' });
const hidden = article('c00000001', 'hidden', BASE, { title: 'Harbour secrets' });
const sound = article('show', 'sound', BASE, { title: 'Harbour talk', media: 1000 });
article('show', 'sound2', BASE + 1, { media: 500 });
fillSlugs();
fs.mkdirSync(path.join(process.env.DATA_DIR, 'media'), { recursive: true });
fs.writeFileSync(path.join(process.env.DATA_DIR, 'media', `${sound}.mp3`), Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)));

let server;
before(async () => { server = await start({ SIGNIN_NO_CODE: '1', ADMIN_EMAILS: 'admin@example.org', ADMIN_TOKEN: 'token', BASE_PATH: '/news' }); });
after(() => server.stop());

const get = (at, headers = {}, more = {}) => fetch(`${server.url}${at}`, { redirect: 'manual', headers, ...more });
const post = (at, body, headers = {}) => get(at, headers, { method: 'POST', body: JSON.stringify(body) });
const json = async (r) => { const res = await r; assert.ok(res.ok, `${res.url}: ${res.status}`); return res.json(); };
const signIn = async (email) => ({ cookie: (await post('/api/login', { email })).headers.get('set-cookie').split(';')[0] });

/** All of a site's articles, a batch after another, as a device gets them. */
async function syncAll(ids) {
  const got = Object.fromEntries(ids.map((id) => [id, []]));
  let want = Object.fromEntries(ids.map((id) => [id, 0]));
  for (let i = 0; Object.keys(want).length; i++) {
    assert.ok(i < 20, 'it goes on for ever');
    const { sites } = await json(post('/api/articles/batch', { sites: want }));
    want = {};
    for (const [id, s] of Object.entries(sites)) { got[id].push(...s.articles.map((a) => a.id)); if (s.more) want[id] = s.cursor; }
  }
  return got;
}

test('a sync gets every article once, however many batches it takes', async () => {
  const got = await syncAll(['n1', 'n2', 'n3', 'n4', 'show']);
  for (const id of ['n1', 'n2', 'n3', 'n4']) assert.deepEqual([got[id].length, new Set(got[id]).size], [250, 250], id);
  assert.equal(got.show.length, 2);
});

test('also when articles stored in the same moment fall on two batches', async () => {
  for (const all of [['ties'], ['once'], ['n1', 'n2', 'ties', 'once']]) { // the last: less room for them in the batch
    const got = await syncAll(all);
    for (const id of all) assert.deepEqual([got[id].length, new Set(got[id]).size], id === 'n1' || id === 'n2' ? [250, 250] : [230, 230], `${all}: ${id}`);
  }
  const ids = new Set();
  for (let since = 0, more = true; more;) { const r = await json(get(`/api/articles?site=ties&since=${since}`)); r.articles.forEach((a) => ids.add(a.id)); ({ more } = r); since = r.cursor; }
  assert.equal(ids.size, 230, 'one site at a time');
});

test('the next sync brings only what came since; an unknown source is said so', async () => {
  const { sites } = await json(post('/api/articles/batch', { sites: { small: BASE, gone: 0 } }));
  assert.deepEqual(sites.small.articles.map((a) => a.id), [other]);
  assert.deepEqual(sites.gone, { error: 'unknown site' });
  assert.equal((await post('/api/articles/batch', 'x')).status, 400);
});

test('what a sync would bring, and how much room it takes', async () => {
  const plan = await json(post('/api/sync/plan', { sites: { small: 0, show: 0 }, keep: { show: 1 } }));
  assert.deepEqual([plan.articles, plan.images, plan.episodes.map((e) => e.bytes)], [2, 1, [500]]);
  const ask = (more) => json(post('/api/storage', { sites: ['small', 'show', 'gone'], keepDays: 7, keepEpisodes: 2, ...more }));
  const all = await ask({}), noPictures = await ask({ images: false });
  assert.deepEqual([all.articles, all.sizes.show], [{ small: 2 }, 1500]);
  assert.ok(noPictures.sizes.small < all.sizes.small);
});

test('one device syncs at a time', async () => {
  const turn = (device, op) => post('/api/sync', { op }, { 'x-op-device': device });
  assert.equal((await json(turn('device-aaaa', 'join'))).state, 'go');
  assert.equal((await json(turn('device-bbbb', 'join'))).state, 'queued');
  assert.equal((await json(get('/api/stats', { authorization: 'Bearer token' }))).syncingNow, 1);
  await turn('device-aaaa', 'done');
  assert.equal((await json(turn('device-bbbb', 'join'))).state, 'go');
  await turn('device-bbbb', 'done');
  assert.equal((await turn('x', 'join')).status, 400);
  assert.equal((await turn('device-aaaa', 'dance')).status, 400);
});

test('search: without accents, in Latin letters, the start of a word, from three letters', async () => {
  const find = async (q) => (await json(get('/api/search?q=' + encodeURIComponent(q)))).articles.map((a) => a.id);
  for (const q of ['Λίμνες', 'λιμνες', 'ΛΙΜΝ', 'limnes', 'λιμνες εμεις']) assert.deepEqual(await find(q), [lakes], q);
  for (const q of ['', 'λι', 'λιμνες harbour', '"*)(']) assert.deepEqual(await find(q), [], q);
});

test('a source someone added is seen and found only by them', async () => {
  const ann = await signIn('ann@example.org'), bob = await signIn('bob@example.org');
  const { user } = await json(get('/api/me', ann));
  db.prepare("INSERT INTO user_sources (user_id, source_id, added_at) VALUES (?, 'c00000001', 1)").run(user.id);
  for (const [who, sees] of [[ann, true], [bob, false], [{}, false]]) {
    const { sites } = await json(get('/api/sites', who)), found = await json(get('/api/search?q=harbour', who));
    assert.equal(sites.some((s) => s.id === 'c00000001'), sees);
    assert.deepEqual(found.articles.map((a) => a.id).sort(), [other, sound, ...(sees ? [hidden] : [])].sort());
  }
});

const vote = (votes, headers) => post('/api/votes', { votes }, headers);
const recommended = async () => Object.fromEntries((await json(get('/api/recommended'))).items.map((i) => [i.id, [i.up, i.down]]));

test('votes: counted once a device, changed and taken back', async () => {
  const a = { 'x-op-device': 'voter-aaaa' }, b = { 'x-op-device': 'voter-bbbb' };
  await vote([{ id: lakes, vote: 1 }], a); await vote([{ id: lakes, vote: 1 }], a); await vote([{ id: lakes, vote: -1 }], b);
  assert.deepEqual((await recommended())[lakes], [1, 1]);
  await vote([{ id: lakes, vote: 1 }], b);
  assert.deepEqual((await recommended())[lakes], [2, 0]);
  await vote([{ id: lakes, vote: -1, ago: 60e3 }], b); // made before, sent late
  assert.deepEqual((await recommended())[lakes], [2, 0]);
  await vote([{ id: lakes, vote: 0 }], a); await vote([{ id: lakes, vote: 0 }], b);
  assert.equal((await recommended())[lakes], undefined);
  assert.equal((await vote([{ id: lakes, vote: 1 }], {})).status, 400);
});

test('votes: an account\'s devices share them, with what each voted before', async () => {
  const phone = { 'x-op-device': 'phone-cccc' }, tablet = { 'x-op-device': 'tablet-cccc' };
  await vote([{ id: other, vote: 1 }], phone);
  const me = await signIn('voter@example.org');
  await json(vote([], { ...phone, ...me }));
  assert.deepEqual((await json(vote([{ id: lakes, vote: -1 }], { ...tablet, ...me }))).votes, { [other]: 1, [lakes]: -1 });
  await vote([{ id: other, vote: 1 }], { ...tablet, ...me });
  assert.deepEqual((await recommended())[other], [1, 0], 'one person');
  assert.equal((await json(vote([{ id: other, vote: 0 }], { ...phone, ...me }))).votes[other], 0, 'the others hear it was taken back');
});

test('reads: an account\'s devices hear what changed, and the latest wins', async () => {
  const me = await signIn('reader@example.org'), other1 = await signIn('reader2@example.org');
  const send = (since, reads, who = me) => json(post('/api/reads', { since, reads }, who));
  assert.equal((await post('/api/reads', { since: 0, reads: [] })).status, 401);
  assert.equal((await post('/api/reads', { since: 0 }, me)).status, 400);
  const first = await send(0, [{ id: lakes, read: true, ago: 5000 }, { id: other, read: true }, { id: 'nothing', read: true }, { id: lakes }, null]);
  assert.deepEqual(first.reads, { [lakes]: 1, [other]: 1 });
  assert.deepEqual((await send(0, [], other1)).reads, {}, 'nobody else\'s');
  await new Promise((r) => setTimeout(r, 5));
  const none = await send(Date.now(), []);
  assert.deepEqual(none.reads, {}, 'nothing since');
  await send(none.at, [{ id: other, read: false }]);
  assert.deepEqual((await send(none.at, [])).reads, { [other]: 0 }, 'marked unread: the others hear');
  assert.deepEqual((await send(0, [])).reads, { [lakes]: 1 }, 'a new device needs only what is read');
  // Done before that, sent after: the later stays, and the device that sent it hears.
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual((await send(Date.now(), [{ id: other, read: true, ago: 60e3 }])).reads, { [other]: 0 });
  // With a sync, those read elsewhere are named.
  const batch = (who) => json(post('/api/articles/batch', { sites: { small: 0 } }, who));
  assert.deepEqual((await batch(me)).read, [lakes]);
  assert.equal((await batch(other1)).read, undefined);
  assert.equal((await batch({})).read, undefined);
});

test('recommended: a week after the last 👍, two weeks at most', async () => {
  const put = db.prepare('INSERT INTO votes (device, article_id, site_id, vote, at) VALUES (?, ?, ?, 1, ?)');
  const on = (name, ...days) => days.forEach((d, i) => put.run(`${name}-${i}`, hash(name), 'n1', NOW - d * DAY));
  on('n1-0', 6); on('n1-1', 8); on('n1-2', 13, 1); on('n1-3', 15, 1);
  const r = await recommended();
  assert.deepEqual(['n1-0', 'n1-1', 'n1-2', 'n1-3'].map((n) => hash(n) in r), [true, false, true, false]);
});

test('reads: a device not signed in is counted, and its reads become its account\'s', async () => {
  const phone = { 'x-op-device': 'reads-aaaa' }, tablet = { 'x-op-device': 'reads-bbbb' }, token = { authorization: 'Bearer token' };
  const counted = async () => (await json(get('/api/stats', token))).reads;
  const send = (reads, who, user = null, since = 0) => post('/api/reads', { user, since, reads }, who);
  const before = await counted(), more = async (p) => { const c = await counted(); return [c[p].read - before[p].read, c[p].people - before[p].people]; };
  assert.equal((await send([{ id: lakes, read: true }], phone)).status, 204);
  await send([{ id: lakes, read: true }, { id: sound, read: true, ago: 3 * 86400e3 }], phone);
  assert.deepEqual([await more('today'), await more('week')], [[1, 1], [2, 1]], 'each once, on its day');
  const siteOf = (id) => db.prepare('SELECT site_id FROM articles WHERE id = ?').get(id).site_id;
  const graph = async () => { const s = await json(get('/api/stats', token)); for (const k of ['week', 'month']) assert.equal(Object.values(s.readDays.sites).flatMap((v) => (k === 'week' ? v.slice(-7) : v)).reduce((n, v) => n + v, 0), s.reads[k].read, 'the lines add up to the number: ' + k); return s.readDays; };
  const g = await graph();
  assert.ok(g.days.length >= 4 && g.sites[siteOf(lakes)].at(-1) >= 1 && g.sites[siteOf(sound)].at(-4) >= 1, JSON.stringify(g));
  await send([{ id: lakes, read: true }, { id: other, read: true }], tablet); await send([{ id: other, read: false }], tablet);
  assert.deepEqual(await more('today'), [2, 2], 'marked unread: not counted');
  // Signed in: the two devices are one person, and hear of each other's.
  const me = await signIn('merger@example.org'), { user } = await json(get('/api/me', me));
  assert.deepEqual((await json(send([], { ...phone, ...me }, user.id))).reads, { [lakes]: 1, [sound]: 1 });
  await json(send([{ id: sound, read: false }], { ...phone, ...me }, user.id));
  await send([{ id: other, read: true }], tablet);
  assert.deepEqual((await json(send([], { ...tablet, ...me }, user.id))).reads, { [lakes]: 1, [other]: 1 });
  assert.deepEqual([await more('today'), await more('week')], [[2, 1], [2, 1]], 'one person, nothing twice');
  await graph();
  assert.equal(db.prepare('SELECT count(*) n FROM reads WHERE site_id IS NULL').get().n, 0, 'their source came along');
  assert.equal(db.prepare("SELECT count(*) n FROM reads WHERE user_id IN ('device:reads-aaaa', 'device:reads-bbbb')").get().n, 0);
  // The account's later word stays, and the device that read it before hears.
  const old = { 'x-op-device': 'reads-cccc' };
  await send([{ id: sound, read: true, ago: 3600e3 }], old);
  assert.equal((await json(send([], { ...old, ...me }, user.id))).reads[sound], 0);
  // Never under the wrong name: a sign-in that ended, or one the app hasn't heard of.
  assert.equal((await send([{ id: lakes, read: true }], phone, user.id)).status, 401);
  assert.equal((await send([{ id: lakes, read: true }], { ...phone, ...me }, null)).status, 401);
  assert.equal((await send([], {})).status, 401);
});

test('share links: to the address with the title, old ones too', async () => {
  const words = 'oi-limnes-b-emeis-b', whole = `/news/a/${lakes}/${words}`;
  const { slug } = db.prepare('SELECT slug FROM articles WHERE id = ?').get(lakes);
  for (const at of [`/news/a/${lakes}`, `/news/a/${lakes}/old-title`, `/news/s/${slug}`]) {
    const r = await get(at);
    assert.deepEqual([r.status, r.headers.get('location')], [301, whole], at);
  }
  const page = await get(whole), text = await page.text();
  assert.equal(page.status, 200);
  assert.match(text, /<base href="\/news\/">/);
  assert.ok(text.includes('Οι Λίμνες &lt;b&gt;&amp; εμείς'), 'the title is text, not HTML');
  assert.equal((await get(`/news/a/${'0'.repeat(24)}`)).status, 404);
});

test('the sub-path and the plain address both work', async () => {
  const r = await get('/news?x=1');
  assert.deepEqual([r.status, r.headers.get('location')], [301, '/news/?x=1']);
  assert.match(await (await get('/news/')).text(), /<base href="\/news\/">/);
  assert.equal((await get('/news/api/health')).status, 200);
  assert.equal((await get('/newspaper/api/health')).status, 404);
  for (const at of ['/..%2f..%2fpackage.json', '/%2e%2e/server/index.js', '/nothing.js']) assert.ok((await get(at)).status >= 400, at);
});

test('an app file not changed is not sent again', async () => {
  const etag = (await get('/styles.css')).headers.get('etag');
  assert.equal((await get('/styles.css', { 'if-none-match': etag })).status, 304);
});

test('audio in parts, for seeking and for going on where it was cut', async () => {
  const at = `/media/${sound}.mp3`;
  for (const [range, status, says, length] of [[null, 200, null, 1000], ['bytes=100-199', 206, 'bytes 100-199/1000', 100], ['bytes=900-', 206, 'bytes 900-999/1000', 100],
    ['bytes=-10', 206, 'bytes 990-999/1000', 10], ['bytes=900-5000', 206, 'bytes 900-999/1000', 100], ['bytes=1000-', 416, 'bytes */1000', 0]]) {
    const r = await get(at, range ? { range } : {}), body = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([r.status, r.headers.get('content-range'), body.length], [status, says, length], range);
    if (status === 206) assert.equal(body[0], Number(/ (\d+)-/.exec(says)[1]) % 256);
  }
  const head = await get(at, {}, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '1000');
  assert.equal((await get(`/media/${'0'.repeat(24)}.mp3`)).status, 404);
});

test('the numbers are the admin\'s, or a script\'s with the token; two devices of an account are one person', async () => {
  const user = await signIn('reader@example.org'), admin = await signIn('admin@example.org');
  for (const who of [{}, user, { authorization: 'Bearer wrong' }]) assert.equal((await get('/api/stats', who)).status, 403);
  assert.equal((await get('/api/stats', admin)).status, 200);
  for (const [device, who] of [['reader-one1', user], ['reader-two2', user], ['nobody-aaa', {}]]) assert.equal((await post('/api/downloads', { ids: [hash('n4-1'), hash('n4-2'), 'no such'] }, { 'x-op-device': device, ...who })).status, 204);
  const s = await json(get('/api/stats', { authorization: 'Bearer token' }));
  assert.equal(s.sites.find((x) => x.id === 'n4').today, 2);
  assert.equal(s.downloads.sites.n4.at(-1), 2);
});

test('adding and removing sources takes an account; the admin\'s and the helpers\' doors stay shut', async () => {
  const user = await signIn('reader@example.org');
  assert.equal((await post('/api/sources', { url: 'https://example.org' })).status, 401);
  assert.equal((await get('/api/sources/c00000001', {}, { method: 'DELETE' })).status, 401);
  assert.equal((await post('/api/admin/sources', { url: 'https://example.org' }, user)).status, 403);
  assert.equal((await post('/api/admin/sources/c00000001/default', {}, user)).status, 403);
  assert.equal((await post('/api/admin/sources/n4', { name: 'Mine' }, user)).status, 403);
  assert.equal((await post('/api/admin/chat/main', { text: 'hello' }, user)).status, 403);
  assert.equal((await get('/api/admin/chat/main', user)).status, 403);
  assert.equal((await get('/api/admin/sources/n4/logo', user, { method: 'DELETE' })).status, 403);
  assert.equal((await post('/api/helper/next', {}, user)).status, 403);
  assert.equal((await post('/api/fetch', {})).status, 403);
});

test('topics: the admin\'s, from the list and three at most; with their names, and their sources\' latest', async () => {
  const admin = await signIn('admin@example.org'), set = (id, body) => post(`/api/admin/sources/${id}`, { name: `Source ${id}`, ...body }, admin);
  const of = async (id) => (await json(get('/api/sites'))).sites.find((s) => s.id === id).topics;
  assert.deepEqual(await of('small'), []);
  await set('small', { topics: ['science', 'nonsense', 'science', 'toString', 7, 'music', 'books', 'sports'] });
  assert.deepEqual((await of('small')).map((x) => x.id), ['science', 'music', 'books']);
  assert.deepEqual((await of('small'))[0], { id: 'science', en: 'science', el: 'επιστήμη' });
  await set('small', {}); assert.equal((await of('small')).length, 3, 'an older page says nothing of them: they stay');
  await set('show', { topics: ['science'] });
  const found = await json(get('/api/search?topic=science'));
  assert.deepEqual(found.sites.sort(), ['show', 'small']);
  assert.deepEqual(new Set(found.articles.map((a) => a.siteId)), new Set(['show', 'small']));
  assert.deepEqual(found.articles.map((a) => a.publishedAt), found.articles.map((a) => a.publishedAt).sort((x, y) => y - x), 'newest first');
  // Someone's own source: theirs only.
  db.prepare("UPDATE custom_sources SET site = json_set(site, '$.topics', json('[\"science\"]')) WHERE id = 'c00000001'").run();
  assert.ok(!(await json(get('/api/search?topic=science'))).sites.includes('c00000001'));
  assert.deepEqual(await json(get("/api/search?topic=no'pe")), { sites: [], articles: [], episodes: [] });
  const list = await json(get('/api/admin/sources', admin));
  assert.equal(Object.keys(list.topics).length, 15); assert.deepEqual(list.sources.find((s) => s.id === 'show').topics, ['science']);
  for (const id of ['small', 'show']) { await set(id, { topics: [] }); assert.deepEqual(await of(id), []); }
});

test('stars: the account\'s, the latest wins, and kept past the archive\'s end', async () => {
  const me = await signIn('stars@example.org'), someone = await signIn('stars2@example.org');
  const send = (since, stars, who = me) => json(post('/api/stars', { since, stars }, who));
  assert.equal((await post('/api/stars', { since: 0, stars: [] })).status, 401);
  assert.equal((await post('/api/stars', { since: 0, user: 'x', stars: [] }, me)).status, 401, 'someone else than the app thinks');
  assert.equal((await post('/api/stars', { since: 0 }, me)).status, 400);
  db.prepare("INSERT INTO episodes (id, site_id, title, published_at, item, seen_at) VALUES ('listed-only', 'show', 'Old one', 1, '{}', ?)").run(NOW);
  const first = await send(0, [{ id: lakes, starred: true, ago: 400 * DAY }, { id: sound, starred: true }, { id: 'listed-only', starred: true }, { id: 'nothing', starred: true }, null]);
  assert.deepEqual(first.stars, { [lakes]: 1, [sound]: 1, 'listed-only': 1 });
  assert.deepEqual((await send(0, [], someone)).stars, {}, 'nobody else\'s');
  await new Promise((r) => setTimeout(r, 5));
  const at = Date.now();
  await send(at, [{ id: sound, starred: false }]);
  assert.deepEqual((await send(at, [])).stars, { [sound]: 0 }, 'the others hear');
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual((await send(Date.now(), [{ id: sound, starred: true, ago: 60e3 }])).stars, { [sound]: 0 }, 'an older one, sent late');
  const batch = (who) => json(post('/api/articles/batch', { sites: { small: 0 } }, who));
  assert.deepEqual((await batch(me)).starred, [lakes]);
  assert.equal((await batch(someone)).starred, undefined);
  // The archive's end: starred ones stay.
  const { q } = await import('../../server/db.js');
  const put = (name) => { const id = article('n4', name, 1000); db.prepare('UPDATE articles SET archived = 1 WHERE id = ?').run(id); return id; };
  const kept = put('old-starred'), gone = put('old-plain');
  await send(0, [{ id: kept, starred: true }]);
  q.pruneArchive.run(2000);
  assert.ok(q.hasArticle.get(kept)); assert.ok(!q.hasArticle.get(gone));
});

test('restore: the other devices\' sources and the stars, whole', async () => {
  const me = await signIn('restore@example.org'), someone = await signIn('restore2@example.org');
  const user = (await json(get('/api/me', me))).user.id, A = { ...me, 'x-op-device': 'rest-aaaa' }, B = { ...me, 'x-op-device': 'rest-bbbb' };
  const put = (who, sites, kind) => post('/api/my-sources', { user, sites, kind }, who);
  assert.equal((await put({ 'x-op-device': 'rest-aaaa' }, ['n1'])).status, 401);
  assert.equal((await put({ ...someone, 'x-op-device': 'rest-aaaa' }, ['n1'])).status, 401);
  assert.equal((await put(me, ['n1'])).status, 400);
  assert.equal((await put(A, ['n2', 'n1', 'n1', 'nothing', 5], 'android')).status, 204);
  const lists = async (who) => (await json(get('/api/restore', who))).lists.map(({ at, ...l }) => l);
  assert.deepEqual(await lists(A), [], 'not its own');
  assert.deepEqual(await lists(B), [{ kind: 'android', sites: ['n1', 'n2'], gone: 0 }]);
  await put(A, []); assert.equal((await lists(B)).length, 1, 'none on: what it had stays');
  assert.deepEqual(await lists({ ...someone, 'x-op-device': 'rest-cccc' }), []);
  assert.equal((await get('/api/restore')).status, 401);
  db.prepare('UPDATE device_sources SET sites = ? WHERE device = ?').run('["n1","left"]', 'rest-aaaa');
  assert.deepEqual(await lists(B), [{ kind: 'android', sites: ['n1'], gone: 1 }]);
  // One from each kind: the last changed. Saying the same again doesn't make a list newer.
  const C = { ...me, 'x-op-device': 'rest-cccc' }, D = { ...me, 'x-op-device': 'rest-dddd' }, later = () => new Promise((r) => setTimeout(r, 5));
  await later(); await put(C, ['n2'], 'android'); await later(); await put(D, ['n1', 'n2'], 'web'); await later(); await put(A, ['n1'], 'android');
  assert.deepEqual(await lists(B), [{ kind: 'android', sites: ['n1'], gone: 0 }, { kind: 'web', sites: ['n1', 'n2'], gone: 0 }]);
  await later(); await put(C, ['n2'], 'android');
  assert.deepEqual((await lists(B)).map((l) => l.sites), [['n1'], ['n1', 'n2']]);
  assert.deepEqual((await lists(A)).map((l) => l.sites), [['n1', 'n2'], ['n2']], 'not its own: the one before it');
  // Starred ones, archived and only listed too; not what the account didn't star.
  db.prepare("INSERT OR IGNORE INTO episodes (id, site_id, title, published_at, item, seen_at) VALUES ('listed-two', 'show', 'Old two', 1, ?, ?)").run('{"enclosure":{"url":"https://show.example.org/2.mp3","type":"audio/mpeg"}}', NOW);
  await json(post('/api/stars', { since: 0, stars: [lakes, 'listed-two'].map((id) => ({ id, starred: true })) }, me));
  assert.deepEqual((await json(get('/api/restore', B))).stars.sort(), [lakes, 'listed-two'].sort());
  const r = await json(post('/api/stars/articles', { ids: [lakes, other, 'listed-two'] }, me));
  assert.deepEqual(r.articles.map((a) => [a.id, !!a.later]), [[lakes, false], ['listed-two', true]]);
  assert.match(r.articles[0].content, /Water/);
  db.prepare("DELETE FROM episodes WHERE id = 'listed-two'").run();
  assert.deepEqual((await json(post('/api/stars/articles', { ids: ['listed-two'] }, me))).gone, ['listed-two']);
  assert.equal((await post('/api/stars/articles', { ids: [lakes] })).status, 401);
  const { q } = await import('../../server/db.js');
  q.pruneSources.run(Date.now() + 1); assert.deepEqual(await lists(B), []);
});
