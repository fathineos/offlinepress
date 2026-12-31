// Adding a source whose site stops in the middle of an answer: it can't be reached, not a server error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, sleep, feed, page } from './lib.mjs';

ownData({ REQUEST_TIMEOUT_MS: '400' });
const { addDefault, firstFetches } = await import('../../server/sources.js');

/** Adds `address` of a site that begins to answer `where`, and never ends. */
async function add(where, address, has = {}) {
  const web = await site((req, res, url) => {
    if (url.pathname === where) { res.writeHead(200, { 'content-type': 'text/html' }); return res.write('<html>'); }
    const body = has[url.pathname]?.(web.url);
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body);
  });
  try {
    const got = await Promise.race([addDefault(null, { url: web.url + address }), sleep(6000).then(() => ['still waiting', {}])]);
    await firstFetches();
    return [got[0], got[1].error];
  } finally { web.close(); }
}

test('the page stops', async () => assert.deepEqual(await add('/', '/'), [400, 'unreachable']));
test('the feed stops', async () => { const [status, error] = await add('/feed', '/feed'); assert.equal(status, 400); assert.notEqual(error, 'failed'); });
test('one of the usual feed addresses stops: the next is tried', async () => {
  assert.deepEqual(await add('/feed', '/', { '/': () => page('Home'), '/rss': (u) => feed(u, ['/story']), '/story': () => page('Story') }), [200, undefined]);
});
