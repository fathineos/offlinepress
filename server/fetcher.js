import fs from 'node:fs';
import zlib from 'node:zlib';
import Parser from 'rss-parser';
import { config } from './config.js';
import { db, q, fillSlugs } from './db.js';
import { extract } from './extract-pool.js';
import { fetchWithTimeout, hash, isThemeImage, mapLimit, log, itemDate, samePictureKey } from './util.js';
import { prepareImages, pruneImageCache } from './images.js';
import { fetchYouTubeSite, makeMissingVariants, pruneMedia } from './youtube.js';
import { fetchPodcastSite } from './podcast.js';

const parser = new Parser({
  customFields: { item: [['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumbnail']] },
});

export function loadSites() {
  return JSON.parse(fs.readFileSync(config.sitesFile, 'utf8'));
}

function itemImage(item) {
  return item.enclosure?.type?.startsWith('image') ? item.enclosure.url
    : item.mediaContent?.[0]?.$?.url || item.mediaThumbnail?.$?.url || null;
}

const RETRY_LIMIT = 3;

// Some feeds glue alternate titles together ("Title|||Title").
const cleanTitle = (t) => (t || '').split('|||')[0].replace(/\s+/g, ' ').trim();

const isMedia = (site) => site.type === 'youtube' || site.type === 'podcast';

async function fetchSite(site) {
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
    .filter((it) => {
      if (q.hasArticle.get(hash(it.link))) return false;
      const f = q.getFailure.get(it.link);
      return !f || f.attempts < RETRY_LIMIT;
    });

  let added = 0;
  await mapLimit(items, config.concurrency, async (it) => {
    try {
      const r = await fetchWithTimeout(it.link, { headers: { accept: 'text/html,application/xhtml+xml' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const finalUrl = r.url || it.link;
      const art = await extract(await r.text(), finalUrl, {
        title: it.title, creator: it.creator, contentSnippet: it.contentSnippet, image: itemImage(it),
      }, { contentSelector: site.contentSelector });
      if (!art) throw new Error('no readable content');
      for (const [h, u] of art.images) q.putImage.run(h, u, Date.now());
      prepareImages(art.images.map(([h]) => h)); // ready before any phone asks
      const published = itemDate(it) || Date.now();
      q.insertArticle.run(hash(it.link), site.id, finalUrl, cleanTitle(it.title) || art.title || finalUrl, art.byline,
        art.excerpt, art.content, art.image, art.lang || site.lang || null, art.wordCount, published, Date.now());
      fillSlugs();
      added++;
    } catch (e) {
      q.putFailure.run(it.link, Date.now());
      log(`  [${site.id}] skip ${it.link}: ${e.message}`);
    }
  });

  // Remembered only now, so a run cut short asks for the whole feed again.
  if (etag || modified) q.putFeedCache.run(site.feed, etag, modified);
  return added;
}

const day = 86400e3;

async function runSite(site) {
  const started = Date.now();
  try {
    const n = site.type === 'youtube' ? await fetchYouTubeSite(site)
      : site.type === 'podcast' ? await fetchPodcastSite(site) : await fetchSite(site);
    q.setStatus.run(site.id, started, Date.now(), null, n); // clears an earlier failure
    log(`  [${site.id}] +${n}`);
  } catch (e) {
    q.setStatus.run(site.id, Date.now(), null, e.message, 0);
    log(`  [${site.id}] FAILED: ${e.message}`);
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
function touchLiveImages() {
  const now = Date.now(), hashes = new Set();
  for (const r of q.liveArticles.iterate()) {
    for (const m of `${r.image || ''} ${r.content}`.matchAll(/img\/([a-f0-9]{24})/g)) hashes.add(m[1]);
  }
  db.exec('BEGIN');
  try { for (const h of hashes) q.touchImage.run(now, h); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Housekeeping both runs share: the archive, removed sites, old images and failures. */
function pruneShared(sites) {
  const arch = archiveOld(sites); // first, so its pictures are kept (in low quality)
  const ids = JSON.stringify(sites.map((s) => s.id));
  const changes = q.pruneRemovedSites.run(ids).changes;
  q.pruneEpisodeList.run(Date.now() - 7 * day, ids);
  q.pruneFeedCache.run(JSON.stringify(sites.map((s) => s.feed)));
  touchLiveImages();
  // Sites can keep articles longer than RETENTION_DAYS ("keepDays", e.g. a
  // fortnightly podcast); images and failures follow the longest of them.
  const longest = Math.max(config.retentionDays, ...sites.map((s) => s.keepDays || 0));
  const cutoff = Date.now() - longest * day;
  q.pruneFailures.run(cutoff);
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
    const changes = pruneShared(all);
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
    await mapLimit(sites, config.mediaDownloads, runSite);
    await makeMissingVariants();
    // Podcasts and video channels keep their newest N episodes instead of days.
    let changes = 0;
    for (const site of sites) changes += q.pruneEpisodes.run(site.id, site.maxItems || config.episodesPerShow, Date.now() - 30 * day).changes;
    changes += pruneShared(all);
    pruneMedia();
    log(`media: done in ${((Date.now() - t0) / 60e3).toFixed(0)} min, pruned ${changes} old episodes`);
  })().finally(() => { media = null; });
  return media;
}

/** When the last media run started (from the shows' status), so restarts don't repeat it. */
export function lastMediaRun() {
  return q.lastRun.get(JSON.stringify(loadSites().filter(isMedia).map((s) => s.id)))?.at || 0;
}

/** News and media, both (the CLI, and POST /api/fetch). */
export const fetchAll = () => Promise.all([fetchNews(), fetchMedia()]);
