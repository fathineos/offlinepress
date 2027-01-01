/* IndexedDB storage. Classic script: loaded by the page and by the service
 * worker (importScripts), so it attaches to `self` instead of exporting. */
// The beta app (served at a path ending in "beta/", e.g. /newsbeta/) shares the live
// app's origin, so its storage gets names of its own: this suffix on the database,
// caches and saved settings. The live app keeps the plain names.
self.OP_NS = /beta\/$/.test(new URL('./', self.location).pathname) ? '-beta' : '';
// The page (not the service worker): the browser may say the app can be installed
// before app.js has started; keep that for it (see installApp in app.js).
if (typeof window !== 'undefined') addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); self.OP_INSTALL = e; });

(function () {
  const DB_NAME = 'offlinepress' + self.OP_NS;
  const DB_VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const a = db.createObjectStore('articles', { keyPath: 'id' });
        a.createIndex('siteId', 'siteId');
        a.createIndex('fetchedAt', 'fetchedAt');
        db.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  // listArticles' answer, kept between calls: reading every article, text included, is slow on
  // a phone with thousands. Changes to it go through the functions below: small ones are made in it
  // too, others drop it, and other tabs are told to drop theirs.
  let kept = null, changes = 0;
  const others = typeof BroadcastChannel === 'function' ? new BroadcastChannel('op-articles' + self.OP_NS) : null;
  if (others) others.onmessage = () => { kept = null; changes++; };
  /** Articles are about to change. `patch`: the same change on a kept article (by id), if it's a small one. */
  const changing = (patch) => {
    changes++; // a list being read now may miss it: not kept
    if (!patch) kept = null;
    else if (kept) for (const [id, p] of patch) { const a = kept.get(id); if (a) Object.assign(a, p); }
  };
  /** A change to the articles store. */
  async function write(fn, patch) {
    changing(patch);
    try { return await tx('articles', 'readwrite', fn); } catch (e) { kept = null; changes++; throw e; } finally { others?.postMessage(1); }
  }

  const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      let out;
      Promise.resolve(fn(t.objectStore(store))).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  const DEFAULT_SETTINGS = {
    sites: [],          // selected site ids
    syncEvery: 0,       // hours between syncs by itself (0: only by hand)
    wifiOnly: true,     // ...but only on Wi-Fi (where the browser can tell)
    keepDays: 7,        // news articles
    keepEpisodes: 2,    // podcasts: newest N per show
    // keepVideos: newest N per video channel (unset: same as keepEpisodes, as it once covered both)
    downloadMedia: true, // video/audio from YouTube sources
    deleteFinished: true, // an episode's file goes once it was played to the end
    // quality: 'low' | 'medium' | 'high' (unset: 'medium', or 'low' if the old dataSaver was on; see OPSync.quality)
    inlineImageDays: 2,  // sync downloads pictures inside articles this recent (0: all); older keep their main picture
    downloadImages: true, // off: syncs bring no pictures; an article's load when asked for
    lowImagesOnCellular: true, // images on low quality over mobile data
    fontScale: 1,
    theme: 'auto',
    stressFree: false,  // no numbers on the home page
  };

  self.OPDB = {
    async getMeta(key, fallback) {
      const row = await tx('meta', 'readonly', (s) => done(s.get(key)));
      return row ? row.value : fallback;
    },
    setMeta(key, value) {
      return tx('meta', 'readwrite', (s) => { s.put({ key, value }); });
    },
    async getSettings() {
      return { ...DEFAULT_SETTINGS, ...(await this.getMeta('settings', {})) };
    },
    async saveSettings(patch) {
      const next = { ...(await this.getSettings()), ...patch };
      await this.setMeta('settings', next);
      if (patch.sites) self.dispatchEvent(new Event('op-sites'));
      return next;
    },
    getArticle(id) {
      return tx('articles', 'readonly', (s) => done(s.get(id)));
    },
    /** All articles without their (large) content, newest first. */
    async listArticles() {
      if (!kept) {
        const before = changes;
        const all = (await tx('articles', 'readonly', (s) => done(s.getAll())))
          .map(({ content, ...rest }) => rest)
          .sort((a, b) => b.publishedAt - a.publishedAt);
        if (!others || changes !== before) return all; // no way to hear of other tabs' changes, or it changed meanwhile
        kept = new Map(all.map((a) => [a.id, a]));
      }
      return Array.from(kept.values(), (a) => ({ ...a })); // copies: the pages change theirs
    },
    /** Every stored article, content included. */
    allArticles() {
      return tx('articles', 'readonly', (s) => done(s.getAll()));
    },
    /** Insert articles that aren't stored yet, those in `read` and `starred` (Sets of ids) as such; returns the ones added. */
    addArticles(list, read = null, starred = null) {
      return write(async (s) => {
        const added = [];
        for (const a of list) {
          const exists = await done(s.getKey(a.id));
          if (!exists) { s.put({ ...a, read: !!read?.has(a.id), starred: !!starred?.has(a.id) }); added.push(a); }
        }
        return added;
      });
    },
    /**
     * Articles the server sent again with a corrected picture or text: update
     * this device's copy (read and starred stay). Returns the ones changed.
     */
    refreshArticles(list) {
      return write(async (s) => {
        const changed = [];
        for (const a of list) {
          const old = await done(s.get(a.id));
          if (old && (old.image !== a.image || old.content !== a.content)) {
            s.put({ ...old, image: a.image, content: a.content });
            changed.push(a);
          }
        }
        return changed;
      });
    },
    updateArticle(id, patch) {
      const { content, ...rest } = patch;
      return write(async (s) => {
        const a = await done(s.get(id));
        if (a) s.put({ ...a, ...patch });
      }, [[id, rest]]);
    },
    /** Mark many articles read or unread in one transaction. */
    setRead(ids, read) { return this.mark(ids, 'read', read); },
    /** Set one of `read` and `starred` on many. */
    mark(ids, field, on) {
      return write(async (s) => {
        for (const id of new Set(ids)) { // only these: going through all of them is slow
          const a = await done(s.get(id));
          if (a && !!a[field] !== on) s.put({ ...a, [field]: on });
        }
      }, ids.map((id) => [id, { [field]: on }]));
    },
    /** Delete articles matching `pred`; returns the deleted records. */
    deleteWhere(pred) {
      return write((s) => new Promise((resolve, reject) => {
        const removed = [];
        const req = s.openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return resolve(removed);
          if (pred(c.value)) { removed.push(c.value); c.delete(); }
          c.continue();
        };
        req.onerror = () => reject(req.error);
      }));
    },
    async clearAll() {
      await write((s) => { s.clear(); });
      const settings = await this.getSettings();
      await tx('meta', 'readwrite', (s) => { s.clear(); });
      await this.setMeta('settings', settings);
    },
  };
})();
