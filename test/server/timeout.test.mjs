// REQUEST_TIMEOUT_MS covers the whole answer, not only its headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, site, sleep } from './lib.mjs';

ownData({ REQUEST_TIMEOUT_MS: '300' });
const { fetchWithTimeout } = await import('../../server/util.js');

test('a site that stops in the middle of a page is given up on', async () => {
  const slow = await site((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.write('<html>'); }); // and never ends
  try {
    const res = await fetchWithTimeout(slow.url + '/');
    const out = await Promise.race([res.text().then(() => 'read', () => 'gave up'), sleep(3000).then(() => 'still waiting')]);
    assert.equal(out, 'gave up');
  } finally { slow.close(); }
});
