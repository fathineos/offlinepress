import { restoreWorked } from './restore.js'; // first: it may swap the database, before anything opens it
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { config, mayGoOnline, online } from './config.js';
import { db, q, contentOf, fillSlugs, searchArticles, searchEpisodes } from './db.js';
import { crawlBreaker, fetchAll, fetchFull, fetchMedia, startCrawl, fetchNews, fixStoredPictures, lastMediaRun, loadSites, runsNow } from './fetcher.js';
import { browserPermitted, setBrowserPermit } from './browser.js';
import { convertOriginals, getImage, imageSize, prepareOwnSourceImages, prepareStoredImages, pruneOrphanImages } from './images.js';
import { MEDIA_VARIANTS, variantName, mediaDir } from './youtube.js';
import { dayStart, fold, log, ymd } from './util.js';
import { turn, touch, streaming, queueState } from './turns.js';
import { prepare, requestQueue } from './episodes.js';
import { episodePreview as podcastPreview, listPodcastSite, storeProgress } from './podcast.js';
import { listYouTubeSite, videoPreview, videoProgress } from './youtube.js';
import { mediaBreaker, mediaHeld } from './throttle.js';
import { count, trafficStats } from './traffic.js';
import { mediaDue, parseHours } from './night.js';
import { mailIdeas, startNotices } from './notices.js';
import { TOPICS, withNames } from './topics.js';
import { addIdea, dropIdea, listIdeas, setIdeaDone, takesIdeas } from './ideas.js';
const episodePreview = (site, e) => site.type === 'youtube' ? videoPreview(site, e) : podcastPreview(site, e);
import { startLogin, verifyLogin, me, logout, userOf, isAdmin } from './auth.js';
import { dropLogo, logoOf, readLogo, saveLogo } from './logos.js';
import { addSource, removeSource, mySourceIds, requestsOf, cancelRequest, listRequests, listFailures, answerRequest, SOURCE_MAX, importingIds, makeDefault, editSource, addDefault, addForAdmin, importDefaults, setTopics, sourceMoves, haveFeed, findIcons } from './sources.js';
import { askBackup, backupSaid, backupState, backupWarning, nextBackupJob } from './backups.js';
import { CHAT_ID, chatAnswer, endChat, helperThere, nextForHelper, noteTry, readChat, say } from './chat.js';
import { askAppleForWaiting } from './suggest.js';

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
  const accept = req.headers['accept-encoding'] || '';
  const finish = (out) => {
    h['content-length'] = out.length;
    res.writeHead(status, h);
    res.end(req.method === 'HEAD' ? undefined : out);
  };
  if (!(compressible && buf.length > 1024 && /\b(br|gzip)\b/.test(accept))) return finish(buf);
  // Brotli is ~20% smaller than gzip on article HTML; quality 5 keeps it fast.
  const br = /\bbr\b/.test(accept);
  h['content-encoding'] = br ? 'br' : 'gzip';
  h.vary = 'accept-encoding';
  const opts = br ? { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } } : {};
  // Big bodies (sync batches, ~2 MB) compress on a worker thread, so the server
  // keeps answering others meanwhile; small ones are quicker done at once.
  if (buf.length < 64 * 1024) return finish(br ? zlib.brotliCompressSync(buf, opts) : zlib.gzipSync(buf));
  (br ? zlib.brotliCompress : zlib.gzip)(buf, opts, (err, out) => {
    if (err) { log('compress failed:', err.message); delete h['content-encoding']; return finish(buf); }
    finish(out);
  });
}

/** 'news', 'podcast' or 'video': which section of the app a site belongs to. */
const siteKind = (s) => s.type === 'podcast' || (s.type === 'youtube' && s.media === 'audio') ? 'podcast'
  : s.type === 'youtube' ? 'video' : 'news';

/** The sources this request may see: the defaults, and those its person added. */
function visibleSites(req) {
  const mine = mySourceIds(userOf(req));
  return loadSites().filter((s) => !s.custom || mine.has(s.id));
}

function apiSites(req, res) {
  const counts = Object.fromEntries(q.countBySite.all().map((r) => [r.site_id, r]));
  const status = Object.fromEntries(q.allStatus.all().map((r) => [r.site_id, r]));
  const listed = Object.fromEntries(q.listedBySite.all().map((r) => [r.site_id, r.n]));
  const importing = importingIds();
  const sites = visibleSites(req).map((s) => ({
    id: s.id, name: s.name, custom: s.custom || undefined, limited: s.limited ? true : undefined, importing: importing.has(s.id) || undefined, short: s.short || null, logo: logoOf(s.id) || undefined,
    description: s.description || null,
    topics: withNames(s.topics),
    // Where it's from (ISO 3166 code, for its flag): set in its entry, or by its language.
    country: s.country || ({ el: 'GR', en: 'GB' })[s.lang] || null,
    url: s.url, lang: s.lang, keepDays: s.keepDays || null, kind: siteKind(s),
    articles: counts[s.id]?.n || 0,
    listed: listed[s.id] || 0, // podcasts: episodes its feed lists, stored or not
    latest: counts[s.id]?.latest || null,
    lastError: status[s.id]?.last_error || null,
  }));
  // moved: sources that became another (one people added, now a default), old id -> new.
  send(req, res, 200, { sites, moved: sourceMoves(), serverTime: Date.now() }, { ...CORS, vary: 'cookie' });
}

const PAGE = 200;
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

