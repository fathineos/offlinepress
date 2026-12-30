// An article that could not be read is tried again by the next runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, feed, page } from './lib.mjs';

ownData();
const { db } = await import('../../server/db.js');
const { fetchNews } = await import('../../server/fetcher.js');

const addSite = (s) => db.prepare('INSERT INTO custom_sources (id, feed, site, created_at) VALUES (?, ?, ?, ?)').run(s.id, s.feed, JSON.stringify(s), Date.now());
const count = (id) => db.prepare('SELECT COUNT(*) AS n FROM articles WHERE site_id = ?').get(id).n;
const clear = () => db.exec('DELETE FROM custom_sources; DELETE FROM articles; DELETE FROM feed_cache');

test('an article that failed is tried again, also when the feed has not changed', async () => {
  clear();
  let tries = 0;
  const web = await site((req, res, url) => {
    if (url.pathname === '/feed') {
      if (req.headers['if-none-match'] === '"v1"') { res.writeHead(304); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/rss+xml', etag: '"v1"' });
      return res.end(feed(web.url, ['/story']));
    }
    if (url.pathname === '/story' && tries++ === 0) { res.writeHead(503); return res.end('busy'); } // once
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Story'));
  });
  try {
    addSite({ id: 'c00000001', name: 'Test', url: web.url, feed: web.url + '/feed', lang: 'en' });
    await fetchNews();
    assert.equal(count('c00000001'), 0, 'the first try failed');
    await fetchNews();
    assert.equal(count('c00000001'), 1, 'the second run got it');
  } finally { web.close(); }
});
