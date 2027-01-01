// A news run: what the feeds bring, and what happens to old articles.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, feed, page } from './lib.mjs';

ownData();
const { db, contentOf, fillSlugs, searchArticles } = await import('../../server/db.js');
const { fetchNews, purgeSite } = await import('../../server/fetcher.js');
const { hash } = await import('../../server/util.js');

const DAY = 86400e3;
const addSite = (s) => { db.prepare('INSERT INTO custom_sources (id, feed, site, created_at) VALUES (?, ?, ?, ?)').run(s.id, s.feed, JSON.stringify({ name: s.id, url: s.feed, lang: 'en', ...s }), Date.now()); return s; };
const rows = (id) => db.prepare('SELECT * FROM articles WHERE site_id = ? ORDER BY url').all(id);
const status = (id) => db.prepare('SELECT * FROM site_status WHERE site_id = ?').get(id);
function put(siteId, id, age, extra = {}) {
  const at = Date.now() - age * DAY;
  db.prepare('INSERT INTO articles (id, site_id, url, title, content, image, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, siteId, `https://example.org/${id}`, extra.title || `Title ${id}`, extra.content || '<p>Text</p>', extra.image || null, at, at);
}
beforeEach(() => db.exec('DELETE FROM custom_sources; DELETE FROM articles; DELETE FROM feed_cache; DELETE FROM failures; DELETE FROM site_status; DELETE FROM images; DELETE FROM votes'));

/** A site whose pages are `pages`: path -> html, or a number for an HTTP error. */
const web = async (items, pages = {}, head = {}) => {
  const w = await site((req, res, url) => {
    if (url.pathname === '/feed') { res.writeHead(200, { 'content-type': 'application/rss+xml', ...head }); return res.end(typeof w.items === 'string' ? w.items : feed(w.url, w.items)); }
    const p = pages[url.pathname] ?? page(`Page ${url.pathname}`);
    res.writeHead(typeof p === 'number' ? p : 200, { 'content-type': 'text/html' });
    res.end(typeof p === 'number' ? '' : p);
  });
  w.items = items;
  return w;
};

test('new articles are stored whole, with a name for their link, and found by search', async () => {
  const w = await web(['/one', '/two']);
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    await fetchNews();
    const [one] = rows('news');
    assert.equal(rows('news').length, 2);
    assert.equal(one.title, 'Story /one');
    assert.match(one.content, /harbour was quiet/);
    assert.match(one.slug, /^news-\d{4}-\d\d-\d\d-story-one$/);
    assert.equal(searchArticles('story').length, 2);
    assert.deepEqual([status('news').added, status('news').added_total, status('news').last_error], [2, 2, null]);
  } finally { w.close(); }
});

test('the next run reads only what is new', async () => {
  const w = await web(['/one']);
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    await fetchNews();
    w.items = ['/two', '/one'];
    await fetchNews();
    assert.equal(rows('news').length, 2);
    assert.equal(w.hits.filter((h) => h === '/one').length, 1);
  } finally { w.close(); }
});

test('a page with hardly any text is no article, and is given up after three tries', async () => {
  const w = await web(['/gallery', '/one'], { '/gallery': '<html><body><article><p>Photos.</p></article></body></html>' });
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    for (let i = 0; i < 5; i++) await fetchNews();
    assert.deepEqual(rows('news').map((r) => r.title), ['Story /one']);
    assert.equal(w.hits.filter((h) => h === '/gallery').length, 3);
  } finally { w.close(); }
});

test('a feed that fails is noted, and the other sources go on', async () => {
  const w = await web('this is no feed'), ok = await web(['/one']);
  try {
    addSite({ id: 'broken', feed: w.url + '/feed' });
    addSite({ id: 'fine', feed: ok.url + '/feed' });
    await fetchNews();
    assert.ok(status('broken').last_error);
    assert.equal(rows('fine').length, 1);
    w.items = ['/one'];
    await fetchNews();
    assert.equal(status('broken').last_error, null, 'forgotten once it works');
  } finally { w.close(); ok.close(); }
});

