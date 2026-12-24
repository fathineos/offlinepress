/* OfflinePress UI. Storage and sync live in db.js / sync.js (globals OPDB, OPSync). */

const $view = document.getElementById('view');
const $status = document.getElementById('status');
const $syncBtn = document.getElementById('sync-btn');
const $markAllBtn = document.getElementById('mark-all-btn');

const APP_VERSION = '18'; // keep in step with SHELL_CACHE in sw.js
const WORDS_PER_MIN = 220;

let settings = await OPDB.getSettings();
let catalog = await OPDB.getMeta('catalog', []);
let progress = null;

/* ---------- helpers ---------- */

/** Tiny element builder. Text is always set as text, never parsed as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

const site = (id) => catalog.find((s) => s.id === id);
const siteName = (id) => site(id)?.name || id;
const siteShort = (id) => site(id)?.short || siteName(id);
const siteLang = (id) => site(id)?.lang || null;
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function ago(ts) {
  const s = (ts - Date.now()) / 1000;
  const units = [['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, n] of units) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return 'just now';
}

function dayLabel(ts) {
  const d = new Date(ts), today = new Date();
  const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400e3);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

const mb = (b) => `${Math.round((b || 0) / 1048576)} MB`;

function clock(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

/** "▶ 1:06:17" for video/audio, "4 min" for text. */
const lengthLabel = (a) => (a.media ? `${a.media.type.startsWith('video') ? '▶' : '♪'} ${clock(a.media.duration)}` : `${readMins(a)} min`);

const readMins = (a) => Math.max(1, Math.round((a.wordCount || 0) / WORDS_PER_MIN));

/** A short message at the bottom; `action` adds a button such as Undo. */
function toast(msg, ms = 3000, action) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, msg,
    action ? h('button', { class: 'toast-action', type: 'button', onclick: () => { t.remove(); action.run(); } }, action.label) : null);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

const TICK = 'M5 12.5l4.5 4.5L19 7.5';

/** Hide images that aren't cached while offline instead of showing a broken icon. */
function hideBroken(root) {
  for (const img of root.querySelectorAll('img')) {
    img.addEventListener('error', () => { (img.closest('figure') || img).hidden = true; }, { once: true });
  }
}

function applyAppearance() {
  document.documentElement.style.setProperty('--fs', settings.fontScale);
  if (settings.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
}

/* ---------- status line ---------- */

async function renderStatus() {
  $status.classList.toggle('offline', !navigator.onLine && !progress);
  $syncBtn.classList.toggle('spinning', !!progress);
  if (!progress) $syncBtn.classList.remove('stopping');
  const tip = progress ? 'Stop sync' : 'Sync now';
  $syncBtn.setAttribute('aria-label', tip);
  $syncBtn.title = tip;
  if (progress) {
    let pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    let label = `Syncing ${siteName(progress.site)}…`;
    if (progress.phase === 'images') label = `Saving images ${progress.done}/${progress.total}`;
    if (progress.phase === 'media') {
      pct = progress.size ? Math.min(100, Math.round((progress.bytes / progress.size) * 100)) : 0;
      label = `Downloading ${progress.done + 1}/${progress.total} · ${mb(progress.bytes)}${progress.size ? ' of ' + mb(progress.size) : ''}`;
    }
    // Built once per sync and updated in place (no flicker while it counts).
    if (!$status.querySelector('.progress-label')) {
      $status.replaceChildren(
        h('div', { class: 'progress-row' }, h('span', { class: 'progress-label' })),
        h('div', { class: 'bar-progress' }, h('i', {})));
    }
    $status.querySelector('.progress-label').textContent = label;
    $status.querySelector('.bar-progress i').style.width = (progress.phase === 'articles' ? Math.max(5, pct) : pct) + '%';
    return;
  }
  $status.replaceChildren();
  const last = await OPDB.getMeta('lastSync', null);
  const parts = [];
  if (!navigator.onLine) parts.push('Offline — reading saved articles');
  if (last) parts.push(`Synced ${ago(last.at)}`);
  else if (navigator.onLine && settings.sites.length) parts.push('Not synced yet');
  $status.textContent = parts.join(' · ');
}

/* ---------- sync ---------- */

async function sync({ manual = false } = {}) {
  if (OPSync.running) return;
  if (!navigator.onLine) { if (manual) toast('You are offline. Saved articles are still readable.'); return; }
  if (!settings.sites.length) { if (manual) location.hash = '#/sites'; return; }
  try {
    progress = { phase: 'articles', done: 0, total: settings.sites.length, site: settings.sites[0] };
    renderStatus();
    let queued = false;
    const r = await OPSync.run({
      onProgress: (p) => {
        progress = p;
        if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; if (progress) renderStatus(); }); }
      },
    });
    catalog = await OPDB.getMeta('catalog', catalog);
    settings = await OPDB.getSettings(); // sync may have turned off sites the server dropped
    if (r.stopped) {
      toast(r.added ? `Sync stopped · ${r.added} new article${r.added === 1 ? '' : 's'} kept` : 'Sync stopped');
      return;
    }
    const bits = [];
    if (r.added) bits.push(`${r.added} new article${r.added === 1 ? '' : 's'}`);
    if (r.media) bits.push(`${r.media} video${r.media === 1 ? '' : 's'}`);
    if (manual || bits.length) toast(bits.length ? `${bits.join(' and ')} saved for offline` : 'Already up to date');
    if (r.mediaSkipped) setTimeout(() => toast(`${r.mediaSkipped} video${r.mediaSkipped === 1 ? '' : 's'} will download on Wi-Fi`), 3200);
    if (r.errors.length) console.warn('sync errors', r.errors);
    if (r.mediaErrors?.length) setTimeout(() => toast('Video download failed: ' + r.mediaErrors[0], 6000), 3200);
  } catch (e) {
    toast('Sync failed: ' + e.message);
  } finally {
    progress = null;
    renderStatus();
    if (route().name !== 'article') render();
  }
}

