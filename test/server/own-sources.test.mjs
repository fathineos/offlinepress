// Sources people add: finding the feed, limits, requests to the admin, defaults, removing.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownData, site, feed, page } from './lib.mjs';

ownData({ MEDIA_GAP_SECONDS: '0', MEDIA_PER_HOUR: '1000' });
const { db } = await import('../../server/db.js');
const S = await import('../../server/sources.js');

// One made-up website; the first part of the path says what it is.
//   /news…/feed    a news feed          /show…/feed  a podcast's
//   /page…/        a page that names its feed (/news-of-page…/feed)
//   /blog…/        a page that names none, with one at /blog…/feed
//   /none…/        no feed anywhere     /shut…/feed  a feed whose articles are blocked
let web;
before(async () => {
  web = await site((req, res, url) => {
    const [, first, second = ''] = url.pathname.split('/');
    const say = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (second === 'feed' && /^(news|blog|shut)/.test(first)) return say(200, 'application/rss+xml', feed(web.url, [`/${first}/story`]));
    if (second === 'feed' && first.startsWith('show')) {
      return say(200, 'application/rss+xml', `<?xml version="1.0"?><rss version="2.0"><channel><title>Show</title>
        <item><title>Episode</title><guid>${first}-1</guid><enclosure url="${web.url}/missing/${first}.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`);
    }
    if (first.startsWith('page') && !second) return say(200, 'text/html', `<html><head><link rel="alternate" type="application/rss+xml" href="/news-of-${first}/feed"></head><body>Home</body></html>`);
    if (/^(blog|none)/.test(first) && !second) return say(200, 'text/html', '<html><body>Home</body></html>');
    if (second === 'story') return first.startsWith('shut') ? say(403, 'text/html', 'no') : say(200, 'text/html', page('Story'));
    say(404, 'text/plain', 'not here');
  });
});
after(() => web.close());
beforeEach(async () => {
  await S.firstFetches();
  db.exec('DELETE FROM custom_sources; DELETE FROM user_sources; DELETE FROM source_requests; DELETE FROM source_imports; DELETE FROM source_moves; DELETE FROM articles; DELETE FROM feed_cache; DELETE FROM failures');
});
const add = async (user, at, more = {}) => { const [status, body] = await S.addSource(user, { url: web.url + at, ...more }); await S.firstFetches(); return { status, ...body }; };
const row = (id) => db.prepare('SELECT * FROM custom_sources WHERE id = ?').get(id);
const articles = (id) => db.prepare('SELECT count(*) n FROM articles WHERE site_id = ?').get(id).n;

test('a feed, a page that names its feed, and a page with one at the usual place', async () => {
  for (const [at, found] of [['/news1/feed', '/news1/feed'], ['/page1', '/news-of-page1/feed'], ['/blog1', '/blog1/feed']]) {
    const r = await add('ann', at);
    assert.equal(r.status, 200, at + ': ' + r.error);
    assert.equal(row(r.source).feed, web.url + found);
    assert.equal(articles(r.source), 1, 'its first articles came at once');
  }
});

test('what is no web address is refused, without a request to the admin', async () => {
  for (const url of ['', 'two words', 'ftp://example.org/feed', 'file:///etc/passwd', 'localhost']) assert.deepEqual(await S.addSource('ann', { url }), [400, { error: 'url' }]);
  assert.equal(S.requestsOf('ann').length, 0);
});

test('the same feed added by two people is one source, and goes with the last of them', async () => {
  const a = await add('ann', '/news1/feed'), b = await add('bob', '/news1/feed');
  assert.equal(a.source, b.source);
  S.removeSource('ann', a.source);
  assert.ok(row(a.source));
  assert.deepEqual([[...S.mySourceIds('ann')], [...S.mySourceIds('bob')]], [[], [a.source]]);
  S.removeSource('bob', a.source);
  assert.equal(row(a.source), undefined);
  assert.equal(articles(a.source), 0);
});

test('nobody can remove a source they do not have', async () => {
  const a = await add('ann', '/news1/feed');
  S.removeSource('eve', a.source);
  assert.ok(row(a.source));
  assert.equal(articles(a.source), 1);
});

