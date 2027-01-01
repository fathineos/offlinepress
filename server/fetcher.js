import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import Parser from 'rss-parser';
import { Breaker } from './breaker.js';
import { mediaRunStarts } from './throttle.js';
import { crawlRate } from './night.js';
import { config, mayGoOnline, online } from './config.js';
import { db, q, fillSlugs, contentOf, sourceLog } from './db.js';
import { extract } from './extract-pool.js';
import { fetchWithTimeout, hash, isThemeImage, mapLimit, log, itemDate, samePictureKey } from './util.js';
import { dropLogo } from './logos.js';
import { dropImages, prepareImages, pruneImageCache } from './images.js';
import { browserMay, browserPage, browserPermitted } from './browser.js';
import { fetchYouTubeSite, makeMissingVariants, pruneMedia, mediaDir, youtubePage } from './youtube.js';
import { fetchPodcastSite } from './podcast.js';
import { publishedAt, readFrontPage } from './frontpage.js';

const parser = new Parser({
  customFields: { item: [['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumbnail']] },
});

const siteRows = db.prepare('SELECT site, shared FROM custom_sources ORDER BY shared DESC, created_at');
/**
 * Every source the server fetches, all in the database: the defaults, offered to
 * everyone (shared: true), then those people added for themselves (custom: true).
 */
export function loadSites() {
  return siteRows.all().map((r) => ({ ...JSON.parse(r.site), ...(r.shared ? { shared: true } : { custom: true }) }));
}

function itemImage(item) {
  return item.enclosure?.type?.startsWith('image') ? item.enclosure.url
    : item.mediaContent?.[0]?.$?.url || item.mediaThumbnail?.$?.url || null;
}

const RETRY_LIMIT = 3;

const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * A limited-access source's article (its pages block us): what the feed itself
 * gives, its picture and teaser. The page is not asked for.
 */
function teaserOf(it) {
  const html = it['content:encoded'] || it.content || '';
  let pic = itemImage(it) || /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] || null;
  try { pic = pic ? new URL(pic.replace(/&amp;/g, '&'), it.link).href : null; } catch { pic = null; }
  const text = String(it.contentSnippet || '').replace(/\s*The post .* appeared first on .*$/s, '').replace(/\s+/g, ' ').trim();
  const image = pic && /^https?:\/\//i.test(pic) ? hash(pic) : null;
  return {
    images: image ? [[image, pic]] : [],
    image: image ? `img/${image}` : null,
    excerpt: text.slice(0, 400) || null,
    content: text ? `<p>${escHtml(text)}</p>` : '', // the app says the rest is on the site
    wordCount: text.split(/\s+/).filter(Boolean).length,
  };
}

// Some feeds glue alternate titles together ("Title|||Title").
const cleanTitle = (t) => (t || '').split('|||')[0].replace(/\s+/g, ' ').trim();

const isMedia = (site) => site.type === 'youtube' || site.type === 'podcast';

/** Not stored yet, nor given up. */
const isNew = (link) => !q.hasArticle.get(hash(link)) && !((q.getFailure.get(link)?.attempts || 0) >= RETRY_LIMIT);

/** An article's page, stored; `it`: what its feed says of it. */
async function storePage(site, it, html, finalUrl) {
  const art = await extract(html, finalUrl, {
    title: it.title, creator: it.creator, contentSnippet: it.contentSnippet, image: itemImage(it),
  }, { contentSelector: site.contentSelector });
  if (!art) throw new Error('no readable content');
  for (const [h, u] of art.images) q.putImage.run(h, u, Date.now());
  prepareImages(art.images.map(([h]) => h)); // ready before any phone asks
  const published = itemDate(it) || Date.now();
  q.insertArticle.run(hash(it.link), site.id, finalUrl, cleanTitle(it.title) || art.title || finalUrl, art.byline,
    art.excerpt, art.content, art.image, art.lang || site.lang || null, art.wordCount, published, Date.now());
  fillSlugs();
}
function skipped(site, it, e, why) {
  q.putFailure.run(it.link, Date.now());
  log(`  [${site.id}] skip ${it.link}: ${e.message}`);
  sourceLog(site.id, false, 'skipped', { title: cleanTitle(it.title) || it.link, detail: e.message, why });
}