// Syncing only ever starts from a button: nothing downloads behind your back.
// The same button stops a running sync.
$syncBtn.addEventListener('click', () => {
  if (OPSync.running) { $syncBtn.classList.add('stopping'); OPSync.stop(); }
  else sync({ manual: true });
});
window.addEventListener('online', renderStatus);
window.addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderStatus(); });

/* ---------- routing ---------- */

function route() {
  const hash = location.hash.slice(1) || '/';
  let m;
  if ((m = hash.match(/^\/a\/([\w-]+)$/))) return { name: 'article', id: m[1] };
  if (hash === '/sites') return { name: 'sites' };
  return { name: 'home' };
}

let lastRoute = null;
async function render() {
  const r = route();
  if (lastRoute === 'home' && r.name !== 'home') sessionStorage.setItem('scroll', String(scrollY));
  document.getElementById('sites-btn').classList.toggle('on', r.name === 'sites');
  $markAllBtn.hidden = r.name !== 'home'; // ✓✓ only makes sense on the list
  if (r.name === 'article') await renderArticle(r.id);
  else if (r.name === 'sites') await renderSites();
  else await renderHome(lastRoute === 'article');
  lastRoute = r.name;
}
window.addEventListener('hashchange', render);

/* ---------- home: article list ---------- */

const getFilter = () => sessionStorage.getItem('filter') || 'all';

const KINDS = [['news', 'News'], ['podcast', 'Podcasts'], ['video', 'Video']];
/** 'news', 'podcast' or 'video' (older catalogs don't say: guess from the article). */
const siteKind = (id) => catalog.find((s) => s.id === id)?.kind || 'news';
const articleKind = (a) => a.media ? (a.media.type.startsWith('video') ? 'video' : 'podcast') : siteKind(a.siteId);

function applyFilter(list, f) {
  if (f === 'unread') return list.filter((a) => !a.read);
  if (f === 'saved') return list.filter((a) => a.starred);
  if (f === 'all') return list;
  if (f.startsWith('kind:')) return list.filter((a) => articleKind(a) === f.slice(5));
  return list.filter((a) => a.siteId === f);
}

