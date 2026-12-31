/* OfflinePress service worker: offline app shell, image and media cache. */
importScripts('js/db.js', 'js/sync.js');

// The app can live under a sub-path (e.g. /news/); everything is relative to it.
const BASE = new URL('./', self.location).pathname;

// The same version as APP_VERSION in js/app.js, written out here: the browser only
// sees an update when this file changes. Activation deletes this app's older shell caches.
const SHELL_CACHE = 'op-shell-v0.70.1';
// The beta app's shell cache has a name of its own (see OP_NS in js/db.js), so
// neither app deletes the other's.
const SHELL_PREFIX = 'op-shell' + self.OP_NS + '-v';
const SHELL_NAME = SHELL_CACHE.replace('op-shell-v', SHELL_PREFIX);
const SHELL = [
  './', 'index.html', 'styles.css', 'js/i18n.js', 'js/db.js', 'js/sync.js', 'js/app.js',
  'manifest.webmanifest', 'changelog.json', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_NAME).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(SHELL_PREFIX) && key !== SHELL_NAME) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// "Sync automatically", with the app closed: browsers that can (Chrome, once it's installed) say when.
self.addEventListener('periodicsync', (e) => { if (e.tag === 'op-sync') e.waitUntil(OPSync.inBackground()); });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith(BASE + 'api/')) return; // always network
  if (url.pathname.startsWith(BASE + 'auth/')) return; // the sign-in link's page, from the server, never the app shell

  if (url.pathname.startsWith(BASE + 'media/')) {
    if (url.search) return; // a download asking for a given quality: straight to the network
    e.respondWith(mediaFromCache(e.request));
    return;
  }
  if (url.pathname.startsWith(BASE + 'img/')) {
    if (url.search) return; // sync asking for a given quality: straight to the network
    e.respondWith(imageFirst(e.request));
    return;
  }
  if (url.pathname.startsWith(BASE + 'logo/')) { e.respondWith(logoFirst(e.request, url)); return; }
  // A shared article (a/<id>/<slug>, or an older s/<slug>) is its own page, from the
  // server. Offline, open it in the app instead, which may have it.
  const shared = url.pathname.slice(BASE.length).match(/^(?:a\/([a-f0-9]{24})(?:\/[a-z0-9-]*)?\/?|s\/([a-z0-9-]+))$/);
  if (shared) {
    e.respondWith(fetch(e.request).catch(async () => {
      const key = shared[1] || shared[2];
      const a = (await OPDB.listArticles()).find((x) => x.id === key || x.slug === key);
      return Response.redirect(BASE + (a ? '#/a/' + a.id : ''), 302);
    }));
    return;
  }
  if (e.request.mode === 'navigate') { e.respondWith(startFile('index.html', startLoad(e))); return; }
  const file = url.pathname.slice(BASE.length);
  if (START.includes(file) && start && Date.now() - start.at < 30e3) { e.respondWith(startFile(file, start)); return; }
  e.respondWith(networkFirst(e.request, e));
});

async function imageFirst(req) {
  const cache = await caches.open(OPSync.IMAGE_CACHE);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(OPSync.imageUrl(req.url, await OPDB.getSettings()));
    if (res.ok) cache.put(req.url, res.clone());
    return res;
  } catch {
    return Response.error(); // a lost connection, not the server's answer: a sync asks for it again
  }
}

/** A source's icon: kept on the device; its address changes with it, and the old one goes. */
async function logoFirst(req, url) {
  const cache = await caches.open('op-logos' + self.OP_NS);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) {
      const copy = res.clone();
      await cache.delete(url.origin + url.pathname, { ignoreSearch: true });
      await cache.put(req.url, copy);
    }
    return res;
  } catch { // offline: an older one, if any
    return (await cache.match(req.url, { ignoreSearch: true })) || new Response('', { status: 504 });
  }
}

/**
 * Video/audio: serve downloaded files from the cache, answering the Range
 * requests players make (seeking) by slicing the cached file. Not-yet-downloaded
 * files stream from the network untouched.
 */
async function mediaFromCache(req) {
  const cache = await caches.open(OPSync.MEDIA_CACHE);
  const hit = await cache.match(req.url);
  if (!hit) {
    // Not downloaded: stream it, in the small version in data saver mode.
    const settings = await OPDB.getSettings();
    if (OPSync.quality(settings) === 'high') return fetch(req);
    return fetch(OPSync.withQuality(req.url, settings), { headers: req.headers });
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!range) return hit;
  const blob = await hit.blob();
  const size = blob.size;
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2] || 0));
  let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'content-type': hit.headers.get('content-type') || blob.type || 'video/mp4',
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
    },
  });
}

/**
 * Opening the app: the files its first screen needs are asked for together. All of
 * them here within START_WAIT_MS: the new ones are used, so a deploy shows up on the
 * next open. Otherwise all come from the cache (never some of each), and the new ones
 * are kept for next time. The splash screen shows meanwhile: 1 second at most.
 */
const START = ['index.html', 'styles.css', 'js/db.js', 'js/i18n.js', 'js/sync.js', 'js/app.js'];
const START_WAIT_MS = 800; // the rest of the second is for drawing
let start = null; // the opening under way: { at, all, fresh, saved, stop }
let saving = Promise.resolve(); // new files being kept: never while a set is read
function startLoad(event) {
  start?.stop.abort(); // an earlier one still waiting would hold up this one's connections
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30e3);
  const all = Promise.all(START.map(async (f) => {
    const res = await fetch(f, { cache: 'no-cache', signal: stop.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    // Read to the end: a connection can stall halfway through a file too.
    return [f, new Response(await res.blob(), { headers: res.headers })];
  })).then((list) => new Map(list));
  const fresh = Promise.race([all.catch(() => null), new Promise((r) => setTimeout(r, START_WAIT_MS, null))]);
  // The saved set, taken as a whole now: the new files may be kept while this one is in use.
  const saved = saving.then(async () => {
    const cache = await caches.open(SHELL_NAME);
    return new Map(await Promise.all(START.map(async (f) => [f, await cache.match(f)])));
  });
  saving = Promise.all([all, saved]).then(async ([files]) => {
    const cache = await caches.open(SHELL_NAME);
    await Promise.all([...files].map(([f, res]) => cache.put(f, res.clone())));
  }).catch(() => {});
  event.waitUntil(saving);
  start = { at: Date.now(), all, fresh, saved, stop };
  return start;
}
async function startFile(file, load) {
  const files = await load.fresh;
  if (files) return files.get(file).clone();
  const hit = (await load.saved).get(file);
  if (hit) return hit.clone();
  try { return (await load.all).get(file).clone(); } catch { return new Response('Offline', { status: 503 }); }
}

/** The app's other files: network first, the cache after SHELL_TIMEOUT_MS or offline. */
const SHELL_TIMEOUT_MS = 3000;
async function networkFirst(req, event) {
  const cache = await caches.open(SHELL_NAME);
  const net = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => {});
  try {
    const res = await Promise.race([net, new Promise((r) => setTimeout(r, SHELL_TIMEOUT_MS, null))]);
    if (res) return res;
  } catch { /* offline */ }
  const hit = await cache.match(req);
  if (hit) { event.waitUntil(net.catch(() => {})); return hit; }
  try { return await net; } catch { return new Response('Offline', { status: 503 }); }
}

