import fs from 'node:fs';
import Parser from 'rss-parser';
import { config } from './config.js';
import { q } from './db.js';
import { extractArticle } from './extract.js';
import { fetchWithTimeout, hash, mapLimit, log, itemDate } from './util.js';
import { pruneImageCache } from './images.js';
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

async function fetchSite(site) {
  const res = await fetchWithTimeout(site.feed, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5' } });
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  const feed = await parser.parseString(await res.text());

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
      const art = extractArticle(await r.text(), finalUrl, {
        title: it.title, creator: it.creator, contentSnippet: it.contentSnippet, image: itemImage(it),
      }, site);
      if (!art) throw new Error('no readable content');
      const published = itemDate(it) || Date.now();
      q.insertArticle.run(hash(it.link), site.id, finalUrl, cleanTitle(it.title) || art.title || finalUrl, art.byline,
        art.excerpt, art.content, art.image, art.lang || site.lang || null, art.wordCount, published, Date.now());
      added++;
    } catch (e) {
      q.putFailure.run(it.link, Date.now());
      log(`  [${site.id}] skip ${it.link}: ${e.message}`);
    }
  });

  return added;
}

let running = null;

/** Fetch every site in the catalog. Concurrent calls share one run. */
export function fetchAll() {
  if (running) return running;
  running = (async () => {
    const sites = loadSites();
    log(`fetch: ${sites.length} sites`);
    for (const site of sites) {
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
    await makeMissingVariants();
    // Sites can keep articles longer than RETENTION_DAYS ("keepDays", e.g. a
    // fortnightly podcast); images and failures follow the longest of them.
    const day = 86400e3;
    // Podcasts and video channels keep their newest N episodes instead.
    let changes = 0;
    for (const site of sites) {
      changes += site.type === 'youtube' || site.type === 'podcast'
        ? q.pruneEpisodes.run(site.id, site.maxItems || config.episodesPerShow, Date.now() - 30 * day).changes
        : q.pruneSite.run(site.id, Date.now() - (site.keepDays || config.retentionDays) * day).changes;
    }
    changes += q.pruneRemovedSites.run(JSON.stringify(sites.map((s) => s.id))).changes;
    q.pruneEpisodeList.run(Date.now() - 7 * day, JSON.stringify(sites.map((s) => s.id)));
    q.touchMediaImages.run(Date.now());
    const longest = Math.max(config.retentionDays, ...sites.map((s) => s.keepDays || 0));
    const cutoff = Date.now() - longest * day;
    q.pruneFailures.run(cutoff);
    q.pruneImages.run(cutoff);
    pruneImageCache(cutoff);
    pruneMedia();
    log(`fetch: done, pruned ${changes} old articles`);
  })().finally(() => { running = null; });
  return running;
}
