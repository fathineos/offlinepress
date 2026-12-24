import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from './config.js';
import { q } from './db.js';
import { fetchAll, loadSites } from './fetcher.js';
import { convertOriginals, getImage } from './images.js';
import { MEDIA_VARIANTS, variantName, mediaDir } from './youtube.js';
import { log } from './util.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization' };

function send(req, res, status, body, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const h = { 'content-type': 'application/json; charset=utf-8', ...headers };
  const compressible = /json|text|javascript|svg|manifest/.test(h['content-type']);
  if (compressible && buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    buf = zlib.gzipSync(buf);
    h['content-encoding'] = 'gzip';
    h.vary = 'accept-encoding';
  }
  h['content-length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

/** 'news', 'podcast' or 'video': which section of the app a site belongs to. */
const siteKind = (s) => s.type === 'podcast' || (s.type === 'youtube' && s.media === 'audio') ? 'podcast'
  : s.type === 'youtube' ? 'video' : 'news';

function apiSites(req, res) {
  const counts = Object.fromEntries(q.countBySite.all().map((r) => [r.site_id, r]));
  const status = Object.fromEntries(q.allStatus.all().map((r) => [r.site_id, r]));
  const sites = loadSites().map((s) => ({
    id: s.id, name: s.name, short: s.short || null, url: s.url, lang: s.lang, keepDays: s.keepDays || null, kind: siteKind(s),
    articles: counts[s.id]?.n || 0,
    latest: counts[s.id]?.latest || null,
    lastError: status[s.id]?.last_error || null,
  }));
  send(req, res, 200, { sites, serverTime: Date.now() }, CORS);
}

const PAGE = 200;

function apiArticles(req, res, url) {
  const site = url.searchParams.get('site');
  const since = Number(url.searchParams.get('since') || 0);
  if (!site || !loadSites().some((s) => s.id === site)) return send(req, res, 400, { error: 'unknown site' }, CORS);
  const rows = q.articlesSince.all(site, since, PAGE + 1);
  const more = rows.length > PAGE;
  // Image paths are relative to the app; older rows stored them as /img/...
  const rel = (s) => s && s.replaceAll('src="/img/', 'src="img/');
  const articles = rows.slice(0, PAGE).map((r) => ({
    id: r.id, siteId: r.site_id, url: r.url, title: r.title, byline: r.byline, excerpt: r.excerpt,
    content: rel(r.content), image: r.image && r.image.replace(/^\/img\//, 'img/'), lang: r.lang, wordCount: r.word_count,
    publishedAt: r.published_at, fetchedAt: r.fetched_at,
    media: r.media_url ? { url: r.media_url, type: r.media_type, bytes: r.media_bytes, sizes: variantSizes(r.media_url), duration: r.duration } : null,
  }));
  send(req, res, 200, { articles, more, cursor: articles.at(-1)?.fetchedAt ?? since }, { ...CORS, 'cache-control': 'no-store' });
}

async function apiFetch(req, res) {
  if (process.env.ADMIN_TOKEN && req.headers.authorization !== `Bearer ${process.env.ADMIN_TOKEN}`) {
    return send(req, res, 401, { error: 'unauthorized' }, CORS);
  }
  fetchAll().catch((e) => log('fetch error', e));
  send(req, res, 202, { started: true }, CORS);
}

/** Sizes of an episode's smaller versions: { low, medium }, null while one isn't made yet. */
function variantSizes(mediaUrl) {
  const out = {};
  for (const v of Object.keys(MEDIA_VARIANTS)) {
    try { out[v] = fs.statSync(path.join(mediaDir, variantName(mediaUrl, v))).size; } catch { out[v] = null; }
  }
  return out;
}

/** Video/audio files, with Range support so players can seek. */
function serveMedia(req, res, name, quality) {
  // ?q=low / ?q=medium: that version, or the full one while it isn't made yet.
  const wanted = Object.hasOwn(MEDIA_VARIANTS, quality ?? '') ? quality : null;
  const low = wanted && fs.existsSync(path.join(mediaDir, variantName(name, wanted)));
  const file = path.join(mediaDir, low ? variantName(name, wanted) : name);
  let st;
  try { st = fs.statSync(file); } catch { return send(req, res, 404, { error: 'not found' }, CORS); }
  const type = file.endsWith('.mp4') ? 'video/mp4' : file.endsWith('.mp3') ? 'audio/mpeg' : 'audio/mp4';
  const fallback = wanted && !low; // may change once that version exists: don't cache it
  const headers = { ...CORS, 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': fallback ? 'no-cache' : 'public, max-age=31536000, immutable' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = st.size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${st.size}` });
      return res.end();
    }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  log(`media ${name}${low ? ` (${wanted})` : ''} ${status} ${req.headers.range || 'full'} (${Math.round((end - start + 1) / 1048576)} MB) ${(req.headers['user-agent'] || '').match(/Android [\d.]+|iPhone|Windows|Linux x86_64/)?.[0] || ''}`);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

async function serveImage(req, res, h, quality) {
  const img = await getImage(h, quality === 'low' || quality === 'medium' ? quality : 'high');
  if (!img) return send(req, res, 404, { error: 'not found' }, CORS);
  const buf = fs.readFileSync(img.file);
  send(req, res, 200, buf, { ...CORS, 'content-type': img.type, 'cache-control': 'public, max-age=31536000, immutable' });
}

function serveStatic(req, res, pathname, prefix) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(config.publicDir, rel);
  if (!file.startsWith(config.publicDir + path.sep)) return send(req, res, 403, 'forbidden', { 'content-type': 'text/plain' });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(req, res, 404, 'not found', { 'content-type': 'text/plain' });
    const ext = path.extname(file);
    let body = fs.readFileSync(file);
    // All client URLs are relative; <base> anchors them to wherever the app is mounted.
    if (ext === '.html') body = Buffer.from(body.toString().replace('<head>', `<head>\n  <base href="${prefix}/">`));
    // The service worker handles offline caching; always revalidate here so
    // deploys show up immediately.
    send(req, res, 200, body, {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let prefix = '';
  const base = config.basePath;
  if (base && (url.pathname === base || url.pathname.startsWith(base + '/'))) {
    if (url.pathname === base) { res.writeHead(301, { location: base + '/' + url.search }); return res.end(); }
    prefix = base;
    url.pathname = url.pathname.slice(base.length);
  }
  try {
    if (req.method === 'OPTIONS') return send(req, res, 204, '', CORS);
    if (url.pathname === '/api/fetch' && req.method === 'POST') return await apiFetch(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { error: 'method not allowed' });
    if (url.pathname === '/api/sites') return apiSites(req, res);
    if (url.pathname === '/api/articles') return apiArticles(req, res, url);
    if (url.pathname === '/api/health') return send(req, res, 200, { ok: true }, CORS);
    const mm = url.pathname.match(/^\/media\/([a-f0-9]{24}\.(?:mp4|m4a|mp3))$/);
    if (mm) return serveMedia(req, res, mm[1], url.searchParams.get('q'));
    const m = url.pathname.match(/^\/img\/([a-f0-9]+)$/);
    if (m) return await serveImage(req, res, m[1], url.searchParams.get('q'));
    return serveStatic(req, res, url.pathname, prefix);
  } catch (e) {
    log('request error', req.url, e);
    if (!res.headersSent) send(req, res, 500, { error: 'internal error' });
  }
});

server.listen(config.port, config.host, () => {
  log(`OfflinePress on http://${config.host}:${config.port}`);
  convertOriginals().catch((e) => log('image conversion error', e)); // older caches only
  if (config.fetchIntervalMin > 0) {
    fetchAll().catch((e) => log('fetch error', e));
    setInterval(() => fetchAll().catch((e) => log('fetch error', e)), config.fetchIntervalMin * 60e3);
  }
});