/** A site read from its front page (feedType "page"). */
async function fetchPageSite(site, why = 'run') {
  let added = 0;
  await readFrontPage(site, {
    isNew,
    store: async (link, html, url) => {
      const at = publishedAt(html);
      await storePage(site, { link, ...(at ? { isoDate: new Date(at).toISOString() } : {}) }, html, url);
      added++;
    },
    failed: (link, e) => skipped(site, { link }, e, why),
  }).catch((e) => { if (!added) throw e; sourceLog(site.id, false, 'run-failed', { detail: e.message, why }); });
  return added;
}

async function fetchSite(site, why = 'run') {
  // Ask only for changes: most feeds answer 304 "not modified" in a few ms.
  const cached = q.getFeedCache.get(site.feed);
  const res = await fetchWithTimeout(site.feed, { headers: {
    accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5',
    ...(cached?.etag ? { 'if-none-match': cached.etag } : {}),
    ...(cached?.last_modified ? { 'if-modified-since': cached.last_modified } : {}),
  } });
  if (res.status === 304) return 0;
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  const feed = await parser.parseString(await res.text());
  const etag = res.headers.get('etag'), modified = res.headers.get('last-modified');

  const items = feed.items
    .filter((it) => it.link)
    .slice(0, config.maxItemsPerFeed)
    .filter((it) => isNew(it.link));

  let added = 0, failed = 0;
  await mapLimit(items, config.concurrency, async (it) => {
    if (site.limited) {
      const a = teaserOf(it);
      for (const [h, u] of a.images) q.putImage.run(h, u, Date.now());
      prepareImages(a.images.map(([h]) => h));
      q.insertArticle.run(hash(it.link), site.id, it.link, cleanTitle(it.title) || it.link, it.creator || null,
        a.excerpt, a.content, a.image, site.lang || null, a.wordCount, itemDate(it) || Date.now(), Date.now());
      fillSlugs();
      added++;
      return;
    }
    try {
      const r = await fetchWithTimeout(it.link, { headers: { accept: 'text/html,application/xhtml+xml' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await storePage(site, it, await r.text(), r.url || it.link);
      added++;
    } catch (e) {
      failed++;
      skipped(site, it, e, why);
    }
  });

  // Remembered only now, so a run cut short asks for the whole feed again; and not
  // while an article failed, so the next run tries it again (up to RETRY_LIMIT times).
  if ((etag || modified) && !failed) q.putFeedCache.run(site.feed, etag, modified);
  return added;
}

/* ---------- limited access: one plain try at the whole article, when it's opened ---------- */

const FULL_GAP_MS = 3000; // between two tries at one site (the crawl delay sites usually ask for)
const fullNext = new Map(); // host -> when the next try may go
const fullRunning = new Map(); // article id -> its try

/**
 * The whole article of a limited-access source, tried once with the server's usual
 * request (no disguise: a block stays a block). {state}: 'full' (in articles now,
 * also when an earlier try got it), 'blocked' (tried, kept as the teaser), 'later'
 * (the browser's hourly limit: not tried, ask again another time), 'no'
 * (not a limited source's article, or archived).
 */
export function fetchFull(id, pool = 'open') {
  const r = q.articleById.get(id);
  const site = r && loadSites().find((s) => s.id === r.site_id);
  if (!r || !site?.limited || r.archived) return Promise.resolve({ state: 'no' });
  if (!mayGoOnline()) return Promise.resolve({ state: 'later' }); // NO_EXTERNAL: not tried (nor counted as blocked)
  const tried = q.fullTry.get(id);
  if (tried) return Promise.resolve({ state: tried.ok ? 'full' : 'blocked' });
  if (fullRunning.has(id)) return fullRunning.get(id);
  const run = (async () => {
    const host = new URL(r.url).host;
    const at = Math.max(Date.now(), fullNext.get(host) || 0);
    fullNext.set(host, at + FULL_GAP_MS);
    if (at > Date.now()) await new Promise((ok) => setTimeout(ok, at - Date.now()));
    let why;
    try {
      const res = await fetchWithTimeout(r.url, { headers: { accept: 'text/html,application/xhtml+xml' } });
      let html = res.ok && !res.headers.get('cf-mitigated') ? await res.text() : (res.body?.cancel().catch(() => {}), null);
      if (!html) why = `HTTP ${res.status}${res.headers.get('cf-mitigated') ? ' (Cloudflare challenge)' : ''}`;
      else if (/<title>\s*(Just a moment|Attention Required|Access denied)/i.test(html.slice(0, 5000))) { why = 'a "checking your browser" page'; html = null; }
      let via = '';
      // Blocked, from a site that agreed to a real browser (BROWSER_HOSTS): that, once.
      const busy = !html ? browserMay(r.url, pool) : null;
      if (busy?.startsWith('rate limit')) { log(`  [${site.id}] whole article later: ${r.url}: browser ${busy}`); return { state: 'later' }; }
      if (!html && !busy) {
        try { html = await browserPage(r.url, pool); via = pool === 'crawl' ? ' (crawl)' : ' (browser)'; why = null; } catch (e) { why += `; browser: ${e.message}`; }
      }
      if (html) {
        const art = await extract(html, res.url || r.url, { title: r.title, creator: r.byline, contentSnippet: r.excerpt }, { contentSelector: site.contentSelector });
        if (!art) why = 'no readable article';
        else {
          for (const [h, u] of art.images) q.putImage.run(h, u, Date.now());
          prepareImages(art.images.map(([h]) => h));
          q.setFull.run(art.content, art.excerpt, art.byline, art.image, art.wordCount, id);
          q.putFullTry.run(id, Date.now(), 1, null);
          log(`  [${site.id}] whole article${via}: ${r.url}`);
          sourceLog(site.id, true, 'whole', { title: r.title, why: pool === 'crawl' ? 'crawl' : 'request', detail: via ? 'browser' : null });
          return { state: 'full' };
        }
      }
    } catch (e) { why = e.message; }
    q.putFullTry.run(id, Date.now(), 0, why);
    log(`  [${site.id}] whole article blocked: ${r.url}: ${why}`);
    sourceLog(site.id, false, 'whole-blocked', { title: r.title, detail: why, why: pool === 'crawl' ? 'crawl' : 'request' });
    return { state: 'blocked', why };
  })().finally(() => fullRunning.delete(id));
  fullRunning.set(id, run);
  return run;
}

const day = 86400e3;

const setCustomSite = db.prepare('UPDATE custom_sources SET site = ? WHERE id = ?');
const customSite = db.prepare('SELECT site FROM custom_sources WHERE id = ?');
/** A source's description from a YouTube one: the first paragraph (the rest is links and "Subscribe"), short. */
export function shortDescription(text) {
  const t = String(text || '').trim().split(/\n\s*\n/)[0].replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  return (t.length > 160 ? t.slice(0, 159).replace(/\s+\S*$/, '') + '…' : t) || null;
}

/** A YouTube source someone added: its description, and its page (not its feed) as its address. */
function fillYouTubeSite(site, listing) {
  const row = customSite.get(site.id);
  if (!row) return;
  const was = JSON.parse(row.site), now = { ...was };
  if (!now.description && listing?.description) now.description = shortDescription(listing.description);
  if (/\/feeds\/videos\.xml/.test(now.url || '')) now.url = youtubePage(now.feed) || now.url;
  if (JSON.stringify(now) !== JSON.stringify(was)) setCustomSite.run(JSON.stringify(now), site.id);
}

async function runSite(site, why = 'run') {
  const started = Date.now();
  try {
    let n;
    if (site.type === 'youtube') {
      const { added, listing } = await fetchYouTubeSite(site, why);
      n = added;
      if (site.custom || site.shared) fillYouTubeSite(site, listing);
    } else n = site.type === 'podcast' ? await fetchPodcastSite(site, why) : site.feedType === 'page' ? await fetchPageSite(site, why) : await fetchSite(site, why);
    q.setStatus.run(site.id, started, Date.now(), null, n); // clears an earlier failure
    if (n) q.countAdded.run(n, site.id);
    log(`  [${site.id}] +${n}`);
    // News runs every half hour: only those that brought something, so the log stays readable.
    if (n || why === 'import') sourceLog(site.id, true, 'run', { detail: String(n), why, seconds: Math.round((Date.now() - started) / 1000) });
  } catch (e) {
    q.setStatus.run(site.id, Date.now(), null, e.message, 0);
    log(`  [${site.id}] FAILED: ${e.message}`);
    sourceLog(site.id, false, 'run-failed', { detail: e.message, why });
  }
}

/**
 * News past its retention (RETENTION_DAYS, or a site's keepDays) goes to the
 * archive instead of being deleted: its text is compressed, it no longer goes
 * to phones, and its pictures are kept in low quality only, for ARCHIVE_DAYS.
 * Archived news older than that is deleted. Returns { archived, deleted }.
 */
function archiveOld(sites) {
  const now = Date.now();
  let archived = 0;
  db.exec('BEGIN');
  try {
    for (const site of sites.filter((s) => !isMedia(s))) {
      for (const r of q.toArchive.all(site.id, now - (site.keepDays || config.retentionDays) * day)) {
        const z = zlib.brotliCompressSync(Buffer.from(r.content), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
        const until = r.fetched_at + config.archiveDays * day;
        for (const h of new Set([...`${r.image || ''} ${r.content}`.matchAll(/img\/([a-f0-9]{24})/g)].map((m) => m[1]))) q.keepLow.run(until, h);
        q.archiveOne.run(z, r.id);
        archived++;
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const deleted = q.pruneArchive.run(now - config.archiveDays * day).changes;
  return { archived, deleted };
}

/**
 * Mark the pictures of every article still syncing as in use now, so pruning
 * goes by what articles use, not by when a picture was first seen (an
 * article refreshed later outlives that date).
 */
async function touchLiveImages() {
  const now = Date.now(), hashes = new Set();
  for (let after = 0, rows; (rows = q.liveArticles.all(after)).length; after = rows.at(-1).n) {
    for (const r of rows) for (const m of `${r.image || ''} ${r.content}`.matchAll(/img\/([a-f0-9]{24})/g)) hashes.add(m[1]);
    await new Promise((go) => setImmediate(go)); // it reads every article: let requests through
  }
  db.exec('BEGIN');
  try { for (const h of hashes) q.touchImage.run(now, h); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const KEEP_MAX_DAYS = 30; // the longest "Keep articles for" in the app's Settings
/** Housekeeping both runs share: the archive, removed sites, old images and failures. */
async function pruneShared(sites) {
  const arch = archiveOld(sites); // first, so its pictures are kept (in low quality)
  const ids = JSON.stringify(sites.map((s) => s.id));
  const changes = q.pruneRemovedSites.run(ids).changes;
  q.pruneEpisodeList.run(Date.now() - 7 * day, ids);
  q.pruneFeedCache.run(JSON.stringify(sites.map((s) => s.feed)));
  await touchLiveImages();
  // Sites can keep articles longer than RETENTION_DAYS ("keepDays", e.g. a
  // fortnightly podcast); images and failures follow the longest of them.
  const longest = Math.max(config.retentionDays, ...sites.map((s) => s.keepDays || 0));
  const cutoff = Date.now() - longest * day;
  q.pruneFailures.run(cutoff);
  q.pruneReads.run(Date.now() - Math.max(longest, KEEP_MAX_DAYS) * day);
  q.pruneSources.run(Date.now() - 365 * day);
  // Pictures in use were just touched: anything older than a day is used only
  // by archived articles (kept in low quality) or by none (deleted).
  const img = pruneImageCache(Date.now() - day);
  if (arch.archived || arch.deleted || img.dropped || img.demoted) {
    log(`archive: ${arch.archived} articles archived, ${arch.deleted} deleted; pictures: ${img.demoted} kept in low quality only, ${img.dropped} deleted`);
  }
  return changes;
}

/**
 * Stored articles from before duplicate pictures were caught: drop theme
 * images from the text, and use the text's copy of the main picture (so it
 * shows once). Changed articles go to phones again with the next sync.
 */
export function fixStoredPictures() {
  const urlOf = (h) => q.getImage.get(h)?.url || '';
  let fixed = 0;
  for (const a of q.textArticles.all()) {
    let content = a.content.replace(/<img[^>]*src="\/?img\/([a-f0-9]{24})"[^>]*>/g, (tag, h) => isThemeImage(urlOf(h)) ? '' : tag);
    let image = a.image;
    if (image && !content.includes(image)) {
      const leadUrl = urlOf(image.replace(/^\/?img\//, ''));
      const key = leadUrl && samePictureKey(leadUrl);
      const same = key && [...content.matchAll(/src="(\/?img\/([a-f0-9]{24}))"/g)].find((m) => urlOf(m[2]) && samePictureKey(urlOf(m[2])) === key);
      if (same) image = same[1];
    }
    if (content !== a.content || image !== a.image) { q.setPictures.run(image, content, Date.now(), a.id); fixed++; }
  }
  if (fixed) log(`pictures: fixed ${fixed} stored articles (duplicate main picture or theme images)`);
}

let news = null, media = null;
/** Whether a news or media run is going on now (for the admin area). */
export const runsNow = () => ({ news: !!news, media: !!media });

/**
 * News sites, several at once. Sites on the same website go one after another,
 * so no website gets more than FETCH_CONCURRENCY requests from us at a time.
 * Concurrent calls share one run.
 */
export function fetchNews() {
  if (news) return news;
  news = (async () => {
    const all = loadSites();
    const sites = all.filter((s) => !isMedia(s));
    const t0 = Date.now();
    log(`news: ${sites.length} sites`);
    const byHost = new Map();
    for (const s of sites) {
      const host = new URL(s.feed).hostname.replace(/^www\./, '');
      byHost.set(host, [...(byHost.get(host) || []), s]);
    }
    await mapLimit([...byHost.values()], config.siteConcurrency, async (group) => {
      for (const site of group) await runSite(site);
    });
    const changes = await pruneShared(loadSites()); // as they are now: one added meanwhile keeps its articles
    log(`news: done in ${((Date.now() - t0) / 1000).toFixed(0)}s${changes ? `, removed ${changes} articles of dropped sites` : ''}`);
  })().finally(() => { news = null; });
  return news;
}

/**
 * Podcasts and video channels: MEDIA_DOWNLOADS shows at once, each downloading
 * its new episodes one after another. Runs on its own, so news never waits.
 */
export function fetchMedia() {
  if (media) return media;
  media = (async () => {
    const all = loadSites();
    const sites = all.filter(isMedia);
    const t0 = Date.now();
    log(`media: ${sites.length} shows`);
    mediaRunStarts();
    await mapLimit(sites, config.mediaDownloads, runSite);
    await makeMissingVariants();
    // Podcasts and video channels keep their newest N episodes instead of days.
    let changes = 0;
    for (const site of sites) changes += q.pruneEpisodes.run(site.id, site.maxItems || config.episodesPerShow, Date.now() - 30 * day).changes;
    changes += await pruneShared(loadSites()); // as they are now: one added meanwhile keeps its episodes
    pruneMedia();
    log(`media: done in ${((Date.now() - t0) / 60e3).toFixed(0)} min, pruned ${changes} old episodes`);
  })().finally(() => { media = null; });
  return media;
}

/**
 * When the last whole media run started (the show checked longest ago), so restarts don't
 * repeat it, but one cut off is done again, and a show just added doesn't pass for a run.
 */
export function lastMediaRun() {
  return q.lastRun.get(JSON.stringify(loadSites().filter(isMedia).map((s) => s.id)))?.at || 0;
}

/** One source now (one just added), news or media, as a run would. */
export async function fetchOne(site) {
  await runSite(site, 'import');
  if (isMedia(site)) {
    await makeMissingVariants();
    q.pruneEpisodes.run(site.id, site.maxItems || config.episodesPerShow, Date.now() - 30 * day);
  }
}

/**
 * Everything the server keeps for a source nobody has any more (one people
 * added): its articles (archived too) and their search entries, its pictures
 * unless another source's article shows them, its audio and video files, the
 * episodes its feed lists, its icon, its stats and votes, who read it. Returns what went.
 */
export function purgeSite(site) {
  const rows = q.siteArticles.all(site.id);
  const pics = new Set();
  for (const r of rows) for (const m of `${r.image || ''} ${contentOf(r)}`.matchAll(/img\/([a-f0-9]{24})/g)) pics.add(m[1]);
  if (pics.size) {
    for (const r of q.otherLiveArticles.iterate(site.id)) {
      for (const m of `${r.image || ''} ${r.content}`.matchAll(/img\/([a-f0-9]{24})/g)) pics.delete(m[1]);
    }
  }
  dropLogo(site.id);
  // Media files are named <article id>.<ext> and <id>.<quality>.<ext>; an
  // episode a phone asked for may be half downloaded under its id too.
  const ids = new Set([...rows.map((r) => r.id), ...q.siteEpisodeIds.all(site.id).map((r) => r.id)]);
  let files = 0;
  for (const f of fs.readdirSync(mediaDir)) {
    if (ids.has(f.split('.')[0])) { fs.rmSync(path.join(mediaDir, f), { force: true, recursive: true }); files++; }
  }
  db.exec('BEGIN');
  try {
    q.dropSiteFullTries.run(site.id);
    q.dropSiteReads.run(site.id); // before its articles, which say whose they are
    q.dropSiteStars.run(site.id);
    q.dropSiteLog.run(site.id);
    q.dropSiteArticles.run(site.id);
    q.dropSiteEpisodes.run(site.id);
    q.dropSiteStatus.run(site.id);
    q.dropSiteDownloads.run(site.id);
    q.dropSiteDownloadDays.run(site.id);
    q.dropSiteVotes.run(site.id);
    if (site.feed) q.dropFeedCache.run(site.feed);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  dropImages(pics);
  return { articles: rows.length, pictures: pics.size, files };
}

/** News and media, both (the CLI, and POST /api/fetch). */
export const fetchAll = () => Promise.all([fetchNews(), fetchMedia()]);

/*
 * The slow background crawl: sites that agreed to a real browser (Permit crawling),
 * one of their newest articles nobody opened yet a site, every 60/CRAWL_PER_HOUR
 * minutes (faster overnight, to catch up: crawlRate), on its own budget (server/browser.js). A site that keeps blocking it rests
 * (crawlBreaker: CRAWL_PAUSE_HOURS, longer each time); an article that isn't one (no
 * readable text) is simply skipped.
 */
const nextToCrawl = db.prepare(`SELECT id FROM articles a WHERE site_id = ? AND archived = 0 AND published_at > ?
  AND NOT EXISTS (SELECT 1 FROM full_tries f WHERE f.id = a.id) ORDER BY published_at DESC LIMIT 1`);
export const crawlBreaker = new Breaker('crawl', () => config.crawlPauseHours);
let crawling = false;

export async function crawlTick() {
  if (crawling) return;
  crawling = true;
  try {
    for (const site of loadSites().filter((s) => s.limited && browserPermitted(s.url || s.feed))) {
      const r = nextToCrawl.get(site.id, Date.now() - config.crawlDays * 86400e3);
      if (!r || crawlBreaker.may(site.id, site.id)) continue;
      const go = () => fetchFull(r.id, 'crawl');
      // Staging (NO_EXTERNAL): online only for sources people added, as for the rest of them.
      const out = await (site.custom || site.shared ? online.run(true, go) : go());
      if (out.state === 'full') crawlBreaker.ok(site.id);
      else if (out.state === 'blocked' && /HTTP|challenge|checking|browser/i.test(out.why || '')) crawlBreaker.refused(site.id, out.why);
      else crawlBreaker.neither(site.id);
    }
  } finally { crawling = false; }
}

export function startCrawl() {
  if (config.crawlPerHour <= 0) return;
  // The pace is looked at each time, as it's faster overnight.
  const next = () => setTimeout(() => crawlTick().catch((e) => log('crawl error', e)).finally(next), 3600e3 / crawlRate());
  next();
}
