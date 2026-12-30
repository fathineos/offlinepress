// What the server tests start from: a data folder of their own, and a small web
// server on this machine to play the sites (NO_EXTERNAL lets fetch() reach it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

/** Call before importing anything of the server: it opens its database when loaded. */
export function ownData(env = {}) {
  Object.assign(process.env, { NO_EXTERNAL: '1', OWN_SOURCES_ONLINE: '1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'op-test-')), ...env });
}

/** A made-up site: `handle(req, res, url)` answers each request. Gives { url, hits, close }. */
export async function site(handle) {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); handle(req, res, new URL(req.url, 'http://x')); });
  await new Promise((go) => server.listen(0, '127.0.0.1', go));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => { server.closeAllConnections(); server.close(); } };
}

export const feed = (base, items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Test site</title><link>${base}/</link><description>News</description>
${items.map((p) => `<item><title>Story ${p}</title><link>${base}${p}</link><pubDate>${new Date().toUTCString()}</pubDate></item>`).join('\n')}</channel></rss>`;

const words = 'The harbour was quiet that morning and the boats stayed in while the wind turned north. '.repeat(12);
export const page = (title) => `<!doctype html><html><head><title>${title}</title></head><body><article><h1>${title}</h1>
<p>${words}</p><p>${words}</p><p>${words}</p></article></body></html>`;

export const sleep = (ms) => new Promise((go) => setTimeout(go, ms));