async function renderHome(restoreScroll) {
  const all = await OPDB.listArticles();
  const filter = getFilter();

  if (!settings.sites.length && !all.length) {
    $markAllBtn.disabled = true;
    $view.replaceChildren(h('div', { class: 'empty' },
      h('h2', {}, 'Your newsstand is empty'),
      h('p', {}, 'Pick the sites you want to read. Their articles are saved on this device so you can read them without a connection.'),
      h('a', { class: 'btn', href: '#/sites' }, 'Choose sites')));
    return;
  }

  const kindOrder = (id) => KINDS.findIndex(([k]) => k === siteKind(id));
  const sitesWithArticles = [...new Set(all.map((a) => a.siteId))].sort((x, y) => kindOrder(x) - kindOrder(y));
  const kindsPresent = KINDS.filter(([k]) => all.some((a) => articleKind(a) === k));
  // Each chip's number is recomputed from `all` whenever something is marked
  // read or unread, so counts change as soon as you tap.
  const counters = [];
  const chip = (id, label, count) => {
    const small = h('small', {});
    counters.push(() => { const n = count(); small.textContent = n == null || n === 0 && id !== 'all' && id !== 'unread' ? '' : n; });
    return h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(filter === id),
      onclick: () => { sessionStorage.setItem('filter', id); scrollTo(0, 0); render(); },
    }, label, small);
  };
  const unreadOf = (pred) => () => all.filter((a) => !a.read && pred(a)).length;

  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Filter' },
    chip('all', 'All', () => all.length),
    chip('unread', 'Unread', unreadOf(() => true)),
    all.some((a) => a.starred) ? chip('saved', '★ Saved', () => null) : null,
    kindsPresent.length > 1 ? kindsPresent.map(([k, label]) => chip('kind:' + k, label, unreadOf((a) => articleKind(a) === k))) : null,
    sitesWithArticles.map((id) => chip(id, h('span', { lang: siteLang(id) }, siteShort(id)), unreadOf((a) => a.siteId === id))));

  const shown = applyFilter(all, filter);
  const rows = new Map(); // article id -> { li, tick }

  /** Show an article's read state on its row, and refresh every count. */
  const paint = (a) => {
    const row = rows.get(a.id);
    if (row) {
      row.li.classList.toggle('read', !!a.read);
      row.tick.setAttribute('aria-pressed', String(!!a.read));
      row.tick.setAttribute('aria-label', a.read ? 'Mark as unread' : 'Mark as read');
      row.tick.title = a.read ? 'Mark as unread' : 'Mark as read';
    }
  };
  const refresh = () => {
    counters.forEach((f) => f());
    markAll.disabled = !shown.some((a) => !a.read);
  };
  const setRead = async (list, read) => {
    for (const a of list) { a.read = read; paint(a); }
    refresh();
    await OPDB.setRead(list.map((a) => a.id), read);
  };

  // ✓✓ (top bar) marks everything in the current filter read, with Undo.
  const markAll = $markAllBtn;
  markAll.onclick = async () => {
    const changed = shown.filter((a) => !a.read);
    if (!changed.length) return;
    await setRead(changed, true);
    toast(`Marked ${changed.length} as read`, 6000, { label: 'Undo', run: () => setRead(changed, false) });
  };

  const list = h('ul', { class: 'list' });
  let day = null;
  for (const a of shown) {
    const d = dayLabel(a.publishedAt);
    if (d !== day) { day = d; list.append(h('li', { class: 'day' }, d)); }
    // ✓ toggles read/unread without opening the item.
    const tick = h('button', {
      class: 'tick', type: 'button', onclick: () => setRead([a], !a.read),
    }, svg(TICK));
    const li = h('li', { class: 'item' + (a.image ? '' : ' noimg') },
      h('a', { href: `#/a/${a.id}` },
        h('div', {},
          h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), h('span', {}, ago(a.publishedAt)), h('span', {}, `· ${lengthLabel(a)}`), a.starred ? h('span', {}, '★') : null),
          h('h2', { lang: a.lang }, a.title),
          a.excerpt ? h('p', { lang: a.lang }, a.excerpt) : null),
        a.image ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async' }) : null),
      tick);
    rows.set(a.id, { li, tick });
    paint(a);
    list.append(li);
  }

  const body = shown.length ? list : h('div', { class: 'empty' },
    h('h2', {}, all.length ? 'Nothing here' : 'No articles yet'),
    h('p', {}, all.length ? 'Try another filter.' : navigator.onLine ? 'Tap sync to download articles from your sites.' : 'Connect to the internet once to download articles.'),
    !all.length && navigator.onLine ? h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, 'Sync now') : null);

  refresh();
  $view.replaceChildren(chips, body);
  hideBroken(list);
  if (restoreScroll) scrollTo(0, Number(sessionStorage.getItem('scroll') || 0));
}

/* ---------- reader ---------- */