test('of a limited-access source only the feed is read, never its pages', async () => {
  const w = await web([]);
  w.items = `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title><item><title>Closed</title><link>${w.url}/closed</link><description>A short &lt;b&gt;teaser&lt;/b&gt;</description></item></channel></rss>`;
  try {
    addSite({ id: 'limited', feed: w.url + '/feed', limited: true });
    await fetchNews();
    assert.equal(rows('limited')[0].content, '<p>A short teaser</p>');
    assert.ok(!w.hits.includes('/closed'));
  } finally { w.close(); }
});

test('old articles go to the archive, still whole and still found; five years on they go', async () => {
  const w = await web([]);
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    addSite({ id: 'keeps', feed: w.url + '/keeps/feed', keepDays: 30 });
    put('news', 'fresh', 6); put('news', 'old', 8, { content: '<p>Παλιό κείμενο</p>', title: 'Λίμνες' }); put('news', 'ancient', 1900);
    put('keeps', 'kept', 20); put('keeps', 'past', 31);
    fillSlugs();
    await fetchNews();
    const at = Object.fromEntries(db.prepare('SELECT * FROM articles').all().map((r) => [r.id, r]));
    assert.deepEqual(Object.keys(at).filter((id) => at[id].archived).sort(), ['old', 'past']);
    assert.ok(!at.fresh.archived && !at.kept.archived && !at.ancient);
    assert.equal(at.old.content, '');
    assert.equal(contentOf(at.old), '<p>Παλιό κείμενο</p>');
    assert.equal(searchArticles('λιμνες')[0].id, 'old');
    assert.equal(searchArticles('ancient').length, 0, 'out of the search index too');
  } finally { w.close(); }
});

test('pictures: those in use stay, the archive\'s for as long as it is kept, the rest go', async () => {
  const w = await web([]);
  const pic = (name) => hash(name), old = Date.now() - 10 * DAY;
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    put('news', 'fresh', 2, { image: `img/${pic('lead')}`, content: `<p>x</p><img src="img/${pic('inside')}">` });
    put('news', 'old', 9, { image: `img/${pic('archived')}` });
    for (const p of ['lead', 'inside', 'archived', 'nobody']) db.prepare('INSERT INTO images (hash, url, seen_at) VALUES (?, ?, ?)').run(pic(p), `https://example.org/${p}.jpg`, old);
    await fetchNews();
    const left = new Set(db.prepare('SELECT hash FROM images').all().map((r) => r.hash));
    assert.deepEqual(['lead', 'inside', 'archived', 'nobody'].map((p) => left.has(pic(p))), [true, true, true, false]);
  } finally { w.close(); }
});

test('articles of a source that is gone go with the next run', async () => {
  const w = await web(['/one']);
  try {
    addSite({ id: 'news', feed: w.url + '/feed' });
    put('gone', 'x', 1);
    await fetchNews();
    assert.deepEqual([rows('gone').length, rows('news').length], [0, 1]);
  } finally { w.close(); }
});

test('deleting a source takes all of its own, and leaves pictures another one shows', async () => {
  const shared = hash('shared'), own = hash('own');
  put('going', 'a', 1, { image: `img/${shared}`, content: `<img src="img/${own}">` });
  put('staying', 'b', 1, { image: `img/${shared}` });
  for (const h of [shared, own]) db.prepare('INSERT INTO images (hash, url, seen_at) VALUES (?, ?, ?)').run(h, 'https://example.org/p.jpg', Date.now());
  db.prepare('INSERT INTO votes (device, article_id, site_id, vote, at) VALUES (?, ?, ?, 1, ?)').run('device-1', 'a', 'going', Date.now());
  for (const [id, site] of [['a', 'going'], ['deleted-before', 'going'], ['b', 'staying']]) db.prepare('INSERT INTO reads (user_id, article_id, read, at, changed, site_id) VALUES (?, ?, 1, ?, ?, ?)').run('ann', id, Date.now(), Date.now(), site);
  const r = purgeSite({ id: 'going', feed: 'https://example.org/feed' });
  assert.deepEqual([r.articles, r.pictures], [1, 1]);
  assert.deepEqual([rows('going').length, rows('staying').length], [0, 1]);
  assert.deepEqual(db.prepare('SELECT hash FROM images').all().map((x) => x.hash), [shared]);
  assert.equal(db.prepare('SELECT count(*) n FROM votes').get().n, 0);
  assert.deepEqual(db.prepare('SELECT article_id AS id FROM reads').all().map((x) => x.id), ['b']);
});