// Image paths are relative to the app; older rows stored them as /img/...
const rel = (s) => s && s.replaceAll('src="/img/', 'src="img/');
/** An articles row as the app stores it. */
const toArticle = (r) => ({
  id: r.id, slug: r.slug || null, siteId: r.site_id, url: r.url, title: r.title, byline: r.byline, excerpt: r.excerpt,
  content: rel(contentOf(r)), image: r.image && r.image.replace(/^\/img\//, 'img/'), lang: r.lang, wordCount: r.word_count,
  publishedAt: r.published_at, fetchedAt: r.fetched_at,
  media: r.media_url ? { url: r.media_url, type: r.media_type, bytes: r.media_bytes, sizes: variantSizes(r.media_url), duration: r.duration } : null,
});

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** An article's share address: a/<id>/<title words> (its slug without source and date). */
const urlSlug = (r) => (r.slug && r.slug.startsWith(r.site_id + '-') ? r.slug.slice(r.site_id.length + 12) : '');
const articlePath = (r) => `a/${r.id}${urlSlug(r) ? '/' + urlSlug(r) : ''}`;

/**
 * GET /a/<id>/<slug>: one article as a page of its own, for links people share.
 * a/<id> and a/<id>/<old words> move to the address with its words; links from
 * before (s/<slug>, s/<id>) move there too. Just the article: no list, no stars or
 * read state, nothing stored on the visitor's device.
 */
function sharedPage(req, res, { id, words, old }, prefix) {
  const r = old ? (q.articleBySlug.get(old) || q.articleById.get(old)) : q.articleById.get(id);
  if (r && (old || (words ?? '') !== urlSlug(r))) { res.writeHead(301, { location: `${prefix}/${articlePath(r)}` }); return res.end(); }
  const key = id || old;
  const page = (title, body, lang = 'en', status = 200) => send(req, res, status, `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
  <base href="${prefix}/">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; media-src 'self' https:; style-src 'self'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex">
  <title>${esc(title)}</title>
  <link rel="icon" href="icons/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="styles.css">
</head>
<body class="shared">
<main>${body}</main>
</body>
</html>`, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  // A podcast episode the server lists but hasn't downloaded: its notes, playing from the podcast's host.
  const ep = !r && /^[a-f0-9]{24}$/.test(key) && q.getEpisode.get(key);
  const epSite = ep && loadSites().find((s) => s.id === ep.site_id);
  if (epSite) return sharedEpisode(page, episodePreview(epSite, ep), epSite);
  if (!r) return page('Article not available', '<div class="empty"><h2>This article is no longer available</h2><p>Shared articles are kept only as long as the server keeps them.</p></div>', 'en', 404);
  const a = toArticle(r);
  const site = loadSites().find((s) => s.id === a.siteId);
  const date = new Date(a.publishedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Athens' });
  const isVideo = a.media?.type?.startsWith('video');
  const player = a.media ? (isVideo
    ? `<video class="player" controls preload="metadata" playsinline src="${esc(a.media.url)}"${a.image ? ` poster="${esc(a.image)}"` : ''}></video>`
    : `<audio class="player" controls preload="metadata" src="${esc(a.media.url)}"></audio>`) : '';
  const lead = a.image && !a.media && !a.content.includes(a.image) ? `<img class="lead" src="${esc(a.image)}" alt="">` : '';
  page(a.title, `<article class="reader">
  <div class="kicker">${esc(site?.name || '')}</div>
  <h1 lang="${esc(a.lang || '')}">${esc(a.title)}</h1>
  <div class="byline">${[a.byline, date].filter(Boolean).map(esc).join(' · ')}</div>
  ${lead}${player}
  <div class="content" lang="${esc(a.lang || '')}">${a.content}</div>
  <div class="reader-foot"><a href="${esc(a.url)}" rel="noopener noreferrer">Open original ↗</a><a href="./">Shared from Offline<span class="brand-accent">Press</span></a></div>
</article>`, a.lang || 'en');
}

/**
 * GET ?q=: sources whose name or description has the words, and articles
 * whose title has them (newest first). The app marks the sources it hasn't added.
 */
const latestOf = db.prepare(`SELECT id, slug, site_id, title, excerpt, image, published_at, media_type, duration FROM articles
  WHERE site_id IN (SELECT value FROM json_each(?)) ORDER BY published_at DESC LIMIT 50`);
const asFound = (r) => ({
  id: r.id, slug: r.slug, siteId: r.site_id, title: r.title, excerpt: r.excerpt,
  image: r.image && r.image.replace(/^\/img\//, 'img/'), publishedAt: r.published_at,
  media: r.media_type ? { type: r.media_type, duration: r.duration } : null,
});
function apiSearch(req, res, url) {
  const topic = url.searchParams.get('topic');
  if (topic) { // the sources about it, and their latest
    const sites = visibleSites(req).filter((s) => s.topics?.includes(topic)).map((s) => s.id);
    return send(req, res, 200, { sites, articles: latestOf.all(JSON.stringify(sites)).map(asFound), episodes: [] }, { ...CORS, 'cache-control': 'no-store' });
  }
  const text = (url.searchParams.get('q') || '').slice(0, 200);
  const words = fold(text).match(/[\p{L}\p{N}]+/gu) || [];
  const visible = visibleSites(req), seeIds = new Set(visible.map((s) => s.id));
  const sites = words.length ? visible.filter((s) => {
    const hay = fold([s.id, s.name, s.short, s.url].join(' ')); // not its description
    return words.every((w) => hay.includes(w));
  }).map((s) => s.id) : [];
  const articles = searchArticles(text).filter((r) => seeIds.has(r.site_id)).map(asFound);
  // Podcast episodes the show lists but the server hasn't downloaded: a device asks for them.
  const episodes = searchEpisodes(text).filter((e) => seeIds.has(e.site_id)).map((e) => ({
    id: e.id, siteId: e.site_id, title: e.title, publishedAt: e.published_at, bytes: e.bytes,
    media: { type: 'audio/mpeg', duration: e.duration }, episode: true,
  }));
  send(req, res, 200, { sites, articles, episodes }, { ...CORS, 'cache-control': 'no-store' });
}

/** The share page of a listed episode the server hasn't downloaded. */
function sharedEpisode(page, a, site) {
  const date = a.publishedAt ? new Date(a.publishedAt).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'Europe/Athens' }) : '';
  const len = a.media.duration ? `${Math.floor(a.media.duration / 60)} min` : '';
  page(a.title, `<article class="reader">
  <div class="kicker">${esc(site.name)}</div>
  <h1 lang="${esc(a.lang || '')}">${esc(a.title)}</h1>
  <div class="byline">${[date, len].filter(Boolean).map(esc).join(' · ')}</div>
  ${a.image ? `<img class="lead" src="${esc(a.image)}" alt="">` : ''}
  ${a.media.streamUrl ? `<audio class="player" controls preload="metadata" src="${esc(a.media.streamUrl)}"></audio>` : ''}
  <div class="content" lang="${esc(a.lang || '')}">${a.content}</div>
  <div class="reader-foot"><a href="${esc(a.url)}" rel="noopener noreferrer">Open original ↗</a><a href="./">Shared from Offline<span class="brand-accent">Press</span></a></div>
</article>`, a.lang || 'en');
}

/** GET ?id=: a podcast episode or video: the stored article, or a preview of a listed episode not downloaded yet. */
function apiEpisode(req, res, url) {
  const id = url.searchParams.get('id') || '';
  const r = q.articleById.get(id);
  if (r) return send(req, res, 200, { article: toArticle(r) }, { ...CORS, 'cache-control': 'no-store' });
  const e = q.getEpisode.get(id);
  const site = e && loadSites().find((s) => s.id === e.site_id);
  if (!site) return send(req, res, 404, { error: 'not found' }, CORS);
  send(req, res, 200, { article: episodePreview(site, e) }, { ...CORS, 'cache-control': 'no-store' });
}

/** GET ?id=: one whole article, for opening a search result this device doesn't have. */
function apiArticle(req, res, url) {
  const r = q.articleById.get(url.searchParams.get('id') || '');
  if (!r) return send(req, res, 404, { error: 'not found' }, CORS);
  send(req, res, 200, { article: toArticle(r) }, { ...CORS, 'cache-control': 'no-store' });
}

/** GET ?site=: every episode a podcast's feed lists (or every video a channel or playlist has), and whether the server has it. */
// A show nobody has listed yet (added since the last media run): its titles, read in the
// background (the app asks again until they're in), once in a while.
const listing = new Map(), listTried = new Map(); // site id -> the listing running / when last tried
function listShow(site) {
  if (listing.has(site.id)) return listing.get(site.id);
  if (Date.now() - (listTried.get(site.id) || 0) < 15 * 60e3) return Promise.resolve();
  listTried.set(site.id, Date.now());
  const go = () => (site.type === 'youtube' ? listYouTubeSite(site) : listPodcastSite(site));
  const p = (site.custom || site.shared ? online.run(true, go) : go())
    .catch((e) => log(`  [${site.id}] could not list it: ${e.message}`))
    .finally(() => listing.delete(site.id));
  listing.set(site.id, p);
  return p;
}

function apiEpisodes(req, res, url) {
  const site = loadSites().find((s) => s.id === url.searchParams.get('site'));
  if (!site || (site.type !== 'podcast' && site.type !== 'youtube')) return send(req, res, 400, { error: 'not a show' }, CORS);
  const rows = q.listEpisodes.all(site.id);
  if (!rows.length && online.run(!!(site.custom || site.shared), mayGoOnline)) listShow(site);
  const episodes = rows.map((e) => ({
    id: e.id, title: e.title, publishedAt: e.published_at, duration: e.duration, bytes: e.bytes, stored: !!e.stored,
  }));
  send(req, res, 200, { episodes, listing: !rows.length && listing.has(site.id) }, { ...CORS, 'cache-control': 'no-store' });
}

/** POST {ids}: episodes a device wants. Ready ones come back whole; the rest are downloaded here first. */
async function apiPrepare(req, res) {
  seen(req);
  const ids = (await readJson(req))?.ids;
  if (!Array.isArray(ids)) return send(req, res, 400, { error: 'ids missing' });
  const states = {};
  for (const id of ids.slice(0, 500)) {
    if (typeof id !== 'string') continue;
    const st = prepare(id);
    if (st.state === 'ready') st.article = toArticle(q.articleById.get(id));
    states[id] = st;
  }
  send(req, res, 200, { states }, { 'cache-control': 'no-store' });
}

const IMG_RE = /src="\/?img\/([a-f0-9]{24})"/g;
const QUALITY_NAMES = ['low', 'medium', 'high'];

/**
 * POST /api/sync/plan {sites: {id: since}, quality, inlineImageDays, keep: {showId: n}}:
 * what a sync with these cursors would bring, to estimate how long it takes.
 * News: articles, their images and the real file sizes at that quality (the
 * same images the app would fetch); shows: the newest n episodes and their
 * sizes, for the app to drop the ones it has.
 */
async function apiSyncPlan(req, res) {
  seen(req);
  const b = await readJson(req);
  if (!b?.sites || typeof b.sites !== 'object') return send(req, res, 400, { error: 'expected {sites}' }, CORS);
  const quality = QUALITY_NAMES.includes(b.quality) ? b.quality : 'high';
  const days = Number(b.inlineImageDays) || 0;
  const sites = new Map(loadSites().map((s) => [s.id, s]));
  let articles = 0, articleBytes = 0;
  const images = new Set();
  const episodes = [];
  for (const [id, since] of Object.entries(b.sites)) {
    const site = sites.get(id);
    if (!site) continue;
    if (site.type === 'podcast' || site.type === 'youtube') {
      const n = Math.min(50, Math.max(1, Number(b.keep?.[id]) || 2));
      for (const e of q.newestEpisodes.all(id, n)) {
        const sizes = variantSizes(e.media_url);
        episodes.push({ id: e.id, url: e.media_url, bytes: (quality !== 'high' && sizes[quality]) || e.media_bytes || 0 });
      }
      continue;
    }
    const recent = Date.now() - days * 86400e3;
    for (const r of q.planArticles.all(id, Number(since) || 0)) {
      articles++;
      articleBytes += r.len;
      const lead = r.image && /img\/([a-f0-9]{24})/.exec(r.image)?.[1];
      if (lead) images.add(lead);
      if (!days || r.published_at >= recent) for (const m of r.content.matchAll(IMG_RE)) images.add(m[1]);
    }
  }
  const imageBytes = picturesBytes(images, quality);
  // Article JSON travels brotli-compressed: about a quarter of its size.
  send(req, res, 200, { articles, articleBytes: Math.round(articleBytes / 4), images: images.size, imageBytes: Math.round(imageBytes), episodes },
    { ...CORS, 'cache-control': 'no-store' });
}

/**
 * POST /api/storage {sites: [id], quality, images, inlineImageDays, keepDays, keepEpisodes, keepVideos}:
 * about how many bytes a device's first sync of each source brings with these settings
 * ({ sizes: { id: bytes }, articles: { id: how many } }, sizes without those not known yet;
 * articles for news only). News: the articles of the days
 * kept, with the pictures that sync would fetch (none with images: false); shows: the newest episodes' files.
 */
const STORAGE_MS = 15 * 60e3;
const storageKnown = new Map(); // 'site quality keep days' -> { at, bytes }
async function apiStorage(req, res) {
  seen(req);
  const b = await readJson(req);
  if (!Array.isArray(b?.sites)) return send(req, res, 400, { error: 'expected {sites}' }, CORS);
  const quality = QUALITY_NAMES.includes(b.quality) ? b.quality : 'high';
  const whole = (v, or, max) => Math.min(max, Math.max(1, Math.round(Number(v)) || or));
  const days = b.images === false ? -1 : Math.min(60, Math.max(0, Math.round(Number(b.inlineImageDays)) || 0)); // 0: all; -1: no pictures
  const sites = new Map(loadSites().map((s) => [s.id, s])), sizes = {}, articles = {};
  for (const id of new Set(b.sites.slice(0, 500))) {
    const site = sites.get(id);
    if (!site) continue;
    const show = site.type === 'podcast' || site.type === 'youtube';
    const keep = show ? whole(site.media === 'video' ? b.keepVideos : b.keepEpisodes, 2, 50) : whole(b.keepDays, 7, 60);
    const key = `${id} ${quality} ${keep}${show ? '' : ' ' + days}`;
    let known = storageKnown.get(key);
    if (!known || Date.now() - known.at > STORAGE_MS) {
      known = { at: Date.now(), ...(show ? { bytes: showStorage(id, quality, keep) } : newsStorage(site, quality, keep, days)) };
      storageKnown.delete(key); storageKnown.set(key, known);
      if (storageKnown.size > 5000) storageKnown.delete(storageKnown.keys().next().value);
      await new Promise((r) => setImmediate(r)); // others' requests go in between
    }
    if (known.bytes) sizes[id] = known.bytes;
    if (!show) articles[id] = known.articles;
  }
  send(req, res, 200, { sizes, articles }, { ...CORS, 'cache-control': 'no-store' });
}
function showStorage(id, quality, n) {
  return q.newestEpisodes.all(id, n).reduce((sum, e) => sum + ((quality !== 'high' && variantSizes(e.media_url)[quality]) || e.media_bytes || 0), 0);
}
function newsStorage(site, quality, keepDays, days) {
  const recent = Date.now() - days * 86400e3;
  const images = new Set();
  let text = 0, articles = 0;
  for (const r of q.planArticles.all(site.id, Date.now() - keepDays * 86400e3)) {
    articles++;
    text += r.len * (site.lang === 'el' ? 2 : 1); // Greek letters take two bytes
    if (days < 0) continue;
    const lead = r.image && /img\/([a-f0-9]{24})/.exec(r.image)?.[1];
    if (lead) images.add(lead);
    if (!days || r.published_at >= recent) for (const m of r.content.matchAll(IMG_RE)) images.add(m[1]);
  }
  return { articles, bytes: Math.round(text + picturesBytes(images, quality)) };
}
/** The files' sizes in all; those not ready yet count as the rest. */
function picturesBytes(images, quality) {
  let bytes = 0, known = 0;
  for (const h of images) { const s = imageSize(h, quality); if (s != null) { bytes += s; known++; } }
  return bytes + (images.size - known) * (known ? bytes / known : 40e3);
}

const BATCH = 600; // articles in one batch response, over all sites

/**
 * A site's next articles after `since`, about n: { articles, more, cursor }. Those stored in the
 * same millisecond come together: the next page asks for what was stored after the cursor.
 */
function articlesPage(site, since, n) {
  let rows = q.articlesSince.all(site, since, n + 1);
  const more = rows.length > n;
  if (more) {
    const next = rows[n].fetched_at, before = rows.filter((r) => r.fetched_at < next);
    rows = before.length ? before : q.articlesSince.all(site, since, -1).filter((r) => r.fetched_at === next); // the whole page is one moment
  }
  const articles = rows.map(toArticle);
  return { articles, more, cursor: articles.at(-1)?.fetchedAt ?? since };
}

/**
 * POST /api/articles/batch {sites: {siteId: since, ...}}: new articles of many
 * sites in one request (one round trip instead of one per site). Each site
 * answers like GET /api/articles; a site cut short by the batch size says
 * more: true, and the app asks again from its cursor.
 */
async function apiArticlesBatch(req, res) {
  seen(req);
  const want = (await readJson(req))?.sites;
  if (!want || typeof want !== 'object') return send(req, res, 400, { error: 'expected {sites: {id: since}}' }, CORS);
  const types = new Map(loadSites().map((s) => [s.id, s.type]));
  const known = new Set(types.keys());
  const out = {};
  let budget = BATCH;
  // Shows first: a few episodes each, so the batch size never cuts them off.
  const isShow = ([id]) => types.get(id) === 'podcast' || types.get(id) === 'youtube';
  const order = Object.entries(want).sort((x, y) => isShow(y) - isShow(x));
  for (const [site, since] of order) {
    if (!known.has(site)) { out[site] = { error: 'unknown site' }; continue; }
    const from = Number(since) || 0;
    if (budget <= 0) { out[site] = { articles: [], more: true, cursor: from }; continue; }
    out[site] = articlesPage(site, from, Math.min(PAGE, budget));
    budget -= out[site].articles.length;
  }
  // Those the account has read or starred on another device arrive so.
  const user = userOf(req), read = [], starred = [];
  if (user) for (const page of Object.values(out)) for (const a of page.articles || []) {
    if (q.readOf.get(user, a.id)?.read) read.push(a.id);
    if (q.starOf.get(user, a.id)?.starred) starred.push(a.id);
  }
  send(req, res, 200, { sites: out, ...(read.length ? { read } : {}), ...(starred.length ? { starred } : {}) }, { ...CORS, 'cache-control': 'no-store' });
}

function apiArticles(req, res, url) {
  const site = url.searchParams.get('site');
  const since = Number(url.searchParams.get('since') || 0);
  if (!site || !loadSites().some((s) => s.id === site)) return send(req, res, 400, { error: 'unknown site' }, CORS);
  send(req, res, 200, articlesPage(site, since, PAGE), { ...CORS, 'cache-control': 'no-store' });
}

/* ---------- usage stats ---------- */

// The app sends its random device id with the requests a sync makes.
const DEVICE = /^[A-Za-z0-9-]{8,64}$/;
const lastRequest = new Map(); // device -> time of its last sync request (for "syncing now")
const SYNCING_MS = 90e3;

/** Note a request from a syncing device. Returns its id, or null. */
function countPeople(now) {
  q.countPeopleDay.run(ymd(now), dayStart(now));
  q.prunePeopleDays.run(ymd(dayStart(now, 90)));
}
function seen(req) {
  const d = req.headers['x-op-device'];
  if (typeof d !== 'string' || !DEVICE.test(d)) return null;
  const now = Date.now(), prev = lastRequest.get(d) || 0;
  lastRequest.set(d, now);
  if (now - prev > 60e3) { // at most once a minute per device, with its account
    q.touchDevice.run(d, now, userOf(req));
    countPeople(now);
  }
  touch(d, now);
  return d;
}

/** A small JSON request body, or null. */
async function readJson(req, max = 65536) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) return null;
  }
  try { return JSON.parse(body); } catch { return null; }
}