async function renderArticle(id) {
  const a = await OPDB.getArticle(id);
  if (!a) { $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Article not found'), h('a', { class: 'btn', href: '#/' }, 'Back'))); return; }
  if (!a.read) OPDB.updateArticle(id, { read: true });

  const starBtn = h('button', {
    class: 'icon-btn' + (a.starred ? ' on' : ''), type: 'button', 'aria-pressed': String(!!a.starred),
    'aria-label': 'Keep this article', title: 'Keep (never auto-delete)',
    onclick: async () => {
      a.starred = !a.starred;
      await OPDB.updateArticle(id, { starred: a.starred });
      starBtn.classList.toggle('on', a.starred);
      starBtn.setAttribute('aria-pressed', String(a.starred));
      toast(a.starred ? 'Kept — it won’t be removed automatically' : 'No longer kept');
    },
  }, svg('M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z'));

  // ✓: opening marks it read; tap to mark it unread again (and back).
  a.read = true;
  const readBtn = h('button', {
    class: 'icon-btn on-tick', type: 'button',
    onclick: async () => {
      a.read = !a.read;
      paintRead();
      toast(a.read ? 'Marked as read' : 'Marked as unread');
      await OPDB.updateArticle(id, { read: a.read });
    },
  }, svg(TICK));
  const paintRead = () => {
    readBtn.setAttribute('aria-pressed', String(a.read));
    readBtn.setAttribute('aria-label', a.read ? 'Mark as unread' : 'Mark as read');
    readBtn.title = a.read ? 'Read · tap to mark unread' : 'Unread · tap to mark read';
  };
  paintRead();

  const font = (d) => async () => {
    settings = await OPDB.saveSettings({ fontScale: Math.min(1.6, Math.max(0.8, +(settings.fontScale + d).toFixed(2))) });
    applyAppearance();
  };

  const content = h('div', { class: 'content', lang: a.lang || null });
  content.innerHTML = a.content; // sanitised on the server; CSP blocks any script
  const showLead = a.image && !a.media && !a.content.includes(a.image);
  const player = a.media ? mediaPlayer(a) : null;

  // Next unread article in the current filter.
  const list = applyFilter(await OPDB.listArticles(), getFilter());
  const next = list.slice(list.findIndex((x) => x.id === id) + 1).find((x) => !x.read);

  $view.replaceChildren(h('article', { class: 'reader' },
    h('div', { class: 'reader-tools' },
      h('a', { class: 'icon-btn', href: '#/', 'aria-label': 'Back to list', title: 'Back' }, svg('M15 5l-7 7 7 7')),
      h('div', { class: 'group' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Smaller text', onclick: font(-0.1) }, 'A−'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Larger text', onclick: font(0.1) }, 'A+'),
        readBtn,
        starBtn)),
    h('div', { class: 'kicker', lang: siteLang(a.siteId) }, siteName(a.siteId)),
    h('h1', { lang: a.lang || null }, a.title),
    h('div', { class: 'byline' }, [a.byline, new Date(a.publishedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), a.media ? lengthLabel(a) : `${readMins(a)} min read`].filter(Boolean).join(' · ')),
    showLead ? h('img', { class: 'lead', src: a.image, alt: '' }) : null,
    player,
    a.media ? offlineStatus(a) : null,
    content,
    h('div', { class: 'reader-foot' },
      h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗'),
      next ? h('a', { class: 'btn', href: `#/a/${next.id}` }, 'Next unread →') : h('a', { class: 'btn secondary', href: '#/' }, 'Back to list'))));
  hideBroken($view);
  scrollTo(0, 0);
}

/** "Saved for offline" line under the player, or a Download button. */
function offlineStatus(a) {
  const box = h('div', { class: 'offline-status' });
  const show = async () => {
    const size = mb(OPSync.mediaSize(a, settings));
    if (!OPSync.hasCache) {
      box.replaceChildren('Videos and podcasts can only be saved for offline when the app is opened over HTTPS.');
      return;
    }
    const saved = await OPSync.cachedMediaBytes(a);
    if (saved) {
      box.className = 'offline-status ok';
      box.replaceChildren(`✓ Saved on this device (${mb(saved)}) — plays without internet`);
      return;
    }
    box.className = 'offline-status';
    const btn = h('button', { class: 'btn', type: 'button' }, `Download for offline (${size})`);
    btn.addEventListener('click', async () => {
      if (!navigator.onLine) { toast('Connect to the internet to download'); return; }
      btn.disabled = true;
      try {
        await OPSync.downloadMedia(a, (bytes, total) => { btn.textContent = `Downloading… ${mb(bytes)} of ${total ? mb(total) : size}`; });
        toast('Saved — it now plays offline');
      } catch (e) {
        toast('Download failed: ' + e.message, 6000);
      }
      show();
    });
    box.replaceChildren(h('span', {}, 'Not saved on this device yet — needs internet to play. '), btn);
  };
  show();
  return box;
}