test('at most ten sources, waiting requests counted', async () => {
  for (let i = 0; i < 9; i++) assert.equal((await add('ann', `/news${i}/feed`)).status, 200);
  assert.ok((await add('ann', '/none1/')).request, 'the tenth waits for the admin');
  assert.deepEqual(await add('ann', '/news10/feed'), { status: 400, error: 'limit', max: 10 });
  assert.equal((await add('bob', '/news10/feed')).status, 200, 'the limit is each person\'s own');
});

test('at most three podcasts of the ten', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await add('ann', `/show${i}/feed`)).status, 200);
  assert.deepEqual(await add('ann', '/show3/feed'), { status: 400, error: 'limit-audio', max: 3 });
  assert.equal((await add('ann', '/news1/feed')).status, 200);
  assert.equal((await add('bob', '/show4/feed')).status, 200);
  assert.equal((await add('ann', '/show4/feed')).error, 'limit-audio', 'one someone else has counts the same');
});

test('at most twenty links an hour', async () => {
  for (let i = 0; i < 20; i++) await S.addSource('ann', { url: 'no address' });
  assert.deepEqual(await S.addSource('ann', { url: web.url + '/news1/feed' }), [429, { error: 'wait' }]);
  db.prepare('UPDATE source_imports SET at = at - 3601000').run();
  assert.equal((await add('ann', '/news1/feed')).status, 200);
});

test('a feed whose articles are blocked is added with limited access', async () => {
  const r = await add('ann', '/shut1/feed');
  assert.deepEqual([r.status, r.limited], [200, true]);
  assert.ok(JSON.parse(row(r.source).site).limited);
});

test('one that is offered to everyone is not added again', async () => {
  const [, d] = await S.addDefault(null, { url: web.url + '/news1/feed' });
  await S.firstFetches();
  const r = await add('ann', '/news1/feed');
  assert.deepEqual([r.source, r.builtin], [d.source, true]);
  assert.equal(S.mySourceIds('ann').size, 0);
});

test('a link without a feed waits for the admin, once however often it is tried', async () => {
  const a = await add('ann', '/none1/'), b = await add('ann', '/none1/');
  assert.equal(a.error, 'nofeed');
  assert.equal(a.request, b.request);
  assert.equal(S.listRequests().length, 1);
  assert.equal(S.requestsOf('ann')[0].status, 'pending');
  assert.equal(S.requestsOf('bob').length, 0);
});

test('the admin adds the feed they found, for that person', async () => {
  const { request } = await add('ann', '/none1/');
  const [status, out] = await S.answerRequest(request, { action: 'add', url: web.url + '/news1/feed', note: ' Here it is ' });
  await S.firstFetches();
  assert.equal(status, 200);
  assert.deepEqual([...S.mySourceIds('ann')], [out.source]);
  const [r] = S.requestsOf('ann');
  assert.deepEqual([r.status, r.note, r.source_id], ['added', 'Here it is', out.source]);
  assert.equal((await S.answerRequest(request, { action: 'decline' }))[0], 409, 'answered once');
});

test('the admin adds it for everyone', async () => {
  const { request } = await add('ann', '/none1/');
  const [, out] = await S.answerRequest(request, { action: 'add', url: web.url + '/news1/feed', everyone: true });
  await S.firstFetches();
  assert.equal(row(out.source).shared, 1);
  assert.equal(S.mySourceIds('ann').size, 0);
  assert.equal(S.requestsOf('ann')[0].status, 'added');
});

test('one the admin adds for themselves is only theirs, and leaves no request when it fails', async () => {
  const [, no] = await S.addForAdmin('ann', { url: web.url + '/none1/' });
  assert.equal(no.error, 'nofeed');
  assert.equal(no.request, undefined);
  assert.equal(S.requestsOf('ann').length, 0);
  const [, d] = await S.addForAdmin('ann', { url: web.url + '/news1/feed' });
  assert.deepEqual(S.mySourceIds('ann') instanceof Set ? [...S.mySourceIds('ann')] : S.mySourceIds('ann'), [d.source]);
  assert.equal(db.prepare('SELECT shared FROM custom_sources WHERE id = ?').get(d.source).shared, 0);
  await S.firstFetches();
});