/** A request's body as it is, or null when it's over max bytes. */
async function readBody(req, max) {
  const parts = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n <= max) parts.push(chunk); // over: read to the end, so the answer gets through
    else if (n > max * 8) return null;
  }
  return n <= max ? Buffer.concat(parts) : null;
}

/** POST {op: 'join'|'beat'|'done'|'leave'}: one device syncs at a time, the rest wait in line. */
async function apiSync(req, res) {
  const d = seen(req);
  if (!d) return send(req, res, 400, { error: 'device id missing' });
  const body = await readJson(req);
  const op = body?.op;
  if (!['join', 'beat', 'done', 'leave'].includes(op)) return send(req, res, 400, { error: 'bad op' });
  send(req, res, 200, turn(d, op, Date.now(), { eta: Number(body.eta), left: Number(body.left) }), { 'cache-control': 'no-store' });
}

/** POST {ids: [...]}: items this device has just saved. */
/**
 * "Should more people read this?" votes: { votes: [{ id, vote }] }, vote 1 (yes),
 * -1 (no) or 0 (taken back), ago: how long ago it was made (ms). Sent whenever the phone
 * is online; not a sync, so the device isn't marked as syncing. Signed in, they are the
 * account's, and it answers with all of them: { user, votes: { id: 1 | -1 | 0 } }.
 */