/** Video/audio element that resumes where you stopped. */
function mediaPlayer(a) {
  const isVideo = a.media.type.startsWith('video');
  const el = h(isVideo ? 'video' : 'audio', {
    class: 'player', controls: true, preload: 'metadata', playsinline: true,
    src: a.media.url, poster: isVideo ? a.image : null,
  });
  let saved = 0;
  const save = () => {
    const pos = el.currentTime;
    if (Math.abs(pos - saved) < 5 && !el.paused && !el.ended) return;
    saved = pos;
    OPDB.updateArticle(a.id, { position: el.ended ? 0 : pos });
  };
  el.addEventListener('loadedmetadata', () => { if (a.position > 5 && a.position < el.duration - 10) el.currentTime = a.position; }, { once: true });
  el.addEventListener('timeupdate', save);
  el.addEventListener('pause', save);
  el.addEventListener('ended', save);
  return el;
}

function svg(d) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

/* ---------- sites & settings ---------- */

async function renderSites() {
  if (navigator.onLine) {
    try {
      const r = await fetch('api/sites', { cache: 'no-store' });
      if (r.ok) { catalog = (await r.json()).sites; await OPDB.setMeta('catalog', catalog); }
    } catch { /* use cached catalog */ }
  }
  const all = await OPDB.listArticles();
  const localCount = (id) => all.filter((a) => a.siteId === id).length;

  // "Synced 2 of 5 episodes": on this device / on the server (articles for news sites).
  const counts = (s) => {
    const server = s.articles ?? 0;
    const unit = (s.kind || 'news') === 'news' ? (server === 1 ? 'article' : 'articles') : (server === 1 ? 'episode' : 'episodes');
    return `Synced ${localCount(s.id)} of ${server} ${unit}`;
  };
  const siteRow = (s) => {
    const checked = settings.sites.includes(s.id);
    const sub = s.lastError ? h('small', { class: 'err' }, 'Server could not fetch this site recently')
      : h('small', {}, new URL(s.url).hostname.replace(/^www\./, ''), h('br'), counts(s));
    return h('label', { class: 'row' },
      h('span', { class: 'label' }, h('span', { lang: s.lang }, s.name), sub),
      h('input', { type: 'checkbox', class: 'switch', checked, onchange: (e) => toggleSite(s.id, e.target.checked) }));
  };
  const SECTIONS = {
    news: ['News', 'Articles from the sites you turn on are downloaded to this device with their images.'],
    podcast: ['Podcasts', 'The latest episodes are downloaded so you can listen offline.'],
    video: ['Video', 'The latest videos from these YouTube channels are downloaded so you can watch offline.'],
  };
  const siteSections = catalog.length
    ? KINDS.map(([k]) => [k, catalog.filter((s) => (s.kind || 'news') === k)]).filter(([, list]) => list.length).flatMap(([k, list]) => [
      h('h2', { class: 'section-title' }, SECTIONS[k][0]),
      h('p', { class: 'hint' }, SECTIONS[k][1]),
      h('div', { class: 'panel' }, list.map(siteRow)),
    ])
    : [h('h2', { class: 'section-title' }, 'Sites'),
      h('div', { class: 'panel' }, h('div', { class: 'row' }, h('span', { class: 'label' }, navigator.onLine ? 'Could not load the site list.' : 'Connect once to load the list of sites.')))];

  const toggle = (key, label, hint) => h('label', { class: 'row' },
    h('span', { class: 'label' }, label, hint ? h('small', {}, hint) : null),
    h('input', { type: 'checkbox', class: 'switch', checked: settings[key], onchange: async (e) => { settings = await OPDB.saveSettings({ [key]: e.target.checked }); } }));

  const select = (key, label, options, after) => h('label', { class: 'row' },
    h('span', { class: 'label' }, label),
    h('select', { onchange: async (e) => { settings = await OPDB.saveSettings({ [key]: isNaN(e.target.value) ? e.target.value : Number(e.target.value) }); after?.(); } },
      options.map(([v, t]) => h('option', { value: v, selected: String(settings[key]) === String(v) }, t))));

  let usage = '';
  if (navigator.storage?.estimate) {
    const { usage: u = 0 } = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted?.();
    usage = `${(u / 1048576).toFixed(1)} MB used on this device${persisted ? ' · protected from automatic cleanup' : ''}`;
  }

  const conn = OPSync.connection();
  $view.replaceChildren(
    isSecureContext ? '' : h('div', { class: 'notice' },
      h('strong', {}, 'Limited offline mode. '),
      'This page is open over plain HTTP, so the browser won’t let it install as an app or keep images offline. ',
      'Article text is still saved. Open it over HTTPS for full offline reading.'),
    ...siteSections,

    h('h2', { class: 'section-title' }, 'Syncing'),
    h('div', { class: 'panel' },
      toggle('downloadMedia', 'Download videos and podcasts', 'Per hour of video: about 100 MB on high quality, 70 on medium, 35 on low. With “Only on Wi-Fi”, they wait for Wi-Fi even when you sync by hand'),
      h('label', { class: 'row' },
        h('span', { class: 'label' }, 'Download quality',
          h('small', {}, 'For images, videos and podcasts. Lower uses less data and storage. Applies to what downloads from now on')),
        h('select', { onchange: async (e) => { settings = await OPDB.saveSettings({ quality: e.target.value }); } },
          [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']].map(([v, t]) => h('option', { value: v, selected: OPSync.quality(settings) === v }, t)))),
      toggle('wifiOnly', 'Only on Wi-Fi', conn === 'unknown' ? 'This browser can’t tell Wi-Fi from mobile data, so this can’t be enforced here' : `Now: ${conn}`),
      select('keepDays', 'Keep news for', [[2, '2 days'], [3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']], () => OPSync.prune(settings)),
      select('keepEpisodes', 'Keep podcast and video episodes', [[1, 'Latest only'], [2, 'Latest 2'], [3, 'Latest 3'], [5, 'Latest 5']], async () => {
        // Fewer: free the space now. More: fetch the older ones.
        const n = await OPSync.prune(settings);
        await OPSync.collectGarbage();
        toast(n ? `Removed ${n} older episode${n === 1 ? '' : 's'}` : 'Press sync to download the older episodes');
      })),

    h('h2', { class: 'section-title' }, 'Reading'),
    h('div', { class: 'panel' },
      select('theme', 'Theme', [['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], applyAppearance),
      select('fontScale', 'Text size', [[0.9, 'Small'], [1, 'Normal'], [1.15, 'Large'], [1.3, 'Extra large']], applyAppearance)),

    h('h2', { class: 'section-title' }, 'Storage'),
    h('p', { class: 'hint' }, `App version ${APP_VERSION}`),
    h('p', { class: 'hint' }, usage),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, 'Sync now'),
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (!confirm('Delete all downloaded articles, images and videos from this device? Your site choices are kept.')) return;
          await OPDB.clearAll();
          await OPSync.clearFiles();
          toast('Offline data deleted');
          render();
        },
      }, 'Delete offline data')));
}

async function toggleSite(id, on) {
  const sites = on ? [...new Set([...settings.sites, id])] : settings.sites.filter((s) => s !== id);
  settings = await OPDB.saveSettings({ sites });
  if (on) {
    // Ask the browser not to evict our data under storage pressure.
    navigator.storage?.persist?.();
    clearTimeout(toggleSite.t);
    toggleSite.t = setTimeout(() => toast('Press sync to download'), 800); // once while ticking several sites
  } else {
    const n = await OPSync.removeSite(id);
    if (n) toast(`Removed ${n} article${n === 1 ? '' : 's'} from ${siteName(id)}`);
  }
}

/* ---------- service worker & background sync ---------- */


if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    // Older versions registered background sync: take it back.
    .then((reg) => { reg.update().catch(() => {}); reg.periodicSync?.unregister('op-sync').catch(() => {}); });
  // A new version took over: reload into it, unless something is playing.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    const playing = [...document.querySelectorAll('video, audio')].some((m) => !m.paused);
    if (playing) { toast('OfflinePress was updated — it will apply next time you open it'); return; }
    reloading = true;
    location.reload();
  });
}

/* ---------- boot ---------- */

applyAppearance();
if (!catalog.length && navigator.onLine) {
  try { const r = await fetch('api/sites'); if (r.ok) { catalog = (await r.json()).sites; await OPDB.setMeta('catalog', catalog); } } catch {}
}
await render();
renderStatus();
setInterval(renderStatus, 60e3);
