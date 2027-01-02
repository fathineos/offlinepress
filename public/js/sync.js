/* Sync engine, shared by the page and the service worker.
 * Depends on db.js. */
(function () {
  const t = self.OPI18N?.t || ((s) => s); // the page's language (i18n.js); English in the service worker
  const IMAGE_CACHE = 'op-images' + (self.OP_NS || '');
  const MEDIA_CACHE = 'op-media' + (self.OP_NS || '');
  // Cache Storage (and service workers) only exist on HTTPS or localhost.
  // Over plain HTTP articles are still saved; images/media just aren't kept offline.
  const hasCache = typeof caches !== 'undefined';
  const open = (name) => (hasCache ? caches.open(name) : Promise.resolve(null));
  const IMG_RE = /<img[^>]+src="(\/?img\/[a-f0-9]+)"/g;

  function imagesOf(article) {
    const urls = new Set();
    if (article.image) urls.add(article.image);
    for (const m of (article.content || '').matchAll(IMG_RE)) urls.add(m[1]);
    return [...urls];
  }

  /**
   * The images a sync downloads for an article: all of them for recent ones,
   * only the main picture for older ones ("Pictures inside articles"); the
   * rest load, and are kept, when the article is opened online.
   */
  function imagesToSync(article, settings) {
    const days = settings.inlineImageDays;
    const recent = !days || article.publishedAt >= Date.now() - days * 86400e3;
    return recent ? imagesOf(article) : article.image ? [article.image] : [];
  }

  /** The URL to download an image or video from: the small version in data saver mode. */
  // A random id for this device, sent with sync requests so the server can
  // count devices and downloads (Stats). Nothing else identifies the device.
  let deviceId = null;
  async function device() {
    if (deviceId) return deviceId;
    deviceId = await OPDB.getMeta('deviceId', null);
    if (!deviceId) {
      deviceId = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      await OPDB.setMeta('deviceId', deviceId);
    }
    return deviceId;
  }
  let patience = 45e3; // how long a line may say nothing before it's given up (ms)
  /** fetch, as this device. A line gone silent fails like a broken one, while waiting for the answer or in its middle. */
  async function get(url, { signal, ...opts } = {}) {
    const own = new AbortController();
    const stop = () => own.abort(signal.reason);
    let timer;
    const heard = () => { clearTimeout(timer); timer = setTimeout(() => own.abort(new TypeError('no answer')), patience); };
    const over = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
    heard();
    try {
      const r = await fetch(url, { ...opts, signal: own.signal, headers: { ...opts.headers, 'x-op-device': await device() } });
      if (!r.body) { over(); return r; }
      const reader = r.body.getReader();
      const body = new ReadableStream({
        async pull(ctl) {
          heard(); // only while someone reads
          try { const { done, value } = await reader.read(); if (done) { over(); ctl.close(); } else { clearTimeout(timer); ctl.enqueue(value); } }
          catch (e) { over(); ctl.error(own.signal.aborted ? own.signal.reason : e); }
        },
        cancel(why) { over(); return reader.cancel(why); },
      });
      return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
    } catch (e) { over(); throw e; }
  }
  /** The connection broke (not an answer of the server's, a full device or a stop). */
  const isLost = (e) => e instanceof TypeError || !!e?.lost;
  /** A connection that broke, as when the phone goes from Wi-Fi to mobile data: tried once more, if there still is one (and `may()`). */
  async function steady(run, signal, may = () => true) {
    try { return await run(); } catch (e) {
      if (!isLost(e) || e.message === 'no answer') throw e; // waited long enough
      await sleep(1500, signal);
      if (!navigator.onLine || !may()) throw e;
      return run();
    }
  }
  const sleep = (ms, signal) => new Promise((ok, fail) => {
    const t = setTimeout(ok, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); fail(new DOMException('Sync stopped', 'AbortError')); }, { once: true });
  });
  /** One device syncs at a time: ask the server for this device's turn ('join', 'beat', 'done', 'leave'). */
  async function turnOp(op, signal, extra = {}) {
    const r = await get('api/sync', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...extra }),
      signal, keepalive: op === 'done' || op === 'leave',
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  /** Wait in line until it's this device's turn. Offline, or a server without a line: just go. */
  async function waitTurn(signal, onProgress, eta) {
    for (;;) {
      let t;
      try { t = await turnOp('join', signal, { eta }); } catch (e) { if (signal.aborted) throw e; return; }
      if (t.state !== 'queued') return;
      onProgress({ phase: 'queued', position: t.position, wait: t.waitSeconds, eta });
      await sleep(4000, signal);
    }
  }

  // Download speeds this device saw in earlier syncs (bytes a second, all
  // overheads included), for estimating how long the next one takes.
  const DEFAULT_RATES = { image: 1.5e6, media: 2e6 };
  // One sync moves a speed at most 4× either way (a cache hit or a bad patch can't wreck it).
  const learn = (old, bytes, ms, minBytes) => {
    if (bytes < minBytes || ms < 2000) return old;
    const seen = Math.min(old * 4, Math.max(old / 4, bytes / (ms / 1000)));
    return Math.round(old * 0.5 + seen * 0.5);
  };

  /** Which cursor each selected site syncs from (shows: always their newest few). */
  async function cursorsFor(settings, isShow) {
    const ask = {};
    for (const siteId of settings.sites) {
      ask[siteId] = isShow(siteId) ? 0
        : Math.max(await OPDB.getMeta('cursor:' + siteId, 0), Date.now() - settings.keepDays * 86400e3);
    }
    return ask;
  }

  /**
   * What this sync will download, from the server's plan: articles, images at
   * the quality they'll come in, and media files not on the device yet.
   */
  async function planSync(settings, ask, kinds, signal) {
    const lowImages = settings.lowImagesOnCellular !== false && connection() === 'cellular';
    const keep = {};
    for (const id of Object.keys(ask)) if (kinds[id] === 'podcast' || kinds[id] === 'video') keep[id] = keepFor(settings, kinds[id]);
    const r = await get('api/sync/plan', {
      method: 'POST', cache: 'no-store', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sites: ask, quality: lowImages ? 'low' : quality(settings), inlineImageDays: settings.inlineImageDays ?? 2, keep }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const plan = await r.json();
    plan.mediaBytes = 0;
    if (settings.downloadImages === false) plan.images = plan.imageBytes = 0;
    if (hasCache && settings.downloadMedia && !(settings.wifiOnly && connection() === 'cellular')) {
      const cache = await caches.open(MEDIA_CACHE);
      const counted = new Set();
      for (const a of await OPDB.listArticles()) if (a.media && a.fileDeleted) counted.add(fileKey(a.media.url)); // finished: won't come again
      for (const a of await pendingMedia(settings)) { counted.add(fileKey(a.media.url)); plan.mediaBytes += mediaSize(a, settings); }
      for (const e of plan.episodes) {
        if (!counted.has(fileKey(e.url)) && !(await cache.match(e.url))) { counted.add(fileKey(e.url)); plan.mediaBytes += e.bytes; }
      }
    }
    return plan;
  }

  /**
   * "Should more people read this?": the votes, kept in meta 'votes' as
   * { [articleId]: { vote: 1 | -1 | 0, at, sent } } and sent to the server when online
   * (now, at every sync, on opening the app, and when the connection comes back).
   * Signed in, they are the account's: the server answers with those of all its
   * devices, and pages hear 'op-votes' when that changes any here.
   */
  const votes = () => OPDB.getMeta('votes', {});
  async function vote(id, v) {
    const all = await votes();
    all[id] = { vote: v, at: Date.now(), sent: false };
    await OPDB.setMeta('votes', all);
    sendVotes();
  }
  let sendingVotes = null, votesAgain = false;
  function sendVotes() {
    if (sendingVotes) { votesAgain = true; return sendingVotes; } // one made meanwhile goes next
    return sendingVotes = (async () => {
      try {
        const all = await votes(), t = Date.now();
        const list = Object.entries(all).filter(([, x]) => !x.sent).map(([id, x]) => ({ id, vote: x.vote, ago: x.at ? Math.max(0, t - x.at) : 0 }));
        if (!navigator.onLine || (!list.length && !(await OPDB.getMeta('account', null))?.user)) return;
        const r = await fetch('api/votes', {
          method: 'POST', keepalive: true,
          headers: { 'content-type': 'application/json', 'x-op-device': await device() },
          body: JSON.stringify({ votes: list }),
        });
        if (!r.ok) return;
        const mine = r.status === 200 ? await r.json() : null; // the account's; none when not signed in
        let now = await votes(); // a vote may have changed meanwhile: mark only what was sent
        const before = JSON.stringify(Object.entries(now).map(([id, x]) => [id, x.vote]).filter(([, v]) => v).sort());
        for (const { id, vote: v } of list) if (now[id]?.vote === v) { if (v) now[id].sent = true; else delete now[id]; }
        if (mine) {
          // Another account signed in here before: its votes are its own.
          const was = await OPDB.getMeta('votesUser', null);
          if (was && was !== mine.user) now = Object.fromEntries(Object.entries(now).filter(([id, x]) => !x.sent || id in mine.votes));
          if (was !== mine.user) await OPDB.setMeta('votesUser', mine.user);
          for (const [id, v] of Object.entries(mine.votes)) {
            if (now[id] && !now[id].sent) continue; // changed here since: goes next
            if (v) now[id] = { ...now[id], vote: v, sent: true }; else delete now[id];
          }
        }
        await OPDB.setMeta('votes', now);
        const after = JSON.stringify(Object.entries(now).map(([id, x]) => [id, x.vote]).filter(([, v]) => v).sort());
        if (before !== after && self.window) self.dispatchEvent(new Event('op-votes'));
        if (list.length || before !== after) refreshRecommended();
      } catch { /* offline: next time */ } finally {
        sendingVotes = null;
        if (votesAgain) { votesAgain = false; sendVotes(); }
      }
    })();
  }

  /**
   * What was read, and what was starred: kept in meta 'readsToSend' ('starsToSend') as { [articleId]: { read, at } }
   * until the server has it. Sent when votes are. Signed in, it's the account's, and the server says what changed on its
   * other devices since 'readsSince'; pages hear 'op-reads' when that changes any article here. Without an account,
   * reads are only counted, and stars wait here until there is one.
   */
  const DEVICE = 'device';
  function shared(name, field, { anon }) {
    const TO_SEND = name + 'ToSend', SINCE = name + 'Since', USER = name + 'User';
    let turn = Promise.resolve();
    const inTurn = (job) => (turn = turn.then(job, job)); // one change of these at a time
    /** Whose they are now: the account's id, or DEVICE (meta USER). In turn. */
    async function owner() {
      const now = (await OPDB.getMeta('account', null))?.user?.id || DEVICE, was = await OPDB.getMeta(USER, null);
      if (was === now) return now;
      // The first time, all that was marked here before goes too: when isn't known, so as of when it came.
      if (!was) await OPDB.setMeta(TO_SEND, Object.fromEntries((await OPDB.listArticles()).filter((a) => a[field]).map((a) => [a.id, { [field]: true, at: a.fetchedAt || Date.now() }])));
      // The device's become the account's. What an account marked is its own.
      else if (was !== DEVICE) await OPDB.setMeta(TO_SEND, {});
      await OPDB.setMeta(SINCE, 0);
      await OPDB.setMeta(USER, now);
      return now;
    }
    async function set(ids, on) {
      await inTurn(async () => {
        await owner();
        await OPDB.mark(ids, field, on);
        const wait = await OPDB.getMeta(TO_SEND, {}), at = Date.now();
        for (const id of ids) wait[id] = { [field]: on, at };
        await OPDB.setMeta(TO_SEND, wait);
      });
      send();
    }
    let sending = null, again = false;
    function send() {
      if (sending) { again = true; return sending; }
      return sending = (async () => {
        let changed = false;
        try {
          const user = await inTurn(owner), mine = user !== DEVICE;
          if (!navigator.onLine || (!mine && !anon)) return;
          for (let left = true; left;) {
            const list = Object.entries(await OPDB.getMeta(TO_SEND, {})).slice(0, 500), t = Date.now();
            if (!mine && !list.length) return;
            const r = await fetch('api/' + name, {
              method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-op-device': await device() },
              body: JSON.stringify({ user: mine ? user : null, since: await OPDB.getMeta(SINCE, 0), [name]: list.map(([id, x]) => ({ id, [field]: x[field], ago: Math.max(0, t - x.at) })) }),
            });
            if (!r.ok) return;
            const answer = mine ? await r.json() : { at: 0 }, got = answer[name] || {};
            await inTurn(async () => {
              const wait = await OPDB.getMeta(TO_SEND, {});
              for (const [id, x] of list) if (wait[id]?.at === x.at && wait[id][field] === x[field]) delete wait[id]; // not changed since
              const here = (await OPDB.listArticles()).filter((a) => a.id in got && !(a.id in wait) && !!a[field] !== !!got[a.id]);
              for (const on of [true, false]) {
                const ids = here.filter((a) => !!got[a.id] === on).map((a) => a.id);
                if (ids.length) { await OPDB.mark(ids, field, on); changed = true; }
              }
              await OPDB.setMeta(TO_SEND, wait);
              await OPDB.setMeta(SINCE, answer.at);
              left = list.length > 0 && Object.keys(wait).length > 0;
            });
          }
        } catch { /* offline: next time */ } finally {
          if (changed && self.window) self.dispatchEvent(new Event('op-reads'));
          sending = null;
          if (again) { again = false; send(); }
        }
      })();
    }
    return { set, send };
  }
  const { set: setRead, send: sendReads } = shared('reads', 'read', { anon: true });
  const { set: setStarred, send: sendStars } = shared('stars', 'starred', { anon: false });
  /**
   * The sources that are on here, sent when they change so the account can restore them on another device: signed in
   * only, and not when there are none (what it had stays). Said again once a day, so the server knows it's still in use.
   */
  let sendingSites = Promise.resolve();
  function sendSites() {
    return sendingSites = sendingSites.then(async () => {
      try {
        const user = (await OPDB.getMeta('account', null))?.user?.id, { sites } = await OPDB.getSettings();
        if (!user || !sites.length || !navigator.onLine) return;
        const now = JSON.stringify([user, [...sites].sort()]), last = await OPDB.getMeta('sitesSent', null);
        if (last?.what === now && Date.now() - last.at < 86400e3) return;
        const r = await fetch('api/my-sources', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-op-device': await device() }, body: JSON.stringify({ user, sites, kind: 'web' }) });
        if (r.ok) await OPDB.setMeta('sitesSent', { what: now, at: Date.now() });
      } catch { /* offline: next time */ }
    });
  }
  let sitesTimer = null; // several ticked one after another: sent once
  if (self.addEventListener && self.window) self.addEventListener('op-sites', () => { clearTimeout(sitesTimer); sitesTimer = setTimeout(sendSites, 1000); });

  /** What the account can bring back here: { lists, stars } (stars: only those not on the device). Null: not signed in. */
  async function restorable() {
    const r = await get('api/restore', { cache: 'no-store' });
    if (r.status === 401) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const { lists, stars } = await r.json(), here = new Set((await OPDB.listArticles()).map((a) => a.id));
    return { lists, stars: stars.filter((id) => !here.has(id)) };
  }
  /**
   * Starred articles brought back, with their pictures, as read. Episodes come without their file: it's downloaded when
   * asked for. `onProgress(done)`. Returns { added, gone }; what was saved before a lost connection stays.
   */
  async function restoreStars(ids, onProgress = () => {}) {
    const { signal } = new AbortController(), all = new Set(ids), images = await open(IMAGE_CACHE), settings = await OPDB.getSettings();
    let added = 0, gone = 0;
    for (let i = 0; i < ids.length; i += 25) {
      const got = await steady(async () => {
        const r = await get('api/stars/articles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ids.slice(i, i + 25) }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }, signal);
      const list = await OPDB.addArticles(got.articles.map((a) => (a.media ? { ...a, fileDeleted: true } : a)), all, all);
      added += list.length; gone += got.gone.length;
      await OPDB.setMeta('imagesPending', [...new Set([...await OPDB.getMeta('imagesPending', []), ...list.map((a) => a.id)])]); // those that don't come now: the next sync
      if (images && settings.downloadImages !== false) {
        await mapLimit([...new Set(list.flatMap((a) => imagesToSync(a, settings)))], 8, async (url) => {
          if (await images.match(url)) return;
          const r = await get(imageUrl(url, settings));
          if (r.ok) await images.put(url, r);
        }).catch(() => {}); // the article is here all the same
      }
      onProgress(Math.min(ids.length, i + 25));
    }
    return { added, gone };
  }

  /** Votes, what was read, stars and the sources that are on; all but the last both ways. */
  const sendMine = () => { sendVotes(); sendReads(); sendStars(); sendSites(); };
  if (self.addEventListener && self.window) self.addEventListener('online', sendMine);

  /**
   * Recommended: articles anyone gave a 👍 in the last week, from the server, as
   * { at, items: [{ id, up, down }] } in meta 'recommended'. Refreshed at each sync,
   * after this device's votes are sent, and when the Recommended chip opens.
   * Pages hear 'op-recommended' when it changes.
   */
  const recommended = () => OPDB.getMeta('recommended', { at: 0, items: [] });
  let refreshing = null;
  function refreshRecommended() {
    return refreshing ||= (async () => {
      try {
        if (!navigator.onLine) return;
        const r = await fetch('api/recommended', { cache: 'no-store' }); // no device id: not a sync
        if (!r.ok) return;
        const items = (await r.json()).items.map(({ id, up, down }) => ({ id, up, down }));
        const old = await recommended();
        await OPDB.setMeta('recommended', { at: Date.now(), items });
        if (JSON.stringify(old.items) !== JSON.stringify(items) && self.window) self.dispatchEvent(new Event('op-recommended'));
      } catch { /* offline: keep the last list */ } finally { refreshing = null; }
    })();
  }

  /** Tell the server which items this device just saved (best effort). */
  function report(list) {
    if (!list.length) return;
    device().then((d) => fetch('api/downloads', {
      method: 'POST', keepalive: true,
      headers: { 'content-type': 'application/json', 'x-op-device': d },
      body: JSON.stringify({ ids: list.map((a) => a.id) }),
    })).catch(() => {});
  }

  /** Episodes to keep per show: videos and podcasts are set apart. */
  const keepFor = (settings, kind) => kind === 'video' ? settings.keepVideos ?? settings.keepEpisodes : settings.keepEpisodes;

  /** 'low', 'medium' or 'high'. Phones that had the old "Data saver" switch on start on low. */
  const quality = (settings) => settings.quality || (settings.dataSaver ? 'low' : 'medium');
  const withQuality = (url, settings) => quality(settings) === 'high' ? url : `${url}?q=${quality(settings)}`;
  /** Images: low on mobile data when "Lower image quality on mobile data" is on. */
  const imageUrl = (url, settings) => settings.lowImagesOnCellular !== false && connection() === 'cellular'
    ? `${url}?q=low` : withQuality(url, settings);

  /** Expected download size of an article's video/audio with these settings. */
  const mediaSize = (a, settings) => {
    const q = quality(settings);
    return (q !== 'high' && (a.media.sizes?.[q] || (q === 'low' && a.media.lowBytes))) || a.media.bytes || 0;
  };

  /** "img/<hash>" / "media/<file>" for any form of the URL (relative, absolute, /prefixed). */
  const fileKey = (url) => (/(img|media)\/[\w.]+$/.exec(url) || [url])[0];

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

  /**
   * Stream a big file from `from` into the cache under `url`, reporting
   * (bytes so far, total bytes) as they arrive.
   */
  async function cacheWithProgress(cache, url, onBytes, from = url, signal) {
    const r = await get(from, { signal });
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
    const expected = Number(r.headers.get('content-length') || 0);
    let got = 0;
    const counted = r.body.pipeThrough(new TransformStream({
      transform(chunk, ctl) { got += chunk.byteLength; onBytes(got, expected); ctl.enqueue(chunk); },
    }));
    const headers = new Headers();
    for (const h of ['content-type', 'content-length']) if (r.headers.get(h)) headers.set(h, r.headers.get(h));
    try {
      await cache.put(url, new Response(counted, { status: 200, headers }));
    } catch (e) {
      if (signal?.aborted) throw e;
      const full = e.name === 'QuotaExceededError';
      throw Object.assign(new Error(full ? t('not enough storage on this device') : e.message || String(e)), { lost: !full });
    }
    // A connection that drops mid-way can end the stream "cleanly": don't keep half a video.
    if (expected && got !== expected) {
      await cache.delete(url);
      throw Object.assign(new Error(`download incomplete (${Math.round(got / 1048576)} of ${Math.round(expected / 1048576)} MB)`), { lost: true });
    }
  }

  /** Is this article's video/audio stored on the device? */
  async function isMediaCached(a) {
    if (!a.media || !hasCache) return false;
    return !!(await (await caches.open(MEDIA_CACHE)).match(a.media.url));
  }

  /** Size of the stored copy of this article's video/audio, or 0 if there's none. */
  async function cachedMediaBytes(a) {
    if (!a.media || !hasCache) return 0;
    const hit = await (await caches.open(MEDIA_CACHE)).match(a.media.url);
    return hit ? Number(hit.headers.get('content-length')) || (await hit.blob()).size : 0;
  }

  /** Articles of turned-on sites whose video/audio isn't stored yet, newest first. */
  async function pendingMedia(settings) {
    if (!hasCache) return [];
    const cache = await caches.open(MEDIA_CACHE);
    const out = [];
    for (const a of await OPDB.listArticles()) {
      if (a.media && !a.fileDeleted && settings.sites.includes(a.siteId) && !(await cache.match(a.media.url))) out.push(a);
    }
    return out;
  }

  /** Asked for again by hand: it stays until it's played to the end once more. */
  const KEEP_AGAIN = { finished: false, fileDeleted: false };

  /**
   * Delete the files of episodes played to the end (starred ones stay). The episode
   * itself stays listed, and `fileDeleted` keeps syncs from downloading it again.
   * `except`: the one open now. Returns how many went.
   */
  async function deleteFinished(except) {
    if (!hasCache) return 0;
    const cache = await caches.open(MEDIA_CACHE);
    let n = 0;
    for (const a of await OPDB.listArticles()) {
      if (!a.media || !a.finished || a.fileDeleted || a.starred || a.id === except || downloading.has(a.id)) continue;
      await OPDB.updateArticle(a.id, { fileDeleted: true });
      if (await cache.delete(a.media.url)) n++;
    }
    if (n) measureSoon();
    return n;
  }

  const downloading = new Map(); // article id -> promise, so the reader and sync don't fetch twice

  /**
   * Download one article's video/audio into the cache (the small version in
   * data saver mode, stored under the plain URL so the player finds it).
   * `may()`: whether the connection there is may still be used, asked before a second try.
   */
  function downloadMedia(a, onBytes = () => {}, signal, may) {
    if (downloading.has(a.id)) return downloading.get(a.id);
    const p = (async () => {
      navigator.storage?.persist?.();
      const settings = await OPDB.getSettings();
      const cache = await caches.open(MEDIA_CACHE);
      await steady(() => cacheWithProgress(cache, a.media.url, onBytes, withQuality(a.media.url, settings), signal), signal, may);
    })().finally(() => { downloading.delete(a.id); measureSoon(); });
    downloading.set(a.id, p);
    return p;
  }

  /* Syncs by itself ("Sync automatically"): from an open page, or the service worker with the app closed. */

  const SELF = 'op-sync' + (self.OP_NS || '');
  const others = typeof BroadcastChannel === 'function' ? new BroadcastChannel(SELF) : null;
  if (others) others.onmessage = (e) => {
    if (e.data === 'stop' && byItself) stop(); // a sync by hand, in another place: it goes first
    if (e.data === 'synced') self.dispatchEvent(new Event('op-synced'));
  };
  let byItself = false;
  /** Is it time for one? Not before the first sync by hand; after one that failed, an hour later. `early`: this much sooner will do (ms). */
  async function due(early = 0) {
    const s = await OPDB.getSettings(), last = (await OPDB.getMeta('lastSync', null))?.at;
    return !!(s.syncEvery && s.sites.length && last && navigator.onLine) && !running
      && Date.now() >= last + s.syncEvery * 3600e3 - early && Date.now() >= (await OPDB.getMeta('selfTried', 0)) + 3600e3 - early;
  }
  /** With the app closed. A browser gives such work a few minutes. */
  async function inBackground() {
    if (!(await due(10 * 60e3))) return;
    const r = await run({ auto: true, until: Date.now() + 4 * 60e3 });
    if (!r.busy) others?.postMessage('synced');
  }
  /**
   * Its place on this device: a sync by itself never runs beside another, in a page or the service worker.
   * Gives the function that leaves it; null when it's taken.
   */
  function place(auto, signal) {
    if (!navigator.locks) return () => {};
    if (!auto) others?.postMessage('stop');
    return new Promise((ok, fail) => {
      navigator.locks.request(SELF, auto ? { ifAvailable: true } : { mode: 'shared', signal },
        (lock) => (lock ? new Promise((leave) => ok(leave)) : ok(null))).catch(fail);
    });
  }

  let running = null;
  let controller = null; // aborts the running sync (the sync button, tapped again)

  /** Stop the running sync. What finished downloading stays; the rest waits for the next sync. */
  function stop() { controller?.abort(); }

  /**
   * Pull new articles for every selected site, cache their images and media,
   * and drop expired or deselected ones. `onProgress({ phase, done, total, site })`
   * reports progress. `only`: just these sources (newly added ones); the others,
   * the clean-up and "last synced" wait for a full sync. `auto`: it's by itself, and
   * gives { busy: true } if another is under way. `until`: no episode that would take longer than this (a time).
   */
  function run({ onProgress = () => {}, only = null, auto = false, until = 0 } = {}) {
    if (running) return running;
    byItself = auto;
    let leave = null;
    controller = new AbortController();
    const { signal } = controller;
    const newArticles = [];
    const refreshed = []; // articles we had, sent again with corrected pictures
    const stopped = () => { if (signal.aborted) throw new DOMException('Sync stopped', 'AbortError'); };
    let beat = null, completed = false;
    // Every progress report carries `eta`: seconds this sync still needs, from
    // what is left to download and this device's speed (measured as it goes).
    let etaNow = null;
    const report_ = onProgress;
    onProgress = (p) => { if (p.eta != null) etaNow = p.eta; report_(p); };
    running = (async () => {
     try {
      leave = await place(auto, signal);
      if (!leave) return { busy: true };
      if (auto) await OPDB.setMeta('selfTried', Date.now());
      sendMine();
      refreshRecommended();
      let settings = await OPDB.getSettings();
      if (only && settings.sites.every((id) => only.includes(id))) only = null; // that's all of them: a full sync
      /** The settings with only the sources this sync is for. */
      const scope = () => (only ? { ...settings, sites: settings.sites.filter((id) => only.includes(id)) } : settings);
      const rates = { ...DEFAULT_RATES, ...(await OPDB.getMeta('rates', {})) };
      const preKinds = Object.fromEntries((await OPDB.getMeta('catalog', [])).map((s) => [s.id, s.kind || 'news']));
      let plan = null;
      try { plan = await planSync(scope(), await cursorsFor(scope(), (id) => preKinds[id] === 'podcast' || preKinds[id] === 'video'), preKinds, signal); }
      catch (e) { if (signal.aborted) throw e; /* older server or offline: no estimate */ }
      const etaFrom = (imageBytesLeft, mediaBytesLeft, imageRate = rates.image, mediaRate = rates.media) =>
        Math.round(1 + imageBytesLeft / imageRate + mediaBytesLeft / mediaRate);
      const planned = plan ? etaFrom(plan.articleBytes + plan.imageBytes, plan.mediaBytes) : null;
      await waitTurn(signal, onProgress, planned);
      // Keep the turn while syncing (sync requests and downloads keep it too),
      // telling the server how long this one still needs (for the others' wait).
      beat = setInterval(() => turnOp('beat', undefined, { left: etaNow }).catch(() => {}), 15e3);
      const result = { added: 0, images: 0, media: 0, mediaSkipped: 0, removed: 0, errors: [] };

      // Refresh the site catalog so it's available offline.
      try {
        const r = await steady(() => get('api/sites', { cache: 'no-store', signal }), signal);
        if (r.ok) {
          const { sites: catalog, moved = {} } = await r.json();
          await OPDB.setMeta('catalog', catalog);
          if (only) only = only.map((id) => moved[id] || id);
          // A source that became another (one people added, now a default): the new one instead.
          if (settings.sites.some((id) => moved[id])) settings = await OPDB.saveSettings({ sites: [...new Set(settings.sites.map((id) => moved[id] || id))] });
          // Sites the server no longer offers: turn them off (removeDeselected then clears them).
          const offered = new Set(catalog.map((s) => s.id));
          if (settings.sites.some((id) => !offered.has(id))) settings = await OPDB.saveSettings({ sites: settings.sites.filter((id) => offered.has(id)) });
        }
      } catch (e) { /* offline: keep the old catalog */ }
      stopped();

      // Every site's new articles in one request (asked again for sites with more).
      const kinds = Object.fromEntries((await OPDB.getMeta('catalog', [])).map((s) => [s.id, s.kind || 'news']));
      const isShow = (id) => kinds[id] === 'podcast' || kinds[id] === 'video';
      // Shows: the server holds only their last few episodes, so take the newest
      // N every time (raising "Keep episodes" brings older ones back). News:
      // from the cursor, but no more history than we'd keep anyway.
      let ask = await cursorsFor(scope(), isShow);
      const total = scope().sites.length;
      let finished = 0;
      const waitedBefore = await OPDB.getMeta('imagesPending', []);
      while (Object.keys(ask).length) {
        stopped();
        onProgress({ phase: 'articles', done: finished, total, found: newArticles.length, eta: planned });
        let answer;
        try {
          answer = await steady(async () => {
            const r = await get('api/articles/batch', {
              method: 'POST', cache: 'no-store', signal,
              headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites: ask }),
            });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          }, signal);
        } catch (e) {
          stopped();
          throw e; // not "up to date"
        }
        const again = {}, read = new Set(answer.read), starred = new Set(answer.starred); // on another device of the account
        for (const [siteId, page] of Object.entries(answer.sites)) {
          if (page.error) { result.errors.push(`${siteId}: ${page.error}`); finished++; continue; }
          const list = isShow(siteId)
            ? page.articles.sort((x, y) => y.publishedAt - x.publishedAt).slice(0, keepFor(settings, kinds[siteId]))
            : page.articles;
          const added = await OPDB.addArticles(list, read, starred);
          newArticles.push(...added);
          report(added);
          if (isShow(siteId)) {
            if (page.more && !page.articles.length) again[siteId] = 0; // cut off by the batch size: ask again
            else finished++;
            continue;
          }
          const ids = new Set(added.map((a) => a.id));
          refreshed.push(...await OPDB.refreshArticles(list.filter((a) => !ids.has(a.id))));
          await OPDB.setMeta('cursor:' + siteId, page.cursor);
          if (page.more) again[siteId] = page.cursor; else finished++;
        }
        ask = again;
        // Remembered until they're here: the browser may close the app, or end its background work, at any moment.
        await OPDB.setMeta('imagesPending', [...new Set([...waitedBefore, ...[...newArticles, ...refreshed].map((a) => a.id)])]);
      }
      result.added = newArticles.length;

      // Images: fetch everything the new articles reference into Cache Storage,
      // plus those of articles whose images a stopped sync didn't finish.
      const images = await open(IMAGE_CACHE);
      const leftover = only ? [] : (await Promise.all(waitedBefore.map((id) => OPDB.getArticle(id)))).filter(Boolean);
      const noImages = settings.downloadImages === false;
      const wanted = images && !noImages ? [...new Set([...newArticles, ...refreshed, ...leftover].flatMap((a) => imagesToSync(a, settings)))] : [];
      let n = 0, imageBytes = 0;
      const lowImages = settings.lowImagesOnCellular !== false && connection() === 'cellular';
      const imagesStart = Date.now();
      const mediaPlanned = plan?.mediaBytes || 0;
      // Image bytes in all: the plan's real sizes (scaled to the list we got),
      // then, once enough have come, the average of the ones so far.
      const imageTotal = () => n >= 20 && imageBytes ? (imageBytes / n) * wanted.length
        : plan ? plan.imageBytes * (wanted.length / Math.max(1, plan.images)) : wanted.length * 30e3;
      const imageRate = () => Date.now() - imagesStart > 2000 && imageBytes ? imageBytes / ((Date.now() - imagesStart) / 1000) : rates.image;
      // HTTP/2 carries these over one connection: many at once hides the round trips.
      let lost = null; // the connection: the pictures left wait for the next sync
      await mapLimit(wanted, 16, async (url) => {
        if (signal.aborted || lost) return;
        if (!(await images.match(url))) {
          // Stored under the plain URL whatever the quality, so articles find it.
          try {
            await steady(async () => {
              const r = await get(imageUrl(url, settings), { signal });
              if (r.ok) { await images.put(url, r); imageBytes += Number(r.headers.get('content-length') || 0); result.images++; }
            }, signal);
          } catch (e) { if (isLost(e)) lost = e; throw e; }
        }
        n++;
        onProgress({ phase: 'images', done: n, total: wanted.length, bytes: imageBytes, low: lowImages,
          eta: etaFrom(Math.max(0, imageTotal() - imageBytes), mediaPlanned, imageRate()) });
      });
      stopped();
      if (lost) throw lost;
      rates.image = learn(rates.image, imageBytes, Date.now() - imagesStart, 500e3);
      // None wanted now: the articles are remembered, for a sync after "Download images" is on again.
      if (noImages) await OPDB.setMeta('imagesPending', [...new Set([...(only ? waitedBefore : leftover.map((a) => a.id)), ...newArticles.map((a) => a.id)])]);
      else await OPDB.setMeta('imagesPending', only ? waitedBefore : []);

      // Video/audio: any stored article whose file isn't cached yet (new ones,
      // and ones skipped earlier on mobile data). One at a time, newest first.
      if (hasCache && settings.downloadMedia) {
        const pending = await pendingMedia(scope());
        const waits = () => settings.wifiOnly && connection() === 'cellular';
        if (waits()) {
          result.mediaSkipped = pending.length;
        } else {
          const mediaStart = Date.now();
          let mediaGot = 0; // bytes of the files finished so far
          const sizes = pending.map((a) => mediaSize(a, settings));
          for (const [i, a] of pending.entries()) {
            stopped();
            if (waits()) { result.mediaSkipped = pending.length - i; break; } // Wi-Fi went away meanwhile
            const total = sizes[i];
            if (until && Date.now() + (total / rates.media) * 1500 > until) { result.mediaSkipped = pending.length - i; break; }
            const kind = a.media.type.startsWith('video') ? 'video' : 'episode';
            const later = sizes.slice(i + 1).reduce((t, x) => t + x, 0);
            const etaAt = (bytes, size) => {
              const ms = Date.now() - mediaStart, got = mediaGot + bytes;
              const rate = ms > 3000 && got ? got / (ms / 1000) : rates.media;
              return Math.round(1 + (Math.max(0, (size || total) - bytes) + later) / rate);
            };
            onProgress({ phase: 'media', done: i, total: pending.length, bytes: 0, size: total, title: a.title, kind, eta: etaAt(0, total) });
            try {
              let last = 0;
              await downloadMedia(a, (bytes, size) => {
                last = bytes;
                onProgress({ phase: 'media', done: i, total: pending.length, bytes, size: size || total, title: a.title, kind, eta: etaAt(bytes, size) });
              }, signal, () => !waits());
              mediaGot += last;
              result.media++;
            } catch (e) {
              stopped();
              if (waits()) { result.mediaSkipped = pending.length - i; break; }
              if (!navigator.onLine) throw e; // no use in trying the others
              result.errors.push(`media ${a.id}: ${e.message}`);
              result.mediaErrors = [...(result.mediaErrors || []), e.message];
            }
          }
          rates.media = learn(rates.media, mediaGot, Date.now() - mediaStart, 5e6);
        }
      }

      await OPDB.setMeta('rates', rates);
      if (only) { completed = true; return result; }
      onProgress({ phase: 'cleanup', eta: 1 });
      result.removed = (await prune(settings)) + (await removeDeselected(settings));
      await collectGarbage();
      // `good`: the last one where every source answered (an episode that failed is tried again next time).
      const now = Date.now(), before = await OPDB.getMeta('lastSync', null), missed = result.errors.some((e) => !e.startsWith('media '));
      await OPDB.setMeta('lastSync', { ...result, at: now, good: !missed ? now : before?.good ?? (before?.errors?.length ? null : before?.at ?? null) });
      completed = true;
      return result;
     } catch (e) {
      // Articles saved before the stop, or before the connection went, still need their images next time.
      const prev = await OPDB.getMeta('imagesPending', []);
      await OPDB.setMeta('imagesPending', [...new Set([...prev, ...[...newArticles, ...refreshed].map((a) => a.id)])]);
      if (signal.aborted) return { stopped: true, added: newArticles.length };
      throw e;
     }
    })().finally(() => {
      clearInterval(beat);
      // Let the next device in, and only then another sync here: it would lose its turn.
      if (leave) turnOp(completed ? 'done' : 'leave').catch(() => {}).then(leave);
      running = null; controller = null; byItself = false;
      measureSoon();
    });
    return running;
  }

  /** Drop articles past the retention window (kept ones stay). Files go in collectGarbage. */
  async function prune(settings) {
    const catalog = await OPDB.getMeta('catalog', []);
    const siteDays = Object.fromEntries(catalog.map((s) => [s.id, s.keepDays || 0]));
    const cutoff = (a) => Date.now() - Math.max(settings.keepDays, siteDays[a.siteId] || 0) * 86400e3;
    // Podcasts and videos: each show keeps its newest N episodes, however old.
    const extra = new Set();
    const byShow = {};
    for (const a of await OPDB.listArticles()) if (a.media && !a.picked) (byShow[a.siteId] ||= []).push(a);
    const kinds = Object.fromEntries(catalog.map((s) => [s.id, s.kind]));
    for (const [siteId, eps] of Object.entries(byShow)) {
      // Older catalogs have no kind: tell by the file.
      const kind = kinds[siteId] || (eps[0].media.type.startsWith('video') ? 'video' : 'podcast');
      eps.sort((x, y) => y.publishedAt - x.publishedAt).slice(keepFor(settings, kind)).forEach((a) => extra.add(a.id));
    }
    // Recommended articles stay while they're recommended (a week from the last 👍).
    const kept = new Set((await recommended()).items.map((x) => x.id));
    return (await OPDB.deleteWhere((a) => !a.starred && !a.picked && !kept.has(a.id) && (a.media ? extra.has(a.id) : a.fetchedAt < cutoff(a)))).length;
  }

  /** Drop articles of sites that are no longer turned on (kept ones stay). */
  async function removeDeselected(settings) {
    const on = new Set(settings.sites);
    return (await OPDB.deleteWhere((a) => !a.starred && !a.picked && !on.has(a.siteId))).length;
  }

  /**
   * What each source takes on this device (its texts, pictures and files), kept in meta
   * 'siteBytes' as { siteId: bytes }; pages hear 'op-sizes'. Done a moment after anything
   * changes them, never during a sync. Sizes already seen are kept in meta 'fileBytes', so
   * only new files are looked up: there can be thousands.
   */
  let measureTimer = null, measuring = null;
  function measureSoon() {
    clearTimeout(measureTimer);
    measureTimer = setTimeout(() => { if (!running) measure().catch(() => {}); }, 1000);
  }
  function measure() {
    return measuring ||= (async () => {
      const seen = await OPDB.getMeta('fileBytes', {}), files = {};
      if (hasCache) {
        for (const name of [IMAGE_CACHE, MEDIA_CACHE]) {
          const cache = await caches.open(name);
          await mapLimit(await cache.keys(), 16, async (req) => {
            const key = fileKey(new URL(req.url).pathname);
            files[key] = seen[key] ?? await (async () => {
              const hit = await cache.match(req);
              return hit ? Number(hit.headers.get('content-length')) || (await hit.blob()).size : 0;
            })();
          });
        }
      }
      const bytes = {}, counted = {};
      for (const a of await OPDB.allArticles()) {
        // Greek letters take two bytes.
        bytes[a.siteId] = (bytes[a.siteId] || 0) + ((a.content || '').length + (a.excerpt || '').length) * (a.lang === 'el' ? 2 : 1);
        const mine = counted[a.siteId] ||= new Set();
        for (const u of [...imagesOf(a), ...(a.media ? [a.media.url] : [])]) {
          const key = fileKey(u);
          if (!mine.has(key)) { mine.add(key); bytes[a.siteId] += files[key] || 0; }
        }
      }
      await OPDB.setMeta('fileBytes', files);
      await OPDB.setMeta('siteBytes', bytes);
      self.dispatchEvent(new Event('op-sizes'));
    })().finally(() => { measuring = null; });
  }

  /** The pictures on this device: a check for an address. */
  async function imagesHere() {
    const cache = await open(IMAGE_CACHE);
    const here = new Set((cache ? await cache.keys() : []).map((r) => fileKey(new URL(r.url).pathname)));
    return (url) => !!url && here.has(fileKey(new URL(url, location.href).pathname));
  }

  /** Delete cached images and media that no stored article uses any more. */
  async function collectGarbage() {
    if (!hasCache) return 0;
    const used = new Set();
    for (const a of await OPDB.allArticles()) {
      for (const u of imagesOf(a)) used.add(fileKey(u));
      if (a.media) used.add(fileKey(a.media.url));
    }
    let n = 0;
    for (const name of [IMAGE_CACHE, MEDIA_CACHE]) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (!used.has(fileKey(new URL(req.url).pathname))) { await cache.delete(req); n++; }
      }
    }
    measureSoon();
    return n;
  }

  /** A site was turned off: remove its articles, images and media now. */
  async function removeSite(siteId) {
    const removed = await OPDB.deleteWhere((a) => a.siteId === siteId && !a.starred && !a.picked);
    await OPDB.setMeta('cursor:' + siteId, 0);
    await collectGarbage();
    return removed.length;
  }

  /* ----- podcast episodes picked from a show's full list ----- */

  // Episodes asked for stay in the 'picks' meta list until they're on the
  // device (or failed), so a closed app carries on next time it opens.
  // pickState: id -> { state: 'preparing' | 'downloading' | 'waiting' (for a connection) | 'failed', position, bytes, size, error }
  const pickState = new Map();
  let picking = null, pickController = null;
  const changed = () => self.dispatchEvent(new Event('op-picks'));

  /** Every episode a podcast's feed lists (online only); `.listing` while the server is still reading it. */
  async function episodes(siteId) {
    const r = await fetch(`api/episodes?site=${encodeURIComponent(siteId)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    return Object.assign(j.episodes, { listing: !!j.listing });
  }

  async function setPicks(fn) {
    const next = fn(await OPDB.getMeta('picks', []));
    await OPDB.setMeta('picks', next);
    return next;
  }

  /** Download these episodes to the device (the server fetches older ones first). */
  async function pick(ids) {
    await setPicks((p) => [...new Set([...p, ...ids])]);
    for (const id of ids) if (!pickState.has(id) || ['failed', 'waiting'].includes(pickState.get(id).state)) pickState.set(id, { state: 'preparing' });
    changed();
    return runPicks();
  }

  /** Stop downloading picked episodes (the ones on the device stay). */
  async function unpick(ids) {
    await setPicks((p) => p.filter((id) => !ids.includes(id)));
    for (const id of ids) pickState.delete(id);
    if (!(await OPDB.getMeta('picks', [])).length) pickController?.abort();
    changed();
  }

  function runPicks() {
    if (picking) return picking;
    pickController = new AbortController();
    const { signal } = pickController;
    picking = (async () => {
      while (!signal.aborted) {
        const pending = await OPDB.getMeta('picks', []);
        if (!pending.length) break;
        let states;
        try {
          const r = await get('api/episodes/prepare', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: pending }), signal,
          });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          states = (await r.json()).states;
        } catch (e) {
          if (!signal.aborted && isLost(e)) for (const id of pending) pickState.set(id, { state: 'waiting' });
          break; // offline or stopped: carries on with a connection, or next time
        }
        let waitingOnServer = false, gone = false;
        for (const id of pending) {
          if (signal.aborted) break;
          if (!(await OPDB.getMeta('picks', [])).includes(id)) continue; // cancelled meanwhile
          const st = states[id] || { state: 'unknown' };
          if (st.state === 'preparing') {
            pickState.set(id, { state: 'preparing', position: st.position });
            waitingOnServer = true;
            continue;
          }
          if (st.state !== 'ready') {
            pickState.set(id, { state: 'failed', error: st.error || t('not available any more') });
            await setPicks((p) => p.filter((x) => x !== id));
            changed();
            continue;
          }
          report(await OPDB.addArticles([st.article]));
          await OPDB.updateArticle(id, { picked: true, media: st.article.media, later: false, ...KEEP_AGAIN }); // kept until removed by hand
          const a = await OPDB.getArticle(id);
          pickState.set(id, { state: 'downloading', bytes: 0, size: mediaSize(a, await OPDB.getSettings()) });
          changed();
          try {
            if (hasCache && a.media && !(await isMediaCached(a))) {
              await downloadMedia(a, (bytes, size) => { pickState.set(id, { state: 'downloading', bytes, size }); changed(); }, signal);
            }
            pickState.delete(id);
            await setPicks((p) => p.filter((x) => x !== id));
          } catch (e) {
            if (signal.aborted) break;
            if (isLost(e)) {
              for (const x of await OPDB.getMeta('picks', [])) pickState.set(x, { state: 'waiting' });
              gone = true;
              break;
            }
            pickState.set(id, { state: 'failed', error: e.message });
            await setPicks((p) => p.filter((x) => x !== id));
          }
          changed();
        }
        changed();
        if (gone) break;
        if (waitingOnServer) { try { await sleep(5000, signal); } catch { break; } }
      }
    })().finally(() => { picking = null; pickController = null; changed(); });
    return picking;
  }

  /** There's a connection again, or another one: go on with the episodes that waited. */
  async function resumePicks() {
    await picking; // still finding out that the last one is gone
    if (navigator.onLine) runPicks();
  }

  /** Take an episode off the device (and out of the picks). */
  async function removeEpisode(id) {
    await unpick([id]);
    await OPDB.deleteWhere((a) => a.id === id);
    await collectGarbage();
    changed();
  }

  async function clearFiles() {
    if (!hasCache) return;
    for (const name of [IMAGE_CACHE, MEDIA_CACHE]) {
      // One by one: a cache dropped whole keeps its space until the browser is restarted.
      const cache = await caches.open(name);
      await mapLimit(await cache.keys(), 16, (req) => cache.delete(req));
      await caches.delete(name);
    }
  }

  self.OPSync = {
    run, device, due, inBackground, prune, measureSoon, deleteFinished, KEEP_AGAIN, removeSite, quality, withQuality, imageUrl, mediaSize, cachedMediaBytes, collectGarbage, clearFiles, connection, imagesOf, imagesHere,
    isMediaCached, pendingMedia, downloadMedia, vote, votes, sendVotes, setRead, sendReads, setStarred, sendStars, sendSites, restorable, restoreStars, sendMine, recommended, refreshRecommended,
    episodes, pick, unpick, runPicks, resumePicks, set patience(ms) { patience = ms; }, removeEpisode, pickState, get picking() { return !!picking; },
    IMAGE_CACHE, MEDIA_CACHE, hasCache, get running() { return !!running; }, stop,
  };
})();