test('a link of the admin\'s that does not work leaves the request waiting', async () => {
  const { request } = await add('ann', '/none1/');
  const [status, out] = await S.answerRequest(request, { action: 'add', url: web.url + '/none2/' });
  assert.deepEqual([status, out.error], [400, 'nofeed']);
  assert.equal(S.listRequests().length, 1);
});

test('declining it, or the person taking it back', async () => {
  const one = (await add('ann', '/none1/')).request, two = (await add('ann', '/none2/')).request;
  await S.answerRequest(one, { action: 'decline', note: 'Closed down' });
  assert.equal(S.cancelRequest('eve', two)[0], 404, 'only their own');
  assert.equal(S.cancelRequest('ann', two)[0], 200);
  assert.deepEqual(S.requestsOf('ann').map((r) => [r.status, r.note]), [['declined', 'Closed down']]);
  assert.equal(S.cancelRequest('eve', one)[0], 404);
  assert.equal(S.cancelRequest('ann', one)[0], 200);
  assert.deepEqual(S.requestsOf('ann'), [], 'dismissed: off their list');
  const kept = S.listRequests(true).find((r) => r.id === one);
  assert.deepEqual([kept.status, kept.note], ['dismissed', 'Closed down'], 'the admin keeps the answer');
  assert.equal(S.listRequests().length, 0);
});

test('one made a default leaves people\'s lists and keeps its id and articles', async () => {
  const a = await add('ann', '/news1/feed');
  assert.equal(S.makeDefault(a.source)[0], 200);
  assert.equal(S.makeDefault(a.source)[0], 409);
  assert.equal(S.mySourceIds('ann').size, 0);
  assert.deepEqual([row(a.source).shared, articles(a.source)], [1, 1]);
  S.removeSource('ann', a.source);
  assert.ok(row(a.source), 'a person can\'t remove a default');
  assert.equal(S.removeDefault(a.source)[0], 200);
  assert.equal(articles(a.source), 0);
});

const file = path.join(process.env.DATA_DIR, 'sources.json');
const entry = (id, at) => ({ id, name: id, url: web.url, feed: web.url + at });

test('sources.json: read once, entries updated, one people added folded into its default', async () => {
  const a = await add('ann', '/news1/feed');
  fs.writeFileSync(file, JSON.stringify([entry('one', '/news1/feed'), entry('two', '/news2/feed')]));
  S.importDefaults();
  assert.deepEqual(S.listDefaults().map((s) => s.id), ['one', 'two']);
  assert.deepEqual(S.sourceMoves(), { [a.source]: 'one' });
  assert.deepEqual([row(a.source), articles(a.source), S.mySourceIds('ann').size], [undefined, 0, 0]);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, JSON.stringify([{ ...entry('two', '/news2/feed'), name: 'Second' }]));
  S.importDefaults();
  assert.deepEqual(S.listDefaults().map((s) => s.name), ['one', 'Second']);
});

test('a sources.json with a mistake changes nothing', () => {
  for (const bad of [{}, [entry('one', '/news1/feed'), entry('one', '/news2/feed')], [entry('one', '/news1/feed'), { id: 'two' }], [entry('one', '/news1/feed'), entry('two', '/news1/feed')]]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.throws(() => S.importDefaults());
    assert.equal(S.listDefaults().length, 0);
  }
  fs.rmSync(file);
});

test('articles but no sources: the server does not start, as it would delete them all', () => {
  db.prepare("INSERT INTO articles (id, site_id, url, title, content, published_at, fetched_at) VALUES ('x', 'one', 'u', 't', 'c', 1, 1)").run();
  assert.throws(() => S.importDefaults(), /no sources/);
});

test('an icon: no picture there, or a site that refuses the server, said apart', async () => {
  fs.writeFileSync(file, JSON.stringify([{ ...entry('one', '/news1/feed'), url: web.url + '/none1' }, { ...entry('two', '/news2/feed'), url: web.url + '/shut2/story' }]));
  S.importDefaults();
  assert.deepEqual(await S.findIcons({ source: 'one' }), [404, { error: 'noicon' }]);
  assert.deepEqual(await S.findIcons({ source: 'two' }), [404, { error: 'blocked' }]);
});
