// robots.txt: only the group that names OfflinePress (or *) speaks for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, feed, page } from './lib.mjs';

ownData();
const { addDefault, firstFetches } = await import('../../server/sources.js');

let n = 0; // a path of its own each time: one feed is the same source, whatever its port
async function addWith(robots) {
  const at = `/${++n}/feed`;
  const web = await site((req, res, url) => {
    if (url.pathname === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(robots); }
    if (url.pathname === at) { res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(feed(web.url, ['/story'])); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page('Story'));
  });
  try {
    const [status, body] = await addDefault(null, { url: web.url + at });
    await firstFetches();
    return status === 200 ? (body.builtin ? 'known already' : 'added') : body.error;
  } finally { web.close(); }
}

test('rules for OfflinePress are followed', async () => {
  assert.equal(await addWith('User-agent: OfflinePress\nDisallow: /\n'), 'robots');
});
test('rules for everyone are followed', async () => {
  assert.equal(await addWith('User-agent: *\nDisallow: /\n'), 'robots');
});
test('rules for another reader whose name is part of ours are not', async () => {
  assert.equal(await addWith('User-agent: press\nDisallow: /\n\nUser-agent: *\nAllow: /\n'), 'added');
});
test('a group with no name is nobody\'s', async () => {
  assert.equal(await addWith('User-agent:\nDisallow: /\n\nUser-agent: *\nAllow: /\n'), 'added');
});
