// Adding a source while a run is going on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, feed, page, sleep } from './lib.mjs';

ownData();
const { db } = await import('../../server/db.js');
const { fetchNews, fetchOne } = await import('../../server/fetcher.js');

const addSite = (s) => db.prepare('INSERT INTO custom_sources (id, feed, site, created_at) VALUES (?, ?, ?, ?)').run(s.id, s.feed, JSON.stringify(s), Date.now());
const count = (id) => db.prepare('SELECT COUNT(*) AS n FROM articles WHERE site_id = ?').get(id).n;
const clear = () => db.exec('DELETE FROM custom_sources; DELETE FROM articles; DELETE FROM feed_cache');

test('a source added while a run is going on keeps its first articles', async () => {
  clear();
  const web = await site(async (req, res, url) => {
    if (url.pathname === '/slow/feed') await sleep(1500); // the run is still busy with this one
    if (url.pathname.endsWith('/feed')) {
      res.writeHead(200, { 'content-type': 'application/rss+xml' });
      return res.end(feed(web.url, [url.pathname.replace('feed', 'story')]));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Story'));
  });
  try {
    addSite({ id: 'c00000002', name: 'Slow', url: web.url, feed: web.url + '/slow/feed', lang: 'en' });
    const run = fetchNews();
    await sleep(300);
    const added = { id: 'c00000003', name: 'New', url: web.url, feed: web.url + '/new/feed', lang: 'en' };
    addSite(added); // as adding a source does: the entry, then its first fetch
    await fetchOne(added);
    assert.equal(count('c00000003'), 1, 'its first fetch brought an article');
    await run;
    assert.equal(count('c00000003'), 1, 'the run that was going on left it alone');
  } finally { web.close(); }
});