// An article is recommended for a week after its latest 👍, and never more than two
// weeks after its first.
const RECOMMENDED_DAYS = 7, RECOMMENDED_MAX_DAYS = 14;

async function apiVotes(req, res) {
  const d = req.headers['x-op-device'];
  if (typeof d !== 'string' || !DEVICE.test(d)) return send(req, res, 400, { error: 'device id missing' });
  const votes = (await readJson(req))?.votes;
  if (!Array.isArray(votes)) return send(req, res, 400, { error: 'votes missing' });
  const now = Date.now(), user = userOf(req), voter = user ? 'user:' + user : d;
  db.exec('BEGIN');
  try {
    if (user) { q.claimVotes.run(d, voter); q.dropVoter.run(d); }
    for (const v of votes.slice(0, 500)) {
      if (typeof v?.id !== 'string' || ![1, -1, 0].includes(v.vote)) continue;
      const at = now - (v.ago > 0 ? Math.min(v.ago, 30 * 86400e3) : 0);
      if (v.vote || user) q.setVote.run(voter, v.id, v.vote, at); else q.clearVote.run(d, v.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (user) return send(req, res, 200, { user, votes: Object.fromEntries(q.votesOf.all(voter).map((r) => [r.id, r.vote])) }, { 'cache-control': 'no-store' });
  send(req, res, 204, '');
}

/** A feature someone would like: for the admin. */
async function apiIdeas(req, res) {
  const d = req.headers['x-op-device'];
  if (typeof d !== 'string' || !DEVICE.test(d)) return send(req, res, 400, { error: 'device id missing' });
  const [status, body] = addIdea(req, d, await readJson(req, 8192));
  if (status === 201) mailIdeas();
  send(req, res, status, body, { 'cache-control': 'no-store' });
}

async function apiDownloads(req, res) {
  const d = seen(req);
  if (!d) return send(req, res, 400, { error: 'device id missing' });
  const ids = (await readJson(req))?.ids;
  if (!Array.isArray(ids)) return send(req, res, 400, { error: 'ids missing' });
  const today = ymd(Date.now());
  db.exec('BEGIN');
  try { for (const id of ids.slice(0, 2000)) if (typeof id === 'string') q.addDownload.run(d, today, id); q.countDownloadDay.run(today); q.pruneDownloadDays.run(ymd(dayStart(Date.now(), 90))); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  send(req, res, 204, '');
}

/** The admin's (signed in), or a deploy script's with ADMIN_TOKEN (waiting for syncingNow = 0). */
const hasToken = (req) => Boolean(process.env.ADMIN_TOKEN && req.headers.authorization === `Bearer ${process.env.ADMIN_TOKEN}`);
const mayReadStats = (req) => isAdmin(userOf(req)) || hasToken(req);

/** Today, the last 7 days and the last 30, today included: when each began (whole days, Greek time). */
const periods = (now) => [dayStart(now), dayStart(now, 6), dayStart(now, 29)];

/**
 * POST /api/reads {user, since, reads: [{id, read: true | false, ago}]}: what was read, or marked unread, on
 * this device (ago: ms). Signed in, they are the account's, with what the device read before: answers with what
 * changed on any of its devices since `since` (an answer's `at`; 0: everything read): { user, at, reads: { id: 1 | 0 } }.
 * Not signed in, the device's (x-op-device), only to be counted: 204. `user`: who the app thinks is signed in, or null.
 */
async function apiReads(req, res) {
  const user = userOf(req), d = req.headers['x-op-device'], device = typeof d === 'string' && DEVICE.test(d) ? 'device:' + d : null;
  const b = await readJson(req);
  // A sign-in that ended, or one the app hasn't heard of: nothing goes under the wrong name.
  if ((!user && !device) || (b?.user !== undefined && (b.user || null) !== (user || null))) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
  if (!Array.isArray(b?.reads)) return send(req, res, 400, { error: 'reads missing' });
  const now = Date.now(), out = {};
  db.exec('BEGIN');
  try {
    if (user && device) {
      for (const r of q.claimLost.all(device, user)) out[r.id] = r.read;
      q.claimReads.run(device, user, now); q.dropReader.run(device);
    }
    for (const r of b.reads.slice(0, 500)) {
      if (typeof r?.id !== 'string' || typeof r.read !== 'boolean') continue;
      const done = q.setRead.run(user || device, r.id, r.read ? 1 : 0, now - (r.ago > 0 ? Math.min(r.ago, 30 * 86400e3) : 0), now).changes;
      const is = done || !user ? null : q.readOf.get(user, r.id); // another device's was later: this one hears
      if (is) out[r.id] = is.read;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (!user) return send(req, res, 204, '');
  for (const r of q.readsSince.all(user, Math.max(0, Number(b.since) || 0))) out[r.id] = r.read;
  send(req, res, 200, { user, at: now, reads: out }, { 'cache-control': 'no-store' });
}

/**
 * POST /api/stars {user, since, stars: [{id, starred: true | false, ago}]}: what was starred or unstarred on this
 * device, as /api/reads, but signed in only. Answers { user, at, stars: { id: 1 | 0 } }.
 */
async function apiStars(req, res) {
  const user = userOf(req), b = await readJson(req);
  if (!user || (b?.user !== undefined && b.user !== user)) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
  if (!Array.isArray(b?.stars)) return send(req, res, 400, { error: 'stars missing' });
  const now = Date.now(), out = {};
  db.exec('BEGIN');
  try {
    for (const r of b.stars.slice(0, 500)) {
      if (typeof r?.id !== 'string' || typeof r.starred !== 'boolean') continue;
      if (q.setStar.run(user, r.id, r.starred ? 1 : 0, now - (r.ago > 0 ? r.ago : 0), now).changes) continue;
      const is = q.starOf.get(user, r.id); // another device's was later: this one hears
      if (is) out[r.id] = is.starred;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const r of q.starsSince.all(user, Math.max(0, Number(b.since) || 0))) out[r.id] = r.starred;
  send(req, res, 200, { user, at: now, stars: out }, { 'cache-control': 'no-store' });
}

/** POST /api/my-sources {user, sites: [ids], kind}: the sources this device has on, kept for the account to restore. None: what it had stays. */
async function apiMySources(req, res) {
  const user = userOf(req), d = req.headers['x-op-device'], b = await readJson(req);
  if (!user || b?.user !== user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
  if (typeof d !== 'string' || !DEVICE.test(d)) return send(req, res, 400, { error: 'device id missing' });
  if (!Array.isArray(b.sites)) return send(req, res, 400, { error: 'sites missing' });
  const there = new Set(loadSites().map((s) => s.id)), sites = [...new Set(b.sites)].filter((id) => there.has(id)).sort();
  if (sites.length) q.setSources.run(user, d, b.kind === 'android' ? 'android' : 'web', JSON.stringify(sites), Date.now());
  send(req, res, 204, '');
}

/**
 * GET /api/restore: what the account can bring back here: { lists: [{ kind, at, sites, gone }] }, the sources its other
 * devices have on, only the last changed from a browser and the last from Android, the newest first (gone: how many aren't offered any more), and { stars: [ids] }, all it starred.
 */
function apiRestore(req, res) {
  const user = userOf(req);
  if (!user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
  const offered = new Set(visibleSites(req).map((s) => s.id)), moved = sourceMoves();
  const lists = q.sourcesOf.all(user, String(req.headers['x-op-device'] || '')).map((r) => {
    const all = [...new Set(JSON.parse(r.sites).map((id) => moved[id] || id))], sites = all.filter((id) => offered.has(id));
    return { kind: r.kind, at: r.at, sites, gone: all.length - sites.length };
  }).filter((l) => l.sites.length).filter((l, i, all) => all.findIndex((x) => x.kind === l.kind) === i);
  send(req, res, 200, { lists, stars: q.starsSince.all(user, 0).map((r) => r.id) }, { 'cache-control': 'no-store' });
}

/** POST /api/stars/articles {ids}: articles the account starred, whole, 25 at most; `later`: an episode the server only lists. { articles, gone: [ids] } */
async function apiStarred(req, res) {
  const user = userOf(req), ids = (await readJson(req))?.ids;
  if (!user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
  if (!Array.isArray(ids)) return send(req, res, 400, { error: 'ids missing' });
  const sites = new Map(loadSites().map((s) => [s.id, s])), articles = [], gone = [];
  for (const id of ids.slice(0, 25)) {
    if (typeof id !== 'string' || !q.starOf.get(user, id)?.starred) continue;
    const r = q.articleById.get(id), e = !r && q.getEpisode.get(id), site = e && sites.get(e.site_id);
    if (r) articles.push(toArticle(r));
    else if (site) {
      const { preview, ...a } = episodePreview(site, e);
      articles.push({ ...a, later: true, media: { ...a.media, url: `media/${id}.${a.media.type.startsWith('video') ? 'mp4' : 'mp3'}` } }); // where it will be, or near it: known once it's here
    } else gone.push(id);
  }
  send(req, res, 200, { articles, gone }, { 'cache-control': 'no-store' });
}

/** Devices syncing now, and people, downloads per source and reactions by period. */
function apiStats(req, res) {
  if (!mayReadStats(req)) return send(req, res, 403, { error: 'admin' }, { 'cache-control': 'no-store' });
  const now = Date.now();
  const [today, week, month] = periods(now), days = [today, week, month].map(ymd);
  for (const [d, t] of lastRequest) if (now - t > SYNCING_MS) lastRequest.delete(d);
  const qs = queueState(now);
  send(req, res, 200, {
    syncingNow: qs.syncing,
    waiting: qs.waiting,
    typicalSyncSeconds: qs.typicalSeconds,
    syncStartedAt: qs.since, syncEndsAt: qs.endsAt, syncEndsFromDevice: qs.estimated,
    devices: q.deviceStats.get(today, week, month),
    // People who synced: { today: { users, anon }, … } (users: accounts, once each), and every account.
    people: ((r) => Object.fromEntries(['today', 'week', 'month', 'total'].map((p) => [p, { users: r[`users_${p}`], anon: r[`anon_${p}`] }])))(q.peopleStats.get(today, week, month)),
    accounts: countUsers.get().n,
    // Per source: how many people downloaded from it (an account once); per kind, each once.
    sites: q.downloadStats.all(...days).map((r) => ({ id: r.site_id, total: r.total, today: r.today, week: r.week, month: r.month })),
    kinds: Object.fromEntries(['news', 'podcast', 'video'].map((k) => [k,
      q.groupStats.get(...days, JSON.stringify(loadSites().filter((s) => siteKind(s) === k).map((s) => s.id)))])),
    downloads: downloadsByDay(now),
    peopleDays: peopleByDay(now),
    // "Should more people read this?" reactions: { today: { up, down }, week, month, total }.
    votes: ((r) => Object.fromEntries(['today', 'week', 'month', 'total'].map((p) => [p, { up: r[`${p}_up`], down: r[`${p}_down`] }])))(q.voteStats.get(today, week, month)),
    // Read articles and episodes, and by how many people: { today: { read, people }, week, month }.
    reads: ((r) => Object.fromEntries(['today', 'week', 'month'].map((p) => [p, { read: r[p], people: r[`${p}_people`] }])))(q.readStats.get(today, week, month)),
    readDays: readsByDay(now),
    traffic: trafficStats(days),
    serverTime: now,
  }, { 'cache-control': 'no-store' });
}

/** The last 30 days, today included, from `first` (the first one counted) on. */
function daysFrom(first, now) {
  const days = [];
  if (first) for (let back = 29; back >= 0; back--) { const d = ymd(dayStart(now, back)); if (d >= first) days.push(d); }
  return days;
}
/** People who synced on each of those days: { days, users: [3, …], anon: [1, …] }. */
function peopleByDay(now) {
  const rows = q.peopleDays.all(ymd(dayStart(now, 29))), days = daysFrom(rows[0]?.day, now), by = new Map(rows.map((r) => [r.day, r]));
  return { days, users: days.map((d) => by.get(d)?.users || 0), anon: days.map((d) => by.get(d)?.anon || 0) };
}
/** People per source on each of the last 30 days (from the first one counted): { days: ['2026-12-30', …], sites: { id: [3, …] } }. */
function downloadsByDay(now) {
  const rows = q.downloadDays.all(ymd(dayStart(now, 29))), days = daysFrom(rows[0]?.day, now);
  const sites = {};
  for (const r of rows) (sites[r.site_id] ||= days.map(() => 0))[days.indexOf(r.day)] = r.people;
  return { days, sites };
}

/** Read articles and episodes per source on each of those days: { days, sites: { id: [12, …] } }; '' is what has no source any more. */
function readsByDay(now) {
  const rows = q.readHours.all(dayStart(now, 29)).map((r) => ({ id: r.site_id || '', day: ymd(r.hour * 3600e3), n: r.n }));
  const days = daysFrom(rows.reduce((first, r) => (!first || r.day < first ? r.day : first), null), now), at = new Map(days.map((d, i) => [d, i])), sites = {};
  for (const r of rows) if (at.has(r.day)) (sites[r.id] ||= days.map(() => 0))[at.get(r.day)] += r.n;
  return { days, sites };
}

const countUsers = db.prepare('SELECT count(*) n FROM users');
const accountsBySite = db.prepare('SELECT source_id, count(*) n FROM user_sources GROUP BY source_id');
/**
 * The admin's Sources tab: every source the server fetches, with its last run
 * (and failure, if the last one failed), what it holds, and who uses it: people
 * (an account once, a device not signed in) who downloaded from it (the server doesn't know which sources a phone has
 * on, only what it took), and for sources people added, the accounts that have it.
 */
/**
 * What the server is downloading or converting now, and why (a run, a source's
 * first import, or a device asking for an older episode); what waits; the runs going on.
 */
function adminActivity() {
  const sites = new Map(loadSites().map((s) => [s.id, s]));
  const importing = importingIds();
  const { working, waiting } = requestQueue();
  // yt-dlp says nothing as it goes: the bytes so far are the files it is writing.
  const files = fs.readdirSync(mediaDir);
  const partBytes = (id) => files.filter((f) => f.startsWith(id) && /\.(part|ytdl)$|\.f\d+\./.test(f))
    .reduce((t, f) => { try { return t + fs.statSync(path.join(mediaDir, f)).size; } catch { return t; } }, 0);
  const now = [...storeProgress, ...videoProgress].map(([id, p]) => ({
    id, siteId: p.siteId, site: sites.get(p.siteId)?.name || p.siteId, title: p.title || '',
    why: working === id ? 'request' : importing.has(p.siteId) ? 'import' : 'run',
    phase: p.phase, step: p.step ?? null, steps: p.steps ?? null,
    bytes: p.phase === 'downloading' ? (p.bytes || partBytes(id)) : null, total: p.total || null, startedAt: p.startedAt || null,
  }));
  return {
    now,
    waiting: waiting.map((id) => { const e = q.getEpisode.get(id); return { id, site: sites.get(e?.site_id)?.name || '', title: e?.title || id }; }),
    importing: [...importing].map((id) => ({ id, site: sites.get(id)?.name || id })),
    runs: runsNow(),
  };
}

function adminSources() {
  const now = Date.now();
  const status = new Map(q.allStatus.all().map((r) => [r.site_id, r]));
  const people = new Map(q.downloadStats.all(...periods(now).map(ymd)).map((r) => [r.site_id, r]));
  const stored = new Map(q.countBySite.all().map((r) => [r.site_id, r.n]));
  const listed = new Map(q.listedBySite.all().map((r) => [r.site_id, r.n]));
  const accounts = new Map(accountsBySite.all().map((r) => [r.source_id, r.n]));
  return {
    serverTime: now,
    fetching: !config.noExternal && config.fetchIntervalMin > 0,
    topics: TOPICS,
    sources: loadSites().map((s) => {
      const st = status.get(s.id), d = people.get(s.id);
      return {
        id: s.id, name: s.name, short: s.short || null, description: s.description || null, topics: withNames(s.topics).map((x) => x.id), logo: logoOf(s.id), kind: siteKind(s), custom: !!s.custom, shared: !!s.shared, limited: !!s.limited, feed: s.feed, url: s.url,
        browser: s.limited ? browserPermitted(s.url || s.feed) : undefined,
        // Sites resting after refusing us (the circuit breakers): downloads, the crawl.
        resting: [...mediaBreaker.restingFor(s.id), ...crawlBreaker.restingFor(s.id)],
        lastRun: st?.last_run || null, lastOk: st?.last_ok || null, lastError: st?.last_error || null, lastAdded: st?.added ?? null, addedTotal: st?.added_total || 0,
        stored: stored.get(s.id) || 0, listed: listed.get(s.id) || 0,
        devices: { week: d?.week || 0, month: d?.month || 0, total: d?.total || 0 },
        accounts: s.custom ? accounts.get(s.id) || 0 : null,
      };
    }),
  };
}

async function apiFetch(req, res) {
  if (config.noExternal) return send(req, res, 403, { error: 'fetching is off here (NO_EXTERNAL)' });
  if (process.env.ADMIN_TOKEN && req.headers.authorization !== `Bearer ${process.env.ADMIN_TOKEN}`) {
    return send(req, res, 401, { error: 'unauthorized' }, CORS);
  }
  // ?only=news or ?only=media; both by default.
  const only = new URL(req.url, 'http://x').searchParams.get('only');
  const run = only === 'news' ? fetchNews : only === 'media' ? fetchMedia : fetchAll;
  run().catch((e) => log('fetch error', e));
  send(req, res, 202, { started: true, only: only === 'news' || only === 'media' ? only : 'all' }, CORS);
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
  send(req, res, 200, img.buf, { ...CORS, 'content-type': img.type, 'cache-control': 'public, max-age=31536000, immutable' });
}

/**
 * App files, kept in memory once read and compressed (until the file changes),
 * with an ETag: a phone that has a file asks "changed?" and gets a few bytes back
 * (304) instead of the whole file again.
 */
const staticCache = new Map(); // file + prefix -> { stamp, etag, type, raw, br, gzip }

function serveStatic(req, res, pathname, prefix) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { return send(req, res, 400, 'bad request', { 'content-type': 'text/plain' }); } // "%E0%A4%A"
  // The beta app (under a path ending in "beta") has icons of its own, at the same paths.
  if (/beta$/.test(prefix) && /^icons\/[\w.-]+$/.test(rel)) rel = rel.replace(/^icons\//, 'icons/beta/');
  const file = path.resolve(config.publicDir, rel);
  if (!file.startsWith(config.publicDir + path.sep)) return send(req, res, 403, 'forbidden', { 'content-type': 'text/plain' });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(req, res, 404, 'not found', { 'content-type': 'text/plain' });
    const key = file + '\0' + prefix, stamp = st.mtimeMs + ':' + st.size;
    let entry = staticCache.get(key);
    if (!entry || entry.stamp !== stamp) {
      entry = loadStatic(file, rel, prefix, stamp);
      staticCache.set(key, entry);
    }
    // The service worker handles offline caching; always revalidate here so
    // deploys show up immediately.
    const headers = { 'content-type': entry.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', etag: entry.etag, vary: 'accept-encoding' };
    const tags = (req.headers['if-none-match'] || '').split(',').map((x) => x.trim().replace(/^W\//, ''));
    if (tags.includes(entry.etag)) { res.writeHead(304, headers); return res.end(); }
    const accept = req.headers['accept-encoding'] || '';
    const enc = entry.br && /\bbr\b/.test(accept) ? 'br' : entry.gzip && /\bgzip\b/.test(accept) ? 'gzip' : null;
    const body = enc ? entry[enc] : entry.raw;
    if (enc) headers['content-encoding'] = enc;
    headers['content-length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

/** Read an app file as served under prefix, and its compressed forms. */
function loadStatic(file, rel, prefix, stamp) {
  const ext = path.extname(file);
  let body = fs.readFileSync(file);
  // All client URLs are relative; <base> anchors them to wherever the app is mounted.
  if (ext === '.html') body = Buffer.from(body.toString().replace('<head>', `<head>\n  <base href="${prefix}/">`));
  // The beta app (served under a path ending in "beta") installs under a name of its own.
  if (rel === 'manifest.webmanifest' && /beta$/.test(prefix)) {
    const m = JSON.parse(body);
    body = Buffer.from(JSON.stringify({ ...m, name: `${m.name} beta`, short_name: `${m.short_name} β`, background_color: '#a8432f' })); // its splash: its icon's red
  }
  const type = TYPES[ext] || 'application/octet-stream';
  const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"';
  const small = !/json|text|javascript|svg|manifest/.test(type) || body.length <= 1024;
  return {
    stamp, etag, type, raw: body,
    br: small ? null : zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
    gzip: small ? null : zlib.gzipSync(body, { level: 9 }),
  };
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return send(req, res, 400, 'bad request', { 'content-type': 'text/plain' }); } // "//": no address
  let prefix = '';
  const base = config.basePath;
  if (base && (url.pathname === base || url.pathname.startsWith(base + '/'))) {
    if (url.pathname === base) { res.writeHead(301, { location: base + '/' + url.search }); return res.end(); }
    prefix = base;
    url.pathname = url.pathname.slice(base.length);
  }
  res.setHeader('x-robots-tag', 'noindex'); // search engines: list nothing from here
  try {
    if (!url.pathname.startsWith('/api/helper/')) count(req, res, url.pathname);
    if (req.method === 'OPTIONS') return send(req, res, 204, '', CORS);
    if (url.pathname === '/api/fetch' && req.method === 'POST') return await apiFetch(req, res);
    if (url.pathname === '/api/downloads' && req.method === 'POST') return await apiDownloads(req, res);
    if (url.pathname === '/api/votes' && req.method === 'POST') return await apiVotes(req, res);
    if (url.pathname === '/api/ideas' && req.method === 'POST') return await apiIdeas(req, res);
    if (url.pathname === '/api/my-sources' && req.method === 'POST') return await apiMySources(req, res);
    if (url.pathname === '/api/restore') return apiRestore(req, res);
    if (url.pathname === '/api/stars/articles' && req.method === 'POST') return await apiStarred(req, res);
    if (url.pathname === '/api/stars' && req.method === 'POST') return await apiStars(req, res);
    if (url.pathname === '/api/reads' && req.method === 'POST') return await apiReads(req, res);
    if (url.pathname === '/api/logout' && req.method === 'POST') return send(req, res, 200, { ok: true }, { 'set-cookie': logout(req, prefix), 'cache-control': 'no-store' });
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const [status, body, headers] = await startLogin(req, prefix, await readJson(req, 4096));
      return send(req, res, status, body, { 'cache-control': 'no-store', ...headers });
    }
    if (url.pathname === '/api/login/verify' && req.method === 'POST') {
      const [status, body, headers] = verifyLogin(req, prefix, await readJson(req, 4096));
      return send(req, res, status, body, { 'cache-control': 'no-store', ...headers });
    }
    if (url.pathname === '/api/sources' && req.method === 'POST') {
      const user = userOf(req);
      if (!user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
      const [status, body] = await addSource(user, await readJson(req, 4096));
      return send(req, res, status, body, { 'cache-control': 'no-store' });
    }
    const ds = url.pathname.match(/^\/api\/sources\/(c[a-f0-9]{8})$/);
    if (ds && req.method === 'DELETE') {
      const user = userOf(req);
      if (!user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
      const [status, body] = removeSource(user, ds[1]);
      return send(req, res, status, body, { 'cache-control': 'no-store' });
    }
    const dr = url.pathname.match(/^\/api\/sources\/requests\/(r[a-f0-9]{12})$/);
    if (dr && req.method === 'DELETE') {
      const user = userOf(req);
      if (!user) return send(req, res, 401, { error: 'signin' }, { 'cache-control': 'no-store' });
      const [status, body] = cancelRequest(user, dr[1]);
      return send(req, res, status, body, { 'cache-control': 'no-store' });
    }
    // What the server is working on: the admin, or a script with ADMIN_TOKEN (as for stats).
    if (url.pathname === '/api/admin/activity' && req.method === 'GET') {
      if (!mayReadStats(req)) return send(req, res, 403, { error: 'admin' }, { 'cache-control': 'no-store' });
      return send(req, res, 200, adminActivity(), { 'cache-control': 'no-store' });
    }
    // The helper that runs Claude for the admin (scripts/claude-helper.mjs), with ADMIN_TOKEN.
    if (url.pathname.startsWith('/api/helper/') && req.method === 'POST') {
      if (!hasToken(req)) return send(req, res, 403, { error: 'admin' }, { 'cache-control': 'no-store' });
      if (url.pathname === '/api/helper/backup/next') { // scripts/backup-helper.mjs
        const job = await nextBackupJob(res);
        return res.destroyed ? undefined : job ? send(req, res, 200, job, { 'cache-control': 'no-store' }) : res.writeHead(204, { 'cache-control': 'no-store' }).end();
      }
      const bk = url.pathname.match(/^\/api\/helper\/backup\/(\w+)$/);
      if (bk) { const [status, body] = backupSaid(bk[1], await readJson(req)); return send(req, res, status, body, { 'cache-control': 'no-store' }); }
      if (url.pathname === '/api/helper/next') {
        const job = await nextForHelper(res);
        return res.destroyed ? undefined : job ? send(req, res, 200, job, { 'cache-control': 'no-store' }) : res.writeHead(204, { 'cache-control': 'no-store' }).end();
      }
      const [status, body] = chatAnswer(url.pathname.slice('/api/helper/chat-'.length), await readJson(req, 16384));
      return send(req, res, status, body, { 'cache-control': 'no-store' });
    }
    // The admin area: ADMIN_EMAILS, signed in.
    if (url.pathname.startsWith('/api/admin/')) {
      if (!isAdmin(userOf(req))) return send(req, res, 403, { error: 'admin' }, { 'cache-control': 'no-store' });
      if (url.pathname === '/api/admin/requests' && req.method === 'GET') {
        return send(req, res, 200, { requests: listRequests(url.searchParams.has('all')), failures: listFailures(), helper: helperThere(), topics: TOPICS }, { 'cache-control': 'no-store' });
      }
      if (url.pathname === '/api/admin/ideas' && req.method === 'GET') return send(req, res, 200, { ideas: listIdeas() }, { 'cache-control': 'no-store' });
      const id = url.pathname.match(/^\/api\/admin\/ideas\/([A-Za-z0-9-]{16,64})$/);
      if (id && (req.method === 'POST' || req.method === 'DELETE')) {
        const [status, body] = req.method === 'DELETE' ? dropIdea(id[1]) : setIdeaDone(id[1], (await readJson(req, 1024))?.done === true);
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      if (url.pathname === '/api/admin/backup' && req.method === 'GET') return send(req, res, 200, backupState(), { 'cache-control': 'no-store' });
      if (url.pathname === '/api/admin/backup' && req.method === 'POST') { const [status, body] = askBackup(await readJson(req, 4096)); return send(req, res, status, body, { 'cache-control': 'no-store' }); }
      const sl = url.pathname.match(/^\/api\/admin\/sources\/([\w-]{1,40})\/log$/);
      if (sl && req.method === 'GET') {
        const lines = q.siteLog.all(sl[1], 200).map((r) => ({ at: r.at, ok: r.ok == null ? null : !!r.ok, why: r.why, event: r.event, title: r.title, detail: r.detail, bytes: r.bytes, seconds: r.seconds }));
        return send(req, res, 200, { lines }, { 'cache-control': 'no-store' });
      }
      if (url.pathname === '/api/admin/sources' && req.method === 'GET') {
        return send(req, res, 200, { ...adminSources(), activity: adminActivity(), helper: helperThere() }, { 'cache-control': 'no-store' });
      }
      if (url.pathname === '/api/admin/sources' && req.method === 'POST') {
        const asked = await readJson(req, 4096), since = Date.now();
        const [status, body] = await (asked?.mine === true ? addForAdmin : addDefault)(userOf(req), asked);
        if (body.source && asked?.topics?.length) setTopics(body.source, asked.topics);
        if (body.error) noteTry('main', String(asked?.url || '').slice(0, 2000), body.error, since);
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      if (url.pathname === '/api/admin/icon' && req.method === 'POST') {
        const [status, body] = await findIcons(await readJson(req, 4096));
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      // A source's icon: the picture is the body.
      const li = url.pathname.match(/^\/api\/admin\/sources\/([\w-]{1,40})\/logo$/);
      if (li && req.method === 'DELETE') { dropLogo(li[1]); return send(req, res, 200, { ok: true }, { 'cache-control': 'no-store' }); }
      const es = url.pathname.match(/^\/api\/admin\/sources\/([\w-]{1,40})$/);
      if (es && req.method === 'POST') {
        const [status, body] = editSource(es[1], await readJson(req, 4096));
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      if (li && req.method === 'PUT') {
        if (!loadSites().some((x) => x.id === li[1])) return send(req, res, 404, { error: 'notfound' }, { 'cache-control': 'no-store' });
        const buf = await readBody(req, LOGO_MAX_BYTES);
        if (!buf) return send(req, res, 413, { error: 'big' }, { 'cache-control': 'no-store' });
        if (!await saveLogo(li[1], buf)) return send(req, res, 400, { error: 'image' }, { 'cache-control': 'no-store' });
        return send(req, res, 200, { logo: logoOf(li[1]) }, { 'cache-control': 'no-store' });
      }
      // A limited-access site's permission to be read with a real browser (or taking it back).
      const bp = url.pathname.match(/^\/api\/admin\/sources\/([\w-]{1,40})\/browser$/);
      if (bp && req.method === 'POST') {
        const s = loadSites().find((x) => x.id === bp[1]);
        if (!s?.limited) return send(req, res, 404, { error: 'notfound' }, { 'cache-control': 'no-store' });
        const on = (await readJson(req, 1024))?.on === true;
        setBrowserPermit(s.url || s.feed, on);
        if (on) q.dropBlockedTries.run(s.id);
        return send(req, res, 200, { ok: true, browser: browserPermitted(s.url || s.feed) }, { 'cache-control': 'no-store' });
      }
      const md = url.pathname.match(/^\/api\/admin\/sources\/(c[a-f0-9]{8})\/default$/);
      if (md && req.method === 'POST') {
        const [status, body] = makeDefault(md[1]);
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      const ch = url.pathname.match(/^\/api\/admin\/chat\/(\w+)$/);
      if (ch && CHAT_ID.test(ch[1])) {
        const [status, body] = req.method === 'POST' ? say(ch[1], await readJson(req, 16384)) : req.method === 'DELETE' ? endChat(ch[1]) : readChat(ch[1]);
        for (const m of body.messages || []) if (m.feed) m.have = haveFeed(m.feed); // it's a default already
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      const ar = url.pathname.match(/^\/api\/admin\/requests\/(r[a-f0-9]{12})$/);
      if (ar && req.method === 'POST') {
        const asked = await readJson(req, 4096), since = Date.now();
        const [status, body] = await answerRequest(ar[1], asked);
        if (body.source && !asked.source && asked.topics?.length) setTopics(body.source, asked.topics);
        if (body.error && asked?.url) noteTry(ar[1], String(asked.url).slice(0, 2000), body.error, since);
        return send(req, res, status, body, { 'cache-control': 'no-store' });
      }
      return send(req, res, 404, { error: 'not found' });
    }
    if (url.pathname === '/api/me') {
      const m = { ...me(req), ideas: takesIdeas() };
      if (m.user) { m.requests = requestsOf(m.user.id); m.sourceMax = SOURCE_MAX; if (m.user.admin) m.backup = backupWarning(); }
      return send(req, res, 200, m, { 'cache-control': 'no-store' });
    }
    if (url.pathname === '/api/sync' && req.method === 'POST') return await apiSync(req, res);
    if (url.pathname === '/api/episodes/prepare' && req.method === 'POST') return await apiPrepare(req, res);
    if (url.pathname === '/api/articles/batch' && req.method === 'POST') return await apiArticlesBatch(req, res);
    if (url.pathname === '/api/storage' && req.method === 'POST') return await apiStorage(req, res);
    if (url.pathname === '/api/sync/plan' && req.method === 'POST') return await apiSyncPlan(req, res);
    if (url.pathname === '/api/article/full' && req.method === 'POST') {
      // A limited-access article someone opened: one plain try at the whole of it (staging: online for this).
      const id = url.searchParams.get('id') || '';
      const out = await online.run(true, () => fetchFull(id));
      if (out.state === 'full') out.article = toArticle(q.articleById.get(id));
      return send(req, res, 200, out, { 'cache-control': 'no-store' });
    }
    const dev = seen(req);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { error: 'method not allowed' });
    if (url.pathname === '/api/sites') return apiSites(req, res);
    if (url.pathname === '/api/articles') return apiArticles(req, res, url);
    if (url.pathname === '/api/episodes') return apiEpisodes(req, res, url);
    if (url.pathname === '/api/search') return apiSearch(req, res, url);
    if (url.pathname === '/api/recommended') {
      // Articles with a 👍 in the last week, and their first 👍 at most two weeks ago, most 👍
      // first (the app orders ties by date).
      const now = Date.now();
      const items = q.recommended.all(now - RECOMMENDED_DAYS * 86400e3, now - RECOMMENDED_MAX_DAYS * 86400e3)
        .map(({ id, up, down }) => ({ id, up, down }));
      return send(req, res, 200, { items, days: RECOMMENDED_DAYS, maxDays: RECOMMENDED_MAX_DAYS }, { 'cache-control': 'no-store' });
    }
    if (url.pathname === '/api/article') return apiArticle(req, res, url);
    if (url.pathname === '/api/episode') return apiEpisode(req, res, url);
    if (url.pathname === '/api/stats') return apiStats(req, res);
    if (url.pathname === '/api/health') return send(req, res, 200, { ok: true }, CORS);
    const mm = url.pathname.match(/^\/media\/([a-f0-9]{24}\.(?:mp4|m4a|mp3))$/);
    if (mm && dev) streaming(dev, res); // a long download keeps the device's sync turn
    if (mm) return serveMedia(req, res, mm[1], url.searchParams.get('q'));
    const sh = url.pathname.match(/^\/a\/([a-f0-9]{24})(?:\/([a-z0-9-]{0,200}))?\/?$/);
    if (sh) return sharedPage(req, res, { id: sh[1], words: sh[2] || '' }, prefix);
    const old = url.pathname.match(/^\/s\/([a-z0-9-]{1,200})$/); // share links from before a/<id>/<slug>
    if (old) return sharedPage(req, res, { old: old[1] }, prefix);
    const m = url.pathname.match(/^\/img\/([a-f0-9]+)$/);
    if (m) return await serveImage(req, res, m[1], url.searchParams.get('q'));
    const lg = url.pathname.match(/^\/logo\/([\w-]+)\.webp$/);
    if (lg) {
      const buf = readLogo(lg[1]);
      return buf ? send(req, res, 200, buf, { ...CORS, 'content-type': 'image/webp', 'cache-control': 'public, max-age=31536000, immutable' }) : send(req, res, 404, { error: 'not found' }, CORS);
    }
    return serveStatic(req, res, url.pathname, prefix);
  } catch (e) {
    log('request error', req.url, e);
    if (!res.headersSent) send(req, res, 500, { error: 'internal error' });
  }
});

importDefaults(); // before anything looks at the sources; stops the start if it can't
askAppleForWaiting();
q.countDownloadDay.run(ymd(Date.now())); // the graphs have today from the start
countPeople(Date.now());
server.listen(config.port, config.host, () => {
  log(`OfflinePress on http://${config.host}:${config.port}`);
  if (restoreWorked()) { // backups have no videos and podcasts: forget those whose file is gone, so the newest are downloaded again
    const gone = db.prepare('SELECT id, media_url FROM articles WHERE media_url IS NOT NULL').all().filter((r) => !fs.existsSync(path.join(mediaDir, path.basename(r.media_url))));
    for (const r of gone) q.deleteArticle.run(r.id);
    log(`restore: done; ${gone.length} episodes to download again`);
  }
  try { fixStoredPictures(); } catch (e) { log('picture fix error', e); }
  try { prepareOwnSourceImages(); } catch (e) { log('pictures of sources people added', e); }
  try { const n = fillSlugs(); if (n) log(`slugs: named ${n} articles`); } catch (e) { log('slug error', e); }
  convertOriginals().catch((e) => log('image conversion error', e)) // older caches only
    .then(prepareStoredImages) // and any stored article's images not ready yet
    .then(() => pruneOrphanImages(Date.now() - 86400e3)).catch((e) => log('image clean-up error', e));
  // News every FETCH_INTERVAL_MIN; podcasts and videos overnight (MEDIA_HOURS),
  // once a night by the last media run (kept in the database), so a restart
  // doesn't start the big downloads again.
  if (config.fetchIntervalMin > 0) {
    fetchNews().catch((e) => log('fetch error', e));
    setInterval(() => fetchNews().catch((e) => log('fetch error', e)), config.fetchIntervalMin * 60e3);
  }
  startNotices(); // emails to the admin
  startCrawl(); // sites that agreed to a real browser: slowly, their articles nobody opened yet
  const hours = parseHours(config.mediaHours);
  if (hours) {
    const check = () => { if (mediaDue(hours, lastMediaRun(), mediaHeld())) fetchMedia().catch((e) => log('fetch error', e)); };
    log(`media: overnight, ${hours[0]}:00 to ${hours[1]}:00 Greek time`);
    setTimeout(check, 5 * 60e3); // a few minutes in: news first after a restart
    setInterval(check, 10 * 60e3);
  }
});
