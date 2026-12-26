// Older podcast episodes on request: the server stores only a show's newest
// few, so an episode a device asks for is downloaded here first, one at a time.
import fs from 'node:fs';
import path from 'node:path';
import { q } from './db.js';
import { mediaDir } from './youtube.js';
import { loadSites } from './fetcher.js';
import { storeEpisode, storeProgress } from './podcast.js';
import { log } from './util.js';

const waiting = [];        // episode ids, in the order they were asked for
let working = null;        // the id downloading now
const failed = new Map();  // id -> error message (until asked again)

async function work() {
  if (working) return;
  while (waiting.length) {
    working = waiting.shift();
    try {
      const e = q.getEpisode.get(working);
      const site = e && loadSites().find((s) => s.id === e.site_id);
      if (!site) throw new Error('episode not found');
      if (!q.hasArticle.get(working)) await storeEpisode(site, JSON.parse(e.item));
      if (!q.hasArticle.get(working)) throw new Error('could not download');
    } catch (err) {
      failed.set(working, err.message);
      log(`episode ${working} on request failed: ${err.message}`);
    } finally {
      working = null;
    }
  }
}

/** Where an episode stands: ready, preparing (with its place in line), failed or unknown. */
export function prepare(id, now = Date.now()) {
  // Stored, but its file is gone (an interrupted download): fetch it again.
  const a = working !== id && q.articleById.get(id);
  if (a?.media_url && !fs.existsSync(path.join(mediaDir, path.basename(a.media_url)))) q.deleteArticle.run(id);
  if (!q.getEpisode.get(id)) return q.hasArticle.get(id) ? { state: 'ready' } : { state: 'unknown' };
  q.requestEpisode.run(now, id); // asked for: kept on the server for 30 days
  if (q.hasArticle.get(id)) return { state: 'ready' };
  if (working === id) return { state: 'preparing', position: 0, ...storeProgress.get(id) };
  let i = waiting.indexOf(id);
  if (i < 0) {
    if (failed.has(id)) { const error = failed.get(id); failed.delete(id); return { state: 'failed', error }; }
    waiting.push(id);
    i = waiting.length - 1;
    work();
  }
  return { state: 'preparing', position: i + 1 };
}
