/* Sync engine, shared by the page and the service worker (periodic sync).
 * Depends on db.js. */
(function () {
  const IMAGE_CACHE = 'op-images';
  // Cache Storage (and service workers) only exist on HTTPS or localhost.
  // Over plain HTTP articles are still saved; images just aren't kept offline.
  const hasCache = typeof caches !== 'undefined';
  const openCache = () => (hasCache ? caches.open(IMAGE_CACHE) : Promise.resolve(null));
  const IMG_RE = /<img[^>]+src="(\/img\/[a-f0-9]+)"/g;

  function imagesOf(article) {
    const urls = new Set();
    if (article.image) urls.add(article.image);
    for (const m of (article.content || '').matchAll(IMG_RE)) urls.add(m[1]);
    return [...urls];
  }

  async function mapLimit(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) { /* keep going */ } }
    }));
  }

  /** What the network looks like: 'wifi', 'cellular', 'offline' or 'unknown'. */
  function connection() {
    if (!navigator.onLine) return 'offline';
    const c = navigator.connection;
    if (!c || !c.type) return 'unknown';
    if (c.type === 'wifi' || c.type === 'ethernet') return 'wifi';
    if (c.type === 'cellular') return 'cellular';
    return c.type === 'none' ? 'offline' : 'unknown';
  }

  let running = null;

  /**
   * Pull new articles for every selected site, cache their images and drop
   * expired ones. `onProgress({ phase, done, total, site })` reports progress.
   */
  function run({ onProgress = () => {} } = {}) {
    if (running) return running;
    running = (async () => {
      const settings = await OPDB.getSettings();
      const result = { added: 0, images: 0, removed: 0, errors: [] };

      // Refresh the site catalog so it's available offline.
      try {
        const r = await fetch('/api/sites', { cache: 'no-store' });
        if (r.ok) await OPDB.setMeta('catalog', (await r.json()).sites);
      } catch (e) { /* offline: keep the old catalog */ }

      const newArticles = [];
      for (const [i, siteId] of settings.sites.entries()) {
        onProgress({ phase: 'articles', done: i, total: settings.sites.length, site: siteId });
        try {
          let cursor = await OPDB.getMeta('cursor:' + siteId, 0);
          // Don't pull more history than we'd keep anyway.
          cursor = Math.max(cursor, Date.now() - settings.keepDays * 86400e3);
          for (;;) {
            const r = await fetch(`/api/articles?site=${encodeURIComponent(siteId)}&since=${cursor}`, { cache: 'no-store' });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const page = await r.json();
            newArticles.push(...(await OPDB.addArticles(page.articles)));
            cursor = page.cursor;
            await OPDB.setMeta('cursor:' + siteId, cursor);
            if (!page.more) break;
          }
        } catch (e) {
          result.errors.push(`${siteId}: ${e.message}`);
        }
      }
      result.added = newArticles.length;

      // Images: fetch everything the new articles reference into Cache Storage.
      const cache = await openCache();
      const wanted = cache ? [...new Set(newArticles.flatMap(imagesOf))] : [];
      let n = 0;
      await mapLimit(wanted, 6, async (url) => {
        if (!(await cache.match(url))) {
          const r = await fetch(url);
          if (r.ok) { await cache.put(url, r); result.images++; }
        }
        onProgress({ phase: 'images', done: ++n, total: wanted.length });
      });

      result.removed = await prune(settings);
      await OPDB.setMeta('lastSync', { at: Date.now(), ...result });
      return result;
    })().finally(() => { running = null; });
    return running;
  }

  /** Drop articles past the retention window (saved ones are kept) and their images. */
  async function prune(settings) {
    const cutoff = Date.now() - settings.keepDays * 86400e3;
    const removed = await OPDB.deleteWhere((a) => !a.starred && a.fetchedAt < cutoff);
    if (removed.length) {
      const keep = new Set((await OPDB.listArticles()).map((a) => a.image));
      const cache = await openCache();
      if (cache) for (const url of removed.flatMap(imagesOf)) if (!keep.has(url)) await cache.delete(url);
    }
    return removed.length;
  }

  async function removeSite(siteId) {
    const removed = await OPDB.deleteWhere((a) => a.siteId === siteId && !a.starred);
    const cache = await openCache();
    if (cache) for (const url of removed.flatMap(imagesOf)) await cache.delete(url);
    await OPDB.setMeta('cursor:' + siteId, 0);
    return removed.length;
  }

  self.OPSync = { run, prune, removeSite, connection, imagesOf, IMAGE_CACHE, hasCache, get running() { return !!running; } };
})();
