// A site without a feed, read from its front page: which links, how many, and when it refuses.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, page } from './lib.mjs';

ownData({ FRONTPAGE_PER_HOUR: '4', FRONTPAGE_GAP_SECONDS: '0.2', BREAKER_TRIPS: '1' });
const { db } = await import('../../server/db.js');
const { fetchNews } = await import('../../server/fetcher.js');
const { articleLinks, publishedAt } = await import('../../server/frontpage.js');

beforeEach(() => db.exec('DELETE FROM custom_sources; DELETE FROM articles; DELETE FROM failures; DELETE FROM site_status'));
const rows = () => db.prepare('SELECT * FROM articles ORDER BY url').all();
const error = () => db.prepare('SELECT last_error FROM site_status').get()?.last_error;
const story = (n, at) => page(`The story of ${n}`).replace('<head>', `<head><meta property="article:published_time" content="${at}">`);
const front = (...paths) => `<html><body>${paths.map((p) => `<a href="${p}">x</a>`).join('')}</body></html>`;

/** `pages`: path -> html, or a number for an HTTP error. */
async function web(pages, more = {}) {
  const at = [];
  const w = await site((req, res, url) => {
    at.push([url.pathname, Date.now()]);
    const p = pages[url.pathname] ?? 404;
    res.writeHead(typeof p === 'number' ? p : 200, { 'content-type': url.pathname === '/robots.txt' ? 'text/plain' : 'text/html' });
    res.end(typeof p === 'number' ? '' : p);
  });
  const s = { id: 'paper', name: 'Paper', url: w.url + '/', feed: w.url + '/', lang: 'en', feedType: 'page', ...more };
  db.prepare('INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, ?, 1)').run(s.id, s.feed, JSON.stringify(s), Date.now());
  return Object.assign(w, { at, read: () => at.filter(([p]) => p !== '/robots.txt').map(([p]) => p) });
}

test('only the page’s own articles are taken as links, once each', () => {
  const html = front('/', '/news/', '/news/a-story-about-boats/', 'https://x.example/news/a-story-about-boats/?from=top#c', '/tag/some-long-tag-name/', '/author/jo/',
    'https://other.example/a-story-from-elsewhere/', '/img/a-photo-of-boats.jpg', 'mailto:a-b-c-d@x.example', '/news/sport/the-big-match-tonight');
  assert.deepEqual(articleLinks(html, 'https://x.example/', ['/tag/']), ['https://x.example/news/a-story-about-boats/', 'https://x.example/news/sport/the-big-match-tonight']);
  assert.equal(publishedAt(story('x', '2026-05-04T10:00:00+00:00')), Date.parse('2026-05-04T10:00:00Z'));
  assert.equal(publishedAt('<p>none</p>'), null);
});

test('new articles are read whole with their date, slowly, within the hour’s limit, and robots.txt followed', async () => {
  const day = new Date(Date.now() - 3600e3).toISOString();
  const w = await web({
    '/robots.txt': 'User-agent: *\nDisallow: /private/\n',
    '/': front('/private/not-for-any-reader/', '/news/one-story-to-read/', '/news/two-stories-to-read/', '/news/three-stories-to-read/', '/news/four-stories-to-read/'),
    '/news/one-story-to-read/': story('one', day), '/news/two-stories-to-read/': story('two', day), '/news/three-stories-to-read/': story('three', day), '/news/four-stories-to-read/': story('four', day),
  });
  try {
    await fetchNews();
    assert.deepEqual(w.read(), ['/', '/news/one-story-to-read/', '/news/two-stories-to-read/', '/news/three-stories-to-read/'], 'four pages, the front page one of them');
    const times = w.at.filter(([p]) => p !== '/robots.txt').map(([, t]) => t);
    times.slice(1).forEach((t, i) => assert.ok(t - times[i] >= 150, `${t - times[i]} ms apart`));
    const one = rows().find((r) => r.url.includes('/one-'));
    assert.equal(one.title, 'The story of one'); assert.match(one.content, /harbour was quiet/); assert.equal(one.published_at, Date.parse(day));
    await fetchNews();
    assert.equal(w.read().length, 4, 'nothing more this hour'); assert.equal(rows().length, 3);
  } finally { w.close(); }
});

test('a site that refuses isn’t asked again while it rests', async () => {
  const w = await web({ '/': front('/news/one-story-to-read/', '/news/two-stories-to-read/'), '/news/one-story-to-read/': 403, '/news/two-stories-to-read/': story('two', '') });
  try {
    await fetchNews();
    assert.deepEqual(w.read(), ['/', '/news/one-story-to-read/'], 'stopped at the refusal');
    assert.match(error(), /403/);
    await fetchNews();
    assert.equal(w.read().length, 2); assert.match(error(), /resting/);
  } finally { w.close(); }
});

test('a page without articles is said to be a failure', async () => {
  const w = await web({ '/': front('/about/', '/news/') });
  try { await fetchNews(); assert.match(error(), /no articles found/); } finally { w.close(); }
});
