/* OfflinePress UI. Storage and sync live in db.js / sync.js (globals OPDB, OPSync). */

const $view = document.getElementById('view');
const $status = document.getElementById('status');
const $syncBtn = document.getElementById('sync-btn');
const $markAllBtn = document.getElementById('mark-all-btn');

// Semantic version: minor for features (or anything that resets what's stored here), patch for fixes.
// Keep in step with SHELL_CACHE in sw.js and the top entry of changelog.json (npm run check-version).
const APP_VERSION = '0.74.0';
const WORDS_PER_MIN = 220;
const t = OPI18N.t; // the UI's text in the device's language (i18n.js); English when there is none
const QUALITY_LABEL = { high: 'high quality', medium: 'medium quality', low: 'low quality' };
const CONNECTION_LABEL = { wifi: 'Wi-Fi', cellular: 'mobile data', offline: 'offline' };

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
/**
 * Whether a source has anything on the server: articles, or listed episodes for a
 * podcast. Empty ones are hidden from the lists, unless turned on here (so they can
 * be turned off). An older catalog without counts shows everything.
 */
const available = (s) => s.articles == null || s.articles > 0 || s.listed > 0 || s.importing || settings.sites.includes(s.id);
/** A source's short description, written in its own language (as its articles are). */
const about = (s) => s?.description || null;
const regionNames = (() => { try { return new Intl.DisplayNames(OPI18N.locale ? [OPI18N.locale] : undefined, { type: 'region' }); } catch { return null; } })();
/** The source's country as a flag (🇬🇷), named in a tooltip; null when unknown. */
function flag(s) {
  const c = String(s?.country || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return null;
  const name = regionNames?.of(c) || c;
  return h('span', { class: 'flag', role: 'img', 'aria-label': name, title: name },
    String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65)));
}
const rtf = new Intl.RelativeTimeFormat(OPI18N.locale, { numeric: 'auto' });

function ago(ts) {
  const s = (ts - Date.now()) / 1000;
  const units = [['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, n] of units) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return t('just now');
}

function dayLabel(ts) {
  const d = new Date(ts), today = new Date();
  const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400e3);
  if (diff === 0) return t('Today');
  if (diff === 1) return t('Yesterday');
  return d.toLocaleDateString(OPI18N.locale, { weekday: 'long', day: 'numeric', month: 'long' });
}

const mb = (b) => { const m = (b || 0) / 1048576; return `${m > 0 && m < 10 ? m.toFixed(1) : Math.round(m)} MB`; };

function clock(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

/** "▶ 1:06:17" for video/audio, "4 min" for text. */
const lengthLabel = (a) => (a.media ? `${a.media.type.startsWith('video') ? '▶' : '♪'} ${clock(a.media.duration)}` : t('{n} min', { n: readMins(a) }));

const readMins = (a) => Math.max(1, Math.round((a.wordCount || 0) / WORDS_PER_MIN));

/** A short message, in a pop-up bar that goes by itself; `action` ({label, run}) adds a button such as Undo. */
function toast(msg, ms = 3000, action) {
  const bar = showNote('brief', msg, action && { label: action.label, onclick: action.run });
  setTimeout(() => bar.remove(), ms);
}
const dropToast = () => document.querySelector('.note-bar[data-kind=brief]')?.remove();

const TICK = 'M5 12.5l4.5 4.5L19 7.5';
const STAR = 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z';
// Line thumbs, drawn like the other icons: the hand, and the cuff beside it.
const THUMB_UP = 'M7.5 10.5l3.6-6.8a1.9 1.9 0 0 1 3.3 1.6l-1 4.2h5.2a2 2 0 0 1 2 2.4l-1.3 6.2a2 2 0 0 1-2 1.6H7.5zM3.5 10.5h4v9.2h-4z';
const THUMB_DOWN = 'M7.5 13.5l3.6 6.8a1.9 1.9 0 0 0 3.3-1.6l-1-4.2h5.2a2 2 0 0 0 2-2.4l-1.3-6.2a2 2 0 0 0-2-1.6H7.5zM3.5 13.5h4V4.3h-4z';
const SHARE = 'M12 14.5V3.5M7.5 8L12 3.5 16.5 8M6 11.5H5v8h14v-8h-1';

/**
 * Swipe a list row sideways: right calls onRight, left calls onLeft, once it has
 * moved far enough. Vertical drags scroll as usual, and a swipe never opens the link.
 */
function swipeable(li, el, { onLeft, onRight }) {
  const FAR = 72;
  let id = null, x0 = 0, y0 = 0, dx = 0, swiping = false, swiped = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = 0; swiping = swiped = false;
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!swiping) {
      if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { id = null; return; } // scrolling
      if (Math.abs(mx) < 10) return;
      swiping = swiped = true;
      el.setPointerCapture(id);
      li.classList.add('swiping');
    }
    // Follow the finger up to the threshold, then resist.
    dx = Math.sign(mx) * (Math.abs(mx) <= FAR ? Math.abs(mx) : FAR + (Math.abs(mx) - FAR) / 3);
    el.style.transform = `translateX(${dx}px)`;
    li.dataset.dir = dx > 0 ? 'right' : 'left';
    li.classList.toggle('armed', Math.abs(dx) >= FAR);
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!swiping) return;
    swiping = false;
    li.classList.remove('swiping', 'armed');
    el.style.transform = '';
    if (e.type === 'pointerup' && Math.abs(dx) >= FAR) (dx > 0 ? onRight : onLeft)();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('click', (e) => { if (swiped) { e.preventDefault(); swiped = false; } }, true);
}

/**
 * An article: a swipe to the left (by touch or pen) calls onLeft, to the right
 * onRight. As in the list, the article follows the finger and what the swipe does
 * shows behind it: ★ on the left (yellow; grey to unstar), ✓ on the right, in colour
 * once far enough. Not from the screen's edges (the phone's own back gesture), nor
 * on what scrolls sideways (a wide table) or plays (players, sliders).
 */
function swipeArticle(el, { onLeft, onRight, starred }) {
  const FAR = 90, EDGE = 28;
  let id = null, x0 = 0, y0 = 0, dx = 0, swiping = false, swiped = false;
  const bg = articleSwipeBg(el);
  const scrollsSideways = (n) => {
    for (; n && n !== el; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
    }
    return false;
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !e.isPrimary) return; // a mouse drag selects text
    if (e.clientX < EDGE || e.clientX > innerWidth - EDGE) return;
    if (e.target.closest('audio, video, input, select, textarea') || scrollsSideways(e.target)) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = 0; swiping = swiped = false;
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!swiping) {
      if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { id = null; return; } // scrolling
      if (Math.abs(mx) < 12) return;
      swiping = swiped = true;
      el.setPointerCapture(id);
      el.classList.add('swiping');
      bg.show();
      bg.classList.toggle('starred', !!starred());
    }
    // Follow the finger up to the threshold, then resist.
    dx = Math.sign(mx) * (Math.abs(mx) <= FAR ? Math.abs(mx) : FAR + (Math.abs(mx) - FAR) / 3);
    el.style.transform = `translateX(${dx}px)`;
    bg.dataset.dir = dx > 0 ? 'right' : 'left';
    bg.classList.toggle('armed', Math.abs(dx) >= FAR);
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!swiping) return;
    swiping = false;
    el.classList.remove('swiping');
    el.style.transform = '';
    const go = e.type === 'pointerup' && Math.abs(dx) >= FAR;
    setTimeout(() => bg.classList.remove('on', 'armed'), go ? 250 : 200); // once the article is back
    if (!go) return;
    if (dx < 0) { OPDB.setMeta('swipeHintArrow', 1); onLeft(); } // learned: no more hints
    else onRight();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('click', (e) => { if (swiped) { e.preventDefault(); e.stopPropagation(); swiped = false; } }, true);
}

/** What shows behind an article while it is swiped (fixed to the screen, under the article). */
function articleSwipeBg(el) {
  const bg = h('div', { class: 'reader-swipe-bg', 'aria-hidden': 'true' },
    h('span', { class: 'swipe-star' }, svg(STAR)), h('span', { class: 'swipe-read' }, svg(TICK)));
  el.before(bg);
  // Covers the screen, with its icons at the middle, but hidden above the article's top
  // edge (not behind the status line), when shown.
  bg.show = (...classes) => { bg.style.clipPath = `inset(${Math.max(0, el.getBoundingClientRect().top)}px 0 0 0)`; bg.classList.add('on', ...classes); };
  return bg;
}

/**
 * Show what swiping does, once, on the first article opened (or not at all if a
 * swipe left came first): the article slides left a little, showing the ✓ behind
 * it, then right, showing the ★, as when swiped. Stops at the first touch.
 */
async function swipeHint(reader) {
  const v = await OPDB.getMeta('swipeHintArrow', 0), shown = typeof v === 'number' ? v : 0; // true: an older text hint, doesn't count
  if (shown >= 1) return;
  await OPDB.setMeta('swipeHintArrow', shown + 1);
  const bg = reader.previousElementSibling; // from articleSwipeBg
  const said = h('div', { class: 'sr-only', role: 'status' }, t('Swipe left for the next unread article'));
  document.body.append(said);
  bg.show('hint');
  reader.classList.add('nudge');
  const done = () => {
    reader.classList.remove('nudge'); bg.classList.remove('on', 'hint'); said.remove();
    removeEventListener('pointerdown', done, true);
  };
  addEventListener('pointerdown', done, true);
  addEventListener('hashchange', done, { once: true });
  reader.addEventListener('animationend', done, { once: true });
}

/** Hide images that aren't cached while offline instead of showing a broken icon. */
function hideBroken(root) {
  for (const img of root.querySelectorAll('img')) {
    img.addEventListener('error', () => { (img.closest('figure') || img).hidden = true; }, { once: true });
  }
}

/** Which pictures may be shown without asking: all, or with "Download images" off those on this device. */
const imagesToShow = async () => (settings.downloadImages === false ? OPSync.imagesHere() : (url) => !!url);

/** An article's pictures: those that may not load by themselves wait for its "Load images" link. */
async function articlePictures() {
  const may = await imagesToShow(), waiting = [];
  const put = (el, attr, url) => { if (may(url)) el.setAttribute(attr, url); else if (url) waiting.push(() => el.setAttribute(attr, url)); };
  /** A picture; not seen until it has its address. */
  const image = (el, url) => {
    put(el, 'src', url);
    if (el.hasAttribute('src')) return el;
    const box = el.closest('figure') || el;
    box.hidden = true;
    waiting.push(() => { box.hidden = false; });
    return el;
  };
  return {
    lead: (url) => image(h('img', { class: 'lead', alt: '' }), url),
    poster: (el, url) => { put(el, 'poster', url); return el; },
    /** The text (sanitised on the server; CSP blocks any script), put together where nothing loads yet. */
    fill(el, html) {
      const text = document.createElement('template');
      text.innerHTML = html;
      for (const img of text.content.querySelectorAll('img[src]')) {
        const url = img.getAttribute('src');
        if (may(url)) continue;
        img.removeAttribute('src');
        image(img, url);
      }
      el.append(text.content);
    },
    /** Under the title; null when nothing waits. Call it last. */
    link: () => (waiting.length ? h('button', { class: 'linkbtn load-images', type: 'button', onclick: (e) => {
      if (!navigator.onLine) { toast(t('Connect to the internet to load them')); return; }
      e.target.remove();
      for (const show of waiting) show();
    } }, t('Load images')) : null),
  };
}

/** The admin area shown inside the Android app, which has its own header, language and theme:
 *  here only that page, with nothing that syncs, installs or counts as another device. */
const IN_APP = OPI18N.inApp;
if (IN_APP) {
  document.documentElement.classList.add('in-app');
  document.querySelector('base')?.setAttribute('href', location.pathname + location.search); // or a link to #/… would leave ?app out
}

function applyAppearance() {
  document.documentElement.style.setProperty('--fs', settings.fontScale);
  const theme = IN_APP?.get('theme') || settings.theme;
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

/* ---------- status line ---------- */

/** "Queued · you're next · starts in about 2 min (11:42)": another device is syncing. */
/** "a few seconds", "about 40 s", "about 3 min", "about 1 h 20 min": rounded so it doesn't jitter. */
function duration(s) {
  if (s < 10) return t('a few seconds');
  if (s < 60) return t('about {n} s', { n: Math.round(s / 10) * 10 });
  if (s < 3600) return t('about {n} min', { n: Math.max(1, Math.round(s / 60)) });
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 300) * 5;
  return m ? t('about {h} h {m} min', { h, m }) : t('about {h} h', { h });
}

function queueLabel({ position, wait, eta }) {
  const place = position <= 1 ? t('you’re next') : t('{pos} in line', { pos: OPI18N.ordinal(position) });
  const mins = Math.round(wait / 60);
  const when = wait < 45 ? t('starts in under a minute')
    : t('starts in about {n} min ({at})', { n: mins, at: new Date(Date.now() + wait * 1000).toLocaleTimeString(OPI18N.locale, { hour: '2-digit', minute: '2-digit' }) });
  return [t('Queued'), place, when, eta ? t('yours takes {time}', { time: duration(eta) }) : null].filter(Boolean).join(' · ');
}

async function renderStatus() {
  $status.classList.toggle('offline', !navigator.onLine && !progress);
  $status.classList.toggle('queued', progress?.phase === 'queued');
  $syncBtn.classList.toggle('spinning', !!progress);
  if (!progress) $syncBtn.classList.remove('stopping');
  const tip = progress ? t('Stop sync') : t('Sync now');
  $syncBtn.setAttribute('aria-label', tip);
  $syncBtn.title = tip;
  if (progress) {
    let pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    // What is downloading now, most useful part first (the line is cut short on narrow screens).
    const n = (x) => x.toLocaleString(OPI18N.locale);
    let label = progress.found
      ? t('New articles: {found} · checked {done}/{total} sources', { found: n(progress.found), done: progress.done, total: progress.total })
      : t.n(progress.total, 'Checking {n} source for new articles…', 'Checking {n} sources for new articles…');
    if (progress.phase === 'images') {
      label = [t('Downloading images {done}/{total}', { done: n(progress.done), total: n(progress.total) }),
        progress.bytes ? mb(progress.bytes) : null, progress.low ? t('low quality on mobile data') : null].filter(Boolean).join(' · ');
    }
    if (progress.phase === 'queued') label = queueLabel(progress);
    if (progress.phase === 'media') {
      pct = progress.size ? Math.min(100, Math.round((progress.bytes / progress.size) * 100)) : 0;
      const vars = { i: progress.done + 1, total: progress.total };
      label = (progress.kind === 'video' ? t('Downloading videos {i}/{total}', vars) : t('Downloading podcasts {i}/{total}', vars))
        + ' · ' + (progress.size ? t('{got} of {size}', { got: mb(progress.bytes), size: mb(progress.size) }) : mb(progress.bytes));
    }
    if (progress.phase === 'cleanup') { pct = 100; label = t('Finishing: removing old articles and files…'); }
    // Built once per sync and updated in place (no flicker while it counts).
    if (!$status.querySelector('.progress-label')) {
      $status.replaceChildren(
        h('div', { class: 'progress-row' }, h('span', { class: 'progress-label' }), h('span', { class: 'progress-eta' })),
        h('div', { class: 'bar-progress' }, h('i', {})));
    }
    $status.querySelector('.progress-label').textContent = label;
    // Time left, from what remains to download and this device's speed.
    $status.querySelector('.progress-eta').textContent = progress.eta != null && progress.phase !== 'queued' ? t('{time} left', { time: duration(progress.eta) }) : '';
    $status.querySelector('.bar-progress').classList.toggle('waiting', progress.phase === 'queued');
    $status.querySelector('.progress-label').title = progress.phase === 'queued' ? t('Another device is syncing; this one starts when it is done') : '';
    $status.querySelector('.bar-progress i').style.width = (progress.phase === 'queued' ? 0 : progress.phase === 'articles' ? Math.max(5, pct) : pct) + '%';
    return;
  }
  $status.replaceChildren();
  const last = await OPDB.getMeta('lastSync', null);
  const parts = [];
  if (!navigator.onLine) parts.push(t('Offline — reading saved articles'));
  const picks = [...OPSync.pickState.values()];
  const getting = picks.filter((p) => p.state === 'downloading' || p.state === 'preparing').length;
  if (getting) parts.push(t.n(getting, 'Getting {n} episode…', 'Getting {n} episodes…'));
  if (last) parts.push(t('Synced {when}', { when: ago(last.at) }));
  else if (navigator.onLine && settings.sites.length) parts.push(t('Not synced yet'));
  $status.textContent = parts.join(' · ');
}

/* ---------- sync ---------- */

/* Adding a source downloads it, and only it. Ones added during a sync wait for it to end. */
const addQueue = new Set(); // to download next
const importWait = new Set(); // still being read by the server for the first time (watchImports)
let syncing = null; // the sync under way: { only: ids or null for all, done: promise, dropped }
/** Download these newly added sources; a moment later, so that several ticked together go as one. */
function syncSources(ids) {
  for (const id of ids) (site(id)?.importing ? importWait : addQueue).add(id);
  if (importWait.size) watchImports();
  clearTimeout(syncSources.t);
  syncSources.t = setTimeout(syncAdded, 800);
}
function syncAdded() {
  if (OPSync.running) return; // sync() calls this again at its end
  if (!navigator.onLine) { addQueue.clear(); paintRowSync(); return; } // nothing to wait for: they'd turn for good
  const only = [...addQueue].filter((id) => settings.sites.includes(id));
  addQueue.clear();
  if (only.length) sync({ only });
}
/** A source's own sync button, beside its switch: only for one that's on; turning while it syncs or waits to. */
const SYNC = 'M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.5H14M5.5 21v-4.5H10';
const syncOne = (s) => h('button', {
  class: 'icon-btn row-sync', type: 'button', 'data-site': s.id, 'aria-label': t('Sync {name}', { name: s.name }), title: t('Sync {name}', { name: s.name }),
  onclick: (e) => {
    e.preventDefault(); // it's in the switch's label
    if (!navigator.onLine) { toast(t('You are offline. Saved articles are still readable.')); return; }
    addQueue.add(s.id);
    paintRowSync();
    syncAdded(); // at once, or when the sync under way ends
  },
}, svg(SYNC));
function paintRowSync(root = document) {
  for (const b of root.querySelectorAll('.row-sync')) {
    const id = b.dataset.site, busy = addQueue.has(id) || !!syncing && (!syncing.only || syncing.only.includes(id));
    b.hidden = !settings.sites.includes(id) || !!site(id)?.importing;
    b.disabled = busy;
    b.classList.toggle('busy', busy);
  }
}
/** A source was turned off: not downloaded any more. */
async function unqueue(id) {
  addQueue.delete(id); importWait.delete(id);
  document.querySelector('.note-bar[data-kind="synced"]')?.remove(); // it may link to this one
  const s = syncing;
  if (!s?.only?.includes(id)) return;
  s.dropped = true;
  for (const x of s.only) if (x !== id) addQueue.add(x); // the others go on
  OPSync.stop();
  await s.done.catch(() => {});
}
/** Added sources are in: say so, with a link to them on the home page (unless they're on screen). */
async function syncedNote(ids) {
  const mine = ids.filter((id) => settings.sites.includes(id));
  if (!mine.length) return;
  const have = new Set((await OPDB.listArticles()).map((a) => a.siteId)), on = mine.filter((id) => have.has(id));
  if (!on.length) { // the server has nothing of theirs yet
    dropToast();
    showNote('synced', mine.length === 1 ? t('{name} has nothing to download yet', { name: siteName(mine[0]) }) : t('Nothing to download from them yet'));
    return;
  }
  const one = on.length === 1 ? on[0] : null;
  const here = route().name === 'home' && one && sessionStorage.getItem('filter') === one;
  dropToast(); // "downloading", on a quick one
  showNote('synced', one ? t('{name} is synced', { name: siteName(one) }) : t('{n} sources are synced', { n: on.length }),
    here ? null : { label: t('Show'), onclick: () => goToSource(one) });
}
const addedText = (name) => (navigator.onLine ? t('Added {name} · downloading its latest', { name }) : t('Added {name} · sync to download its articles', { name }));

/** `auto`: by itself, so it says nothing and leaves the page alone. */
async function sync({ manual = false, only = null, auto = false } = {}) {
  if (OPSync.running) return;
  if (!navigator.onLine) { if (manual) toast(t('You are offline. Saved articles are still readable.')); return; }
  if (!settings.sites.length) { if (manual) location.hash = '#/sources'; return; }
  let brought = false;
  try {
    if (!only && !auto) addQueue.clear(); // it brings those too
    progress = { phase: 'articles', done: 0, total: (only || settings.sites).length };
    renderStatus();
    let queued = false;
    // The first sync (nothing on the device yet): once the articles are in, a note
    // that they can be read now, while pictures, podcasts and videos go on downloading.
    // Added sources: they show as soon as their articles are in.
    let first = !auto && (!!only || !(await OPDB.listArticles()).length);
    const job = syncing = { only };
    paintRowSync();
    job.done = OPSync.run({
      only, auto,
      onProgress: (p) => {
        progress = p;
        if (first && p.phase !== 'articles' && p.phase !== 'queued') {
          first = false;
          OPDB.listArticles().then((all) => {
            if (!all.length) return;
            if (route().name === 'home') render();
            if (!only) showSyncNote();
          });
        }
        if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; if (progress) renderStatus(); }); }
      },
    });
    const r = await job.done;
    catalog = await OPDB.getMeta('catalog', catalog);
    settings = await OPDB.getSettings(); // sync may have turned off sites the server dropped
    if (auto && !r.stopped) { brought = !!(r.added || r.removed || r.images || r.media); return; }
    if (r.stopped) {
      if (job.dropped) return; // its source was turned off
      addQueue.clear();
      toast(r.added ? t.n(r.added, 'Sync stopped · {n} new article kept', 'Sync stopped · {n} new articles kept') : t('Sync stopped'));
      return;
    }
    const bits = [];
    if (r.added) bits.push(t.n(r.added, '{n} new article', '{n} new articles'));
    if (r.media) bits.push(t.n(r.media, '{n} episode', '{n} episodes')); // videos and podcasts
    if (only) { if (!r.errors.length) await syncedNote(only); }
    else if (manual || bits.length) toast(bits.length ? t('{what} saved for offline', { what: bits.join(t(' and ')) }) : t('Already up to date'));
    if (r.mediaSkipped) setTimeout(() => toast(t.n(r.mediaSkipped, '{n} video will download on Wi-Fi', '{n} videos will download on Wi-Fi')), 3200);
    if (r.errors.length) console.warn('sync errors', r.errors);
    if (only && r.errors.length) toast(t('Sync failed: {error}', { error: r.errors[0] }));
    if (r.mediaErrors?.length) setTimeout(() => toast(t('Video download failed: {error}', { error: r.mediaErrors[0] }), 6000), 3200);
  } catch (e) {
    if (!auto) toast(t('Sync failed: {error}', { error: navigator.onLine ? e.message : t('offline') }));
  } finally {
    progress = null; syncing = null;
    // Done: nothing left in the background (a note that just came stays a few seconds, to be read).
    const note = document.querySelector('.note-bar[data-kind="sync"]');
    if (note) setTimeout(() => note.remove(), Math.max(0, 6000 - (Date.now() - note.dataset.at)));
    renderStatus();
    // After added sources only the list has news: a redraw would cut off typing or ticking elsewhere.
    if (auto) { if (brought && route().name === 'home') renderHome(scrollY); }
    else if (only ? route().name === 'home' : route().name !== 'article') render();
    syncAdded();
    paintRowSync();
  }
}

/* "Sync automatically": when its time comes while the app is open, or on opening it later. */
async function syncBySelf() {
  if (!IN_APP && !OPSync.running && await OPSync.due()) sync({ auto: true });
}
/** With the app closed: only some browsers can, for an installed app, and they choose when. Says if this one will. */
async function askBackground() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg?.periodicSync || (await navigator.permissions.query({ name: 'periodic-background-sync' })).state !== 'granted') return false;
    if (settings.syncEvery) await reg.periodicSync.register('op-sync', { minInterval: settings.syncEvery * 3600e3 });
    else await reg.periodicSync.unregister('op-sync');
    return true;
  } catch { return false; }
}

// Otherwise syncing only ever starts from a button, or for a source just added: nothing downloads behind your back.
// The same button stops a running sync.
$syncBtn.addEventListener('click', () => {
  if (OPSync.running) { $syncBtn.classList.add('stopping'); OPSync.stop(); }
  else sync({ manual: true });
});

// Pull down at the top of a list to sync. The browser's own pull-to-refresh is
// off (styles.css), since reloading the page would cut a running sync short;
// pulling during a sync leaves it running.
(function pullToSync() {
  const FAR = 72;
  const $pull = h('div', { class: 'pull', 'aria-hidden': 'true' }, svg('M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.5H14M5.5 21v-4.5H10'));
  document.body.append($pull);
  let y0 = null, dy = 0, pulling = false;
  const reset = () => { y0 = null; dy = 0; pulling = false; $pull.classList.remove('armed', 'pulling'); $pull.style.transform = ''; };
  addEventListener('touchstart', (e) => {
    const r = route().name;
    if (e.touches.length !== 1 || scrollY > 0 || (r !== 'home' && r !== 'show')) return;
    y0 = e.touches[0].clientY; dy = 0;
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    const my = e.touches[0].clientY - y0;
    if (!pulling && (my < 10 || scrollY > 0)) { if (my < 0 || scrollY > 0) y0 = null; return; }
    pulling = true;
    dy = my <= FAR ? my : FAR + (my - FAR) / 3; // follow the finger, then resist
    $pull.classList.add('pulling');
    $pull.classList.toggle('armed', dy >= FAR);
    $pull.style.transform = `translate(-50%, ${dy}px) rotate(${dy * 3}deg)`;
  }, { passive: true });
  addEventListener('touchend', () => {
    const go = pulling && dy >= FAR;
    reset();
    if (!go) return;
    if (OPSync.running) toast(t('Still syncing'));
    else sync({ manual: true });
  });
  addEventListener('touchcancel', reset);
})();

window.addEventListener('online', renderStatus);
window.addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderStatus(); });

/* ---------- routing ---------- */

/**
 * An article's address: a/<id>/<title words>, in the app (#/a/…) and in share links
 * (the server page). The words are its slug without the source and date it starts
 * with; a/<id> alone works too (the app and the server add the words).
 */
const urlSlug = (a) => (a?.slug && a.siteId && a.slug.startsWith(a.siteId + '-') ? a.slug.slice(a.siteId.length + 12) : '');
const articlePath = (a) => `a/${a.id}${urlSlug(a) ? '/' + urlSlug(a) : ''}`;

function route() {
  const hash = location.hash.slice(1) || '/';
  let m;
  if ((m = hash.match(/^\/a\/([\w-]+)(?:\/[\w-]*)?$/))) return { name: 'article', id: m[1] };
  if ((m = hash.match(/^\/e\/([\w-]+)$/))) return { name: 'episode', id: m[1] };
  if ((m = hash.match(/^\/sites(?:\?login=([\w-]+))?$/))) return { name: 'sites', login: m[1] || null }; // ?login: back from the email's link
  if (hash === '/stats') return { name: 'admin', tab: 'overview' }; // stats are the admin area's first tab now
  if ((m = hash.match(/^\/admin(?:\/(requests|sources|ideas|backup))?$/))) return { name: 'admin', tab: m[1] === 'requests' ? 'sources' : m[1] || 'overview' }; // requests: older links
  if (hash === '/search') return { name: 'search' };
  if (hash === '/sources') return { name: 'sources' };
  if (hash === '/whatsnew') return { name: 'whatsnew' };
  if ((m = hash.match(/^\/show\/([\w-]+)$/))) return { name: 'show', id: m[1] };
  return { name: 'home' };
}

let lastRoute = null, lastArticle = null;
let backToShow = false; // the article was opened from a show's episodes: back goes there
/** The reader's back button: to the list, or to the show's episodes it was opened from. */
const readerBack = () => h('a', { class: 'icon-btn', href: '#/', 'aria-label': backToShow ? t('Back') : t('Back to list'), title: t('Back'),
  onclick: (e) => { if (backToShow && history.length > 1) { e.preventDefault(); history.back(); } } }, svg('M15 5l-7 7 7 7'));
/** Another page was opened while this one waited for its data: it must not be drawn over it. */
const leftPage = (name, id) => route().name !== name || route().id !== id;
let showFrom = 0; // how far down the page a show's episodes were opened from was
/** `was`: how far down the page being left was. */
async function render(was = scrollY) {
  const r = route();
  // Opening an article marks it read; a redraw of the same one (after a sync,
  // say) doesn't, so "mark unread" in the reader sticks.
  const opened = r.name === 'article' && !(lastRoute === 'article' && lastArticle === r.id);
  if (r.name === 'article' && lastArticle !== r.id) backToShow = lastRoute === 'show' || lastRoute === 'episode'; // not after "next"
  lastArticle = r.name === 'article' ? r.id : null;
  if (lastRoute === 'home' && r.name !== 'home') sessionStorage.setItem('scroll', String(was));
  if (['sites', 'sources'].includes(lastRoute) && r.name === 'show') showFrom = was;
  // A search is kept while its results are read, and cleared on going to another page.
  if (!['search', 'article', 'episode'].includes(r.name)) sessionStorage.removeItem('search');
  if (!['sources', 'show'].includes(r.name)) picking = { text: '', kind: '', country: '', topic: '' };
  // The gear is lit on the settings pages; tapping it there goes back to the list.
  const inSettings = r.name === 'sites' || r.name === 'sources' || r.name === 'whatsnew' || r.name === 'admin';
  const gear = document.getElementById('sites-btn');
  gear.classList.toggle('on', inSettings);
  gear.setAttribute('href', inSettings ? '#/' : '#/sites');
  gear.setAttribute('aria-label', inSettings ? t('Close settings') : t('Sites and settings'));
  gear.title = inSettings ? t('Close settings') : t('Sites and settings');
  // The magnifier is lit on the search page; tapping it there goes back to the list.
  const searchBtn = document.getElementById('search-btn');
  searchBtn.classList.toggle('on', r.name === 'search');
  searchBtn.setAttribute('href', r.name === 'search' ? '#/' : '#/search');
  searchBtn.setAttribute('aria-label', r.name === 'search' ? t('Close search') : t('Search'));
  searchBtn.title = r.name === 'search' ? t('Close search') : t('Search articles and sources') + (matchMedia('(hover: hover) and (pointer: fine)').matches ? ` · ${SEARCH_KEY}` : '');
  adminCode?.stop();
  $markAllBtn.hidden = r.name !== 'home'; // ✓✓ only makes sense on the list
  if (r.name !== 'article') followReading(null);
  if (r.name === 'article') await renderArticle(r.id, opened);
  else if (r.name === 'sites') await renderSites();
  else if (r.name === 'sources') await renderSources();
  else if (r.name === 'admin') await renderAdmin(r.tab);
  else if (r.name === 'show') await renderShow(r.id);
  else if (r.name === 'search') await renderSearch();
  else if (r.name === 'episode') await renderEpisode(r.id);
  else if (r.name === 'whatsnew') await renderWhatsNew();
  else await renderHome(lastRoute === 'article' ? Number(sessionStorage.getItem('scroll') || 0) : lastRoute === 'home' ? was : 0);
  // Settings and the sources open at their top; back from a show's episodes, at its row.
  if (['sites', 'sources'].includes(r.name) && lastRoute && lastRoute !== r.name && !leftPage(r.name, r.id)) scrollTo(0, lastRoute === 'show' ? showFrom : 0);
  if (!leftPage(r.name, r.id)) lastRoute = r.name;
  if (finishedOne) dropFinished();
}
let finishedOne = true; // an episode was played to the end (or may have been, before the app was opened)
/** "Delete finished episodes": their files go once their page is left. */
async function dropFinished() {
  if (!settings.deleteFinished) return 0;
  const r = route(), open = r.name === 'article' ? r.id : null;
  finishedOne = !!open; // the open one may be finished too: look again on the next page
  return OPSync.deleteFinished(open);
}

/**
 * From one page to another, as in the Android app: the new one slides in over the old one,
 * and going back takes it away again (styles.css, "Page turns"). At once where the browser
 * can't, for people who asked for less motion, and when the page takes long to draw.
 */
const pageKey = () => { const r = route(); return r.id ? `${r.name}/${r.id}` : r.name; };
const trail = [pageKey()]; // the pages gone through, to tell on from back
let moved = false; // the browser's own back gesture has moved the page already
let turning = null;
window.addEventListener('popstate', (e) => { moved = !!e.hasUAVisualTransition; });
window.addEventListener('hashchange', () => {
  const key = pageKey(), same = key === trail.at(-1), before = key === 'home' ? 0 : trail.indexOf(key);
  if (before >= 0) trail.length = before;
  trail.push(key);
  const still = same || moved || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches;
  moved = false;
  if (still) { render(); return; }
  const was = scrollY, root = document.documentElement;
  root.dataset.turn = before >= 0 ? 'back' : 'on';
  const turn = turning = document.startViewTransition(async () => {
    let drawn = false; // the screen stands still until this ends: not for long
    const look = new MutationObserver(() => { drawn = $view.childElementCount > 0; });
    look.observe($view, { childList: true });
    await Promise.race([render(was).then(() => { drawn = true; }), new Promise((done) => setTimeout(done, 300))]);
    look.disconnect();
    if (!drawn) turn.skipTransition();
  });
  turn.ready.catch(() => {}); // skipped: another page was opened, or the app isn't on the screen
  turn.finished.catch(() => {}).then(() => { if (turning === turn) { turning = null; delete root.dataset.turn; } });
});

/**
 * The line under the top bar: how much of an open article has been read. Full when the end
 * of its text is on the screen; none when the text fits it, or for an episode.
 */
let readText = null, readDue = false;
const $readLine = document.getElementById('read-line');
const readSize = new ResizeObserver(() => paintReadLine()); // pictures arrive, the text size changes
function paintReadLine() {
  if (readDue) return;
  readDue = true;
  requestAnimationFrame(() => {
    readDue = false;
    const far = readText?.isConnected ? readText.getBoundingClientRect().bottom + scrollY - innerHeight : 0;
    $readLine.hidden = far < 1;
    if (far >= 1) $readLine.style.setProperty('--done', Math.min(1, Math.max(0, scrollY / far)).toFixed(4));
  });
}
function followReading(text) {
  readSize.disconnect();
  readText = text;
  if (text) readSize.observe(text);
  paintReadLine();
}
addEventListener('scroll', paintReadLine, { passive: true });
addEventListener('resize', paintReadLine);

/* ---------- home: article list ---------- */

/** The chip in use. Older names: 'all' is now Unread, 'saved' is now Starred; the Read chip is gone. */
const getFilter = () => ({ all: 'unread', saved: 'starred', read: 'unread' })[sessionStorage.getItem('filter')] || sessionStorage.getItem('filter') || 'unread';
/** "Include read": type, source and Recommended chips show read items too (Unread and Starred never change). */
const getWithRead = () => sessionStorage.getItem('withRead') === '1';

const isChip = (f) => ['unread', 'starred', 'recommended'].includes(f) || f.startsWith('kind:');
/** The chip a chosen source is under: Starred shows its starred ones, and so on. */
const getBase = () => sessionStorage.getItem('chip') || 'unread';
/** Home's row of sources, under the chips: how far it is scrolled, kept when the list is drawn again. */
let sourcesScroll = 0;
/** A source's circle, without an icon: two letters ("The Daily News" → DN, "Zebra" → ZE), in a colour that stays its own. */
const sourceColor = (id) => 'c' + ([...id].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7) % 10); // .c0 to .c9 in styles.css
const initials = (name) => {
  const words = name.match(/[\p{L}\p{N}]+/gu) || [name];
  const main = words.length > 1 ? words.filter((w) => !/^(the|a|an|ο|η|το|οι|τα|των|του|της)$/i.test(w)) : words;
  const from = main.length ? main : words; // one word: its first two letters
  return (from.length > 1 ? from.slice(0, 2).map((w) => [...w][0]) : [...from[0]].slice(0, 2)).join('').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
};
/** Its icon, over its initials: they stay if it has none, or it can't be loaded. */
const sourceFace = (id) => faceOf(id, siteShort(id), site(id)?.logo);
const faceOf = (id, name, logo) => h('span', { class: `source-face ${sourceColor(id)}`, 'aria-hidden': 'true' }, initials(name),
  logo ? h('img', { src: logo, alt: '', draggable: 'false',
    onload: (e) => e.target.parentNode?.classList.add('logo'), onerror: (e) => e.target.remove() }) : null);

const KINDS = [['news', t('Articles')], ['podcast', t('Podcasts')], ['video', t('Video')]];
/** 'news', 'podcast' or 'video' (older catalogs don't say: guess from the article). */
const siteKind = (id) => catalog.find((s) => s.id === id)?.kind || 'news';
/** "All episodes of …" (or videos), under a podcast episode or a video. */
const allEpisodesLink = (siteId) => siteKind(siteId) === 'news' ? null : h('p', { class: 'hint' }, h('a', { href: `#/show/${siteId}` },
  siteKind(siteId) === 'video' ? t('All videos of {show} ›', { show: siteName(siteId) }) : t('All episodes of {show} ›', { show: siteName(siteId) })));
const articleKind = (a) => a.media ? (a.media.type.startsWith('video') ? 'video' : 'podcast') : siteKind(a.siteId);

/** Recommended (👍 in the last week, from the server): article id -> { up, down }. */
let recommended = new Map();
const loadRecommended = async () => { recommended = new Map((await OPSync.recommended()).items.map((x) => [x.id, x])); };
await loadRecommended();
addEventListener('op-recommended', async () => {
  const before = [...recommended.keys()].join();
  await loadRecommended();
  if (route().name === 'home' && ([getFilter(), getBase()].includes('recommended') || before !== [...recommended.keys()].join())) {
    await renderHome(scrollY);
  }
});

/**
 * Starred shows everything starred; other chips show unread items, or all with
 * "Include read". Recommended is ordered most 👍 first, then newest.
 */
function applyFilter(list, f, withRead = false) {
  if (!isChip(f)) {
    const its = list.filter((a) => a.siteId === f), base = getBase();
    return applyFilter(its, ['starred', 'recommended'].includes(base) ? base : 'unread', withRead);
  }
  if (f === 'starred') return list.filter((a) => a.starred);
  const pool = withRead ? list : list.filter((a) => !a.read);
  if (f === 'recommended') {
    return pool.filter((a) => recommended.has(a.id))
      .sort((x, y) => recommended.get(y.id).up - recommended.get(x.id).up || y.publishedAt - x.publishedAt);
  }
  if (f.startsWith('kind:')) return pool.filter((a) => articleKind(a) === f.slice(5));
  return pool;
}

/** The next unread item after `id` in the list `filter` shows (wrapping round), or null. */
async function nextUnread(id, filter) {
  const list = applyFilter(await OPDB.listArticles(), filter).filter((x) => !x.read && x.id !== id);
  const all = await OPDB.listArticles();
  const at = all.findIndex((x) => x.id === id);
  const later = new Set(all.slice(at + 1).map((x) => x.id));
  return list.find((x) => later.has(x.id)) || list[0] || null;
}

/*
 * Installing the app. Chrome, Edge and Android browsers say when it can be installed
 * (beforeinstallprompt), and our own button then opens their dialog. iPhone and iPad
 * have no such dialog: we show the steps. Installed, or opened as the installed app: nothing.
 */
let installPrompt = self.OP_INSTALL || null; // caught by db.js if it came before this
addEventListener('beforeinstallprompt', async (e) => {
  e.preventDefault();
  installPrompt = e;
  // Chrome says so a while after the page loads: the list drawn before it gets its card now.
  if (route().name !== 'home' || $view.querySelector('.install-card')) return;
  const card = await installHint((await OPDB.listArticles()).length > 0);
  if (card && route().name === 'home' && !$view.querySelector('.install-card')) $view.prepend(card);
});
addEventListener('appinstalled', () => { installPrompt = null; document.querySelectorAll('.install-ui').forEach((el) => el.remove()); });
const installedApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const appleDevice = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canInstall = () => !installedApp() && (!!installPrompt || appleDevice());

/** Opens the browser's install dialog, or (iPhone) shows the steps in `where`. */
async function installApp(where) {
  if (installPrompt) {
    const p = installPrompt;
    installPrompt = null; // a prompt can be shown once
    p.prompt();
    const { outcome } = await p.userChoice.catch(() => ({}));
    if (outcome === 'accepted') document.querySelectorAll('.install-ui').forEach((el) => el.remove());
    else if (!installPrompt) document.querySelectorAll('.install-card').forEach((el) => el.remove()); // no second dialog this visit
    return;
  }
  where?.replaceChildren(appleSteps());
}
const appleSteps = () => {
  const [before, after] = t('On iPhone or iPad: tap Share {icon}, then “Add to Home Screen”.').split('{icon}');
  return h('span', {}, before, h('span', { class: 'inline-icon', 'aria-hidden': 'true' }, svg(SHARE)), after);
};

/** Settings: a row while the app isn't installed. */
function installRow() {
  if (!canInstall()) return null;
  const note = h('small', {}, t('Opens from your home screen, full screen, like any other app'));
  return h('button', { class: 'row install-ui', type: 'button', onclick: () => installApp(note) },
    h('span', { class: 'label' }, t('Install the app'), note), h('span', { 'aria-hidden': 'true' }, '›'));
}

/** About: what the app could do, in their own words, for the admin. What they write stays until it's sent. */
const IDEA_MAX = 500;
function ideaRow() {
  const text = h('textarea', { rows: 4, maxlength: IDEA_MAX, 'aria-label': t('What would you like the app to do?'), placeholder: t('What would you like the app to do?') });
  const left = h('span', { class: 'hint small' }), go = h('button', { class: 'btn', type: 'submit' }, t('Send'));
  let draft = null, busy = false; // draft: { id, text }; the server knows by the id one it has already
  const paint = () => { left.textContent = `${text.value.length} / ${IDEA_MAX}`; left.classList.toggle('full', text.value.length >= IDEA_MAX); go.disabled = busy || !text.value.trim(); text.readOnly = busy; };
  const keep = (value) => { draft = value ? { id: draft?.id || crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''), text: value } : null; return OPDB.setMeta('idea', draft); };
  const ready = OPDB.getMeta('idea', null).then((d) => { draft = d; text.value = d?.text || ''; }); // before the row is pressed
  text.addEventListener('input', () => { keep(text.value); paint(); });
  const form = h('form', { class: 'signin idea-form', hidden: true, onsubmit: async (e) => {
    e.preventDefault();
    if (busy || !text.value.trim()) return;
    if (!navigator.onLine) { toast(t('Sending needs a connection. What you wrote is kept.')); return; }
    busy = true; paint();
    let status = 0;
    try {
      status = (await fetch('api/ideas', { method: 'POST', signal: AbortSignal.timeout(20e3), headers: { 'content-type': 'application/json', 'x-op-device': await OPSync.device() }, body: JSON.stringify({ ...draft, app: `web ${APP_VERSION}` }) })).status;
    } catch { /* no answer: 0 */ }
    busy = false;
    if (status === 200 || status === 201) {
      text.value = ''; await keep(''); toggle(false); row.focus();
      toast(t('Thank you! Your suggestion was sent.'));
    } else toast(status === 429 ? t('That’s enough suggestions for today. Please send it tomorrow: what you wrote is kept.') : t('Could not send it. Please try again: what you wrote is kept.'));
    paint();
  } }, text, h('div', { class: 'idea-foot' }, left, go));
  const toggle = async (open) => {
    await ready;
    paint(); form.hidden = !open; row.setAttribute('aria-expanded', String(open));
    if (open) text.focus();
  };
  const row = h('button', { class: 'row', type: 'button', 'aria-expanded': 'false', onclick: () => toggle(form.hidden) },
    h('span', { class: 'label' }, t('Suggest a feature')), h('span', { class: 'fold', 'aria-hidden': 'true' }, '›'));
  return h('div', { class: 'idea', hidden: !account?.ideas }, row, form);
}

/** The list, once it has articles: a suggestion to install, until it's closed (×), Install is clicked, or the app is installed. */
async function installHint(hasArticles) {
  if (!hasArticles || !canInstall() || await OPDB.getMeta('installClosed', false)) return null;
  // An app card at the top of the list: the icon, what it's for, Install; × closes it.
  const box = h('div', { class: 'install-ui install-card', role: 'note' });
  const close = () => { box.remove(); OPDB.setMeta('installClosed', true); };
  const sub = h('small', {}, t('Opens like any other app.'), ' ',
    h('button', { class: 'linkbtn', type: 'button', onclick: async () => {
      OPDB.setMeta('installClosed', true); // clicked: not shown again (the Settings row stays)
      if (installPrompt) { box.remove(); await installApp(); } else installApp(sub); // iPhone: the steps, in its place
    } }, t('Install')));
  box.append(h('img', { src: 'icons/icon-192.png', alt: '', width: 44, height: 44 }),
    h('span', { class: 'install-text' }, h('b', {}, t('OfflinePress on your home screen')), sub),
    h('button', { class: 'install-close', type: 'button', 'aria-label': t('Close'), onclick: close }, '×'));
  return box;
}

const BATCH = 40; // rows drawn at a time: a few screens
let moreRows = null; // watches for the end of the list drawn so far
/** The list. `y`: where to scroll to once it's drawn (enough of it is drawn for that). */
async function renderHome(y = 0) {
  const all = await OPDB.listArticles();
  const may = await imagesToShow();
  if (leftPage('home')) return;
  let filter = getFilter();
  if (isChip(filter)) sessionStorage.setItem('chip', filter);
  let base = getBase();
  // A chosen source with nothing under that chip any more: its articles, or for Starred and Recommended the whole chip.
  if (!isChip(filter)) {
    if (base.startsWith('kind:') && !all.some((a) => a.siteId === filter && articleKind(a) === base.slice(5))) sessionStorage.setItem('chip', base = 'unread');
    if (['starred', 'recommended'].includes(base) && !applyFilter(all, filter, true).length) sessionStorage.setItem('filter', filter = base);
  }
  const switchable = filter !== 'unread' && base !== 'starred';
  if (base === 'recommended') OPSync.refreshRecommended(); // newest votes, when online
  const withRead = getWithRead() && switchable;

  if (!settings.sites.length && !all.length) {
    $markAllBtn.disabled = true;
    $view.replaceChildren(h('div', { class: 'empty' },
      h('h2', {}, t('Your newsstand is empty')),
      h('p', {}, t('Pick the sites you want to read. Their articles are saved on this device so you can read them without a connection.')),
      h('a', { class: 'btn', href: '#/sources' }, t('Choose sites'))));
    return;
  }

  const kindOrder = (id) => KINDS.findIndex(([k]) => k === siteKind(id));
  const sitesWithArticles = [...new Set(all.map((a) => a.siteId))].sort((x, y) => kindOrder(x) - kindOrder(y));
  const kindsPresent = KINDS.filter(([k]) => all.some((a) => articleKind(a) === k));
  // Each chip's number is recomputed from `all` whenever something is marked
  // read or unread, so counts change as soon as you tap.
  const counters = [];
  const numbers = !settings.stressFree;
  const chip = (id, label, count) => {
    const small = numbers ? h('small', {}) : null;
    if (numbers) counters.push(() => { const n = count(); small.textContent = n === 0 && id !== 'unread' ? '' : n; });
    return h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(base === id),
      onclick: () => choose(id),
    }, label, small);
  };
  const choose = (id) => { sessionStorage.setItem('filter', id); scrollTo(0, 0); render(); };
  // The numbers count what the chip would show: unread items, or all of them with "Include read".
  const unreadOf = (pred) => () => all.filter((a) => (withRead || !a.read) && pred(a)).length;

  // ★ Starred only shows while something is starred (or it is the current filter).
  const starredChip = chip('starred', [h('span', { class: 'star-glyph' }, '★'), ' ' + t('Starred')], () => all.filter((a) => a.starred).length);
  counters.push(() => { starredChip.hidden = base !== 'starred' && !all.some((a) => a.starred); });
  // 👍 Recommended likewise: only while something on this device is recommended.
  const recommendedChip = chip('recommended', '👍 ' + t('Recommended'), unreadOf((a) => recommended.has(a.id)));
  counters.push(() => { recommendedChip.hidden = base !== 'recommended' && !all.some((a) => recommended.has(a.id)); });

  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': t('Filter') },
    chip('unread', t('Unread'), () => all.filter((a) => !a.read).length),
    starredChip,
    recommendedChip,
    kindsPresent.length > 1 ? kindsPresent.map(([k, label]) => chip('kind:' + k, label, unreadOf((a) => articleKind(a) === k))) : null);

  // The sources: a row of circles under every chip, those with something under it,
  // also once one of them is chosen; "All" (or the chosen one again) goes back to that chip.
  const source = isChip(filter) ? null : filter;
  const under = (a) => (base === 'starred' ? a.starred : base === 'recommended' ? recommended.has(a.id) : !base.startsWith('kind:') || articleKind(a) === base.slice(5));
  const listed = sitesWithArticles.filter((id) => all.some((a) => a.siteId === id && under(a)));
  const circle = (id, face, label, count, on) => {
    const badge = numbers ? h('small', {}) : null;
    if (numbers) counters.push(() => { const n = count(); badge.textContent = n > 999 ? '999+' : n; badge.hidden = !n; });
    return h('button', { class: 'source', type: 'button', 'aria-pressed': String(on), title: label, onclick: () => choose(on ? base : id) },
      face, h('span', { class: 'source-name', lang: siteLang(id) }, label), badge);
  };
  const sources = !source && (!listed.length || sitesWithArticles.length < 2) ? null : h('div', { class: 'sources', role: 'toolbar', 'aria-label': t('Sources'),
    onscroll: (e) => { sourcesScroll = e.target.scrollLeft; } },
    circle(base, h('span', { class: 'source-face all', 'aria-hidden': 'true' }, svg('M4 6h16M4 12h16M4 18h16')), t('All'), () => applyFilter(all, base, withRead && base !== 'unread').length, !source),
    listed.map((id) => circle(id, sourceFace(id), siteShort(id), () => all.filter((a) => a.siteId === id && under(a) && (withRead || base === 'starred' || !a.read)).length, id === source)));

  const setWithRead = (on) => { sessionStorage.setItem('withRead', on ? '1' : '0'); scrollTo(0, 0); render(); };
  const includeRead = !switchable ? null : h('label', { class: 'include-read' },
    t('Include read'),
    h('input', { type: 'checkbox', class: 'switch', checked: withRead, onchange: (e) => setWithRead(e.target.checked) }));

  const shown = applyFilter(all, filter, withRead);
  const rows = new Map(); // article id -> { li, star }

  /** Show an article's read and starred state on its row. */
  const paint = (a) => {
    const row = rows.get(a.id);
    if (row) {
      row.li.classList.toggle('read', !!a.read);
      row.li.classList.toggle('starred', !!a.starred); // the swipe shows unstar instead of star
      row.star.hidden = !a.starred;
    }
  };
  const refresh = () => {
    counters.forEach((f) => f());
    markAll.disabled = !shown.some((a) => !a.read);
  };
  /** Draw the list again where it was (after Undo, or a change to many rows). */
  const redraw = () => renderHome(scrollY);
  const fits = (a) => applyFilter([a], filter, withRead).length > 0;
  /** Slide a row out and close the gap, so the next item moves up into its place. */
  const removeRow = (a) => {
    const row = rows.get(a.id);
    if (!row) return;
    rows.delete(a.id);
    const li = row.li;
    li.style.height = li.offsetHeight + 'px';
    li.offsetHeight; // start the collapse from the current height
    li.classList.add('gone');
    let done = false;
    const drop = () => {
      if (done) return;
      done = true;
      if (!li.nextElementSibling) drawMore(); // the last one drawn: what follows it, before looking at its heading
      const prev = li.previousElementSibling, next = li.nextElementSibling;
      li.remove();
      // Drop a day heading left with nothing under it.
      if (prev?.classList.contains('day') && (!next || next.classList.contains('day'))) prev.remove();
      if (!rows.size) redraw();
    };
    li.addEventListener('transitionend', (e) => { if (e.target === li && e.propertyName === 'height') drop(); });
    setTimeout(drop, 600);
  };
  /** Show the change at once: rows that no longer belong under this chip leave it. */
  const apply = (list, undo, message) => {
    const leaving = list.filter((a) => !fits(a));
    if (list.length > 1) redraw();
    else { for (const a of list) (fits(a) ? paint : removeRow)(a); refresh(); }
    if (message) toast(message, leaving.length ? 6000 : 2500, leaving.length ? { label: t('Undo'), run: undo } : undefined);
  };
  const setRead = async (list, read, message) => {
    for (const a of list) a.read = read;
    await OPSync.setRead(list.map((a) => a.id), read);
    apply(list, async () => { await OPSync.setRead(list.map((a) => a.id), !read); redraw(); }, message);
  };
  const setStar = async (a, starred) => {
    a.starred = starred;
    await OPSync.setStarred([a.id], starred);
    apply([a]); // the star says it: no pop-up
  };
  const toggleRead = (a) => setRead([a], !a.read, a.read ? t('Marked as unread') : t('Marked as read'));

  // ✓✓ (top bar) marks everything in the current filter read, with Undo.
  const markAll = $markAllBtn;
  markAll.onclick = async () => {
    const changed = shown.filter((a) => !a.read);
    if (!changed.length) return;
    await setRead(changed, true, numbers ? t('Marked {n} as read', { n: changed.length }) : t('Marked as read'));
  };

  const list = h('ul', { class: 'list' });
  let day = null;
  const byVotes = base === 'recommended'; // ordered by 👍, so no day headings
  let drawn = 0;
  /** The next rows, at the end of the list. */
  const drawMore = () => {
    const from = drawn, part = document.createDocumentFragment();
    drawn = Math.min(shown.length, drawn + BATCH);
    for (const a of shown.slice(from, drawn)) drawRow(a, part);
    hideBroken(part);
    list.append(part);
  };
  const drawRow = (a, list) => {
    const d = dayLabel(a.publishedAt);
    if (!byVotes && d !== day) { day = d; list.append(h('li', { class: 'day' }, d)); }
    const star = h('span', { class: 'star', 'aria-label': t('Starred') }, '★');
    // Swipe right to star, left to mark read (again to undo). Keys s and r do the same.
    const link = h('a', {
      href: `#/${articlePath(a)}`, draggable: 'false',
      onkeydown: (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === 's') setStar(a, !a.starred);
        else if (e.key === 'r') toggleRead(a);
      },
    },
      h('div', {},
        h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), h('span', {}, ago(a.publishedAt)), h('span', {}, `· ${lengthLabel(a)}`), byVotes ? h('span', { class: 'ups' }, `· 👍 ${recommended.get(a.id).up}`) : null, star),
        h('h2', { lang: a.lang }, a.title),
        a.excerpt ? h('p', { lang: a.lang }, a.excerpt) : null),
      may(a.image) ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false',
        // Not on the server or this device (a site that blocks its pictures): the text takes its room.
        onerror: (e) => { e.target.closest('.item')?.classList.add('noimg'); e.target.remove(); } }) : null);
    const li = h('li', { class: 'item' + (may(a.image) ? '' : ' noimg') },
      h('div', { class: 'swipe-bg', 'aria-hidden': 'true' },
        h('span', { class: 'swipe-star' }, svg(STAR)), h('span', { class: 'swipe-read' }, svg(TICK))),
      link);
    swipeable(li, link, { onRight: () => setStar(a, !a.starred), onLeft: () => toggleRead(a) });
    rows.set(a.id, { li, star });
    paint(a);
    list.append(li);
  };
  drawMore();

  const notYet = !all.length || (source && !all.some((a) => a.siteId === source)); // nothing of it on this device
  const coming = notYet && source && (addQueue.has(source) || importWait.has(source) || syncing?.only?.includes(source));
  const caughtUp = !notYet && base !== 'starred' && !withRead;
  const body = shown.length ? list : h('div', { class: 'empty' },
    h('h2', {}, caughtUp ? t('All caught up') : notYet ? t('No articles yet') : t('Nothing here')),
    h('p', {}, caughtUp ? t('Nothing unread here.') : !notYet ? t('Try another filter.') : coming ? t('Its latest are downloading now.') : navigator.onLine ? t('Tap sync to download articles from your sites.') : t('Connect to the internet once to download articles.')),
    caughtUp && switchable && applyFilter(all, filter, true).length ? h('button', { class: 'btn secondary', type: 'button', onclick: () => setWithRead(true) }, t('Show what I have read')) : null,
    notYet && !coming && navigator.onLine ? h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, t('Sync now')) : null);

  refresh();
  const hint = await installHint(all.length > 0);
  if (leftPage('home')) return;
  $view.replaceChildren(...(hint ? [hint] : []), chips,
    ...(sources ? [sources] : []), ...(includeRead ? [includeRead] : []), body);
  if (sources) sources.scrollLeft = sourcesScroll;
  if (y) {
    while (drawn < shown.length && document.documentElement.scrollHeight < y + 2 * innerHeight) drawMore();
    scrollTo(0, y);
  }
  // The rest as the end comes near, so scrolling never waits for it.
  moreRows?.disconnect();
  if (drawn >= shown.length) return;
  const end = h('div', { 'aria-hidden': 'true' });
  list.after(end);
  moreRows = new IntersectionObserver((seen, o) => {
    if (!seen.at(-1).isIntersecting) return;
    drawMore();
    o.unobserve(end);
    if (drawn < shown.length) o.observe(end); // again, in case it's still near
  }, { rootMargin: '0px 0px 2500px 0px' });
  moreRows.observe(end);
}

/* ---------- reader ---------- */

async function renderArticle(id, opened = false) {
  const a = await OPDB.getArticle(id);
  if (leftPage('article', id)) return;
  if (!a) { $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, t('Article not found')), h('a', { class: 'btn', href: '#/' }, t('Back')))); return; }
  if (a.later) { location.replace(`#/e/${id}`); return; } // a starred episode brought back, that the server has to get first
  if (opened && !a.read) { a.read = true; await OPSync.setRead([id], true); }
  const pictures = await articlePictures();
  if (leftPage('article', id)) return;
  // Opened as #/a/<id> (or with old words): show its full address, without a new history step.
  if (location.hash !== `#/${articlePath(a)}`) history.replaceState(history.state, '', `#/${articlePath(a)}`);

  // ★ at the top and at the bottom: both show the same state.
  const starBtns = [];
  const toggleStar = async () => {
    a.starred = !a.starred;
    await OPSync.setStarred([id], a.starred);
    for (const x of starBtns) { x.classList.toggle('on', a.starred); x.setAttribute('aria-pressed', String(a.starred)); }
  };
  const starButton = () => {
    const b = h('button', {
      class: 'icon-btn star-btn' + (a.starred ? ' on' : ''), type: 'button', 'aria-pressed': String(!!a.starred),
      'aria-label': t('Star (keep this article)'), title: t('Star · starred items are never removed automatically'),
      onclick: toggleStar,
    }, svg(STAR));
    starBtns.push(b);
    return b;
  };
  const starBtn = starButton();

  // Opening it marked it read; ✓ marks it unread again. On one marked unread,
  // ✓ marks it read and moves on to the next unread item.
  const next = await nextUnread(id, getFilter());
  const doneAndNext = async () => {
    a.read = true;
    await OPSync.setRead([id], true);
    if (next) { location.replace(`#/${articlePath(next)}`); toast(t('Marked as read')); }
    else { location.replace('#/'); toast(t('Marked as read · all caught up')); }
  };
  const readBtn = h('button', {
    class: 'icon-btn on-tick', type: 'button',
    onclick: async () => {
      if (!a.read) return doneAndNext();
      a.read = false;
      paintRead();
      toast(t('Marked as unread'));
      await OPSync.setRead([id], false);
    },
  }, svg(TICK));
  const paintRead = () => {
    readBtn.setAttribute('aria-pressed', String(!!a.read));
    readBtn.setAttribute('aria-label', a.read ? t('Mark as unread') : t('Mark as read and open the next unread'));
    readBtn.title = a.read ? t('Read · tap to mark unread') : t('Mark as read · next unread');
  };
  paintRead();

  const shareBtn = shareButton(a);

  const font = (d) => async () => {
    settings = await OPDB.saveSettings({ fontScale: Math.min(1.6, Math.max(0.8, +(settings.fontScale + d).toFixed(2))) });
    applyAppearance();
  };

  const content = h('div', { class: 'content', lang: a.lang || null });
  pictures.fill(content, a.content);
  const lead = a.image && !a.media && !a.content.includes(a.image) ? pictures.lead(a.image) : null;

  // Limited access (the site blocks its pages): the teaser, and once, when it's first
  // opened online, the server's one plain try at the whole article.
  const limitedNote = site(a.siteId)?.limited && !a.full ? h('p', { class: 'limited-note', 'aria-live': 'polite' }) : null;
  const sayLimited = () => limitedNote.replaceChildren(t('Limited access: this site shares only the start of its articles.'), ' ',
    h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, t('Read the rest on the site ↗')));
  if (limitedNote) {
    sayLimited();
    // Blocked before: again after a few hours (the site may have been permitted a browser since).
    if (Date.now() - (a.wholeTriedAt || 0) > 6 * 3600e3 && navigator.onLine) {
      const wait = waitNote('article');
      wait.show(t('Loading the whole article…'), 300);
      (async () => {
        let out;
        try {
          const res = await fetch(`api/article/full?id=${encodeURIComponent(id)}`, { method: 'POST' });
          out = res.ok ? await res.json() : null; // an error isn't a try: next time it asks again
        } catch { out = null; }
        wait.done();
        if (out?.state === 'full' && out.article) {
          const w = out.article;
          await OPDB.updateArticle(id, { content: w.content, excerpt: w.excerpt, byline: w.byline, image: w.image, wordCount: w.wordCount, full: true, wholeTriedAt: Date.now() });
          if (!limitedNote.isConnected) return;
          if (w.content === a.content) { limitedNote.remove(); return; } // this copy is the whole one already
          const ready = showNote('article', t('The whole article is here.'), { label: t('Reload article'), onclick: () => renderArticle(id) });
          addEventListener('hashchange', () => ready.remove(), { once: true }); // about this page only
          return;
        }
        // Tried: blocked (or not one): the teaser stays.
        if (out?.state === 'blocked' || out?.state === 'no') await OPDB.updateArticle(id, { wholeTriedAt: Date.now() });
      })();
    }
  }
  const player = a.media ? mediaPlayer(a) : null;
  if (a.media?.type.startsWith('video')) pictures.poster(player, a.image);


  const reader = h('article', { class: 'reader' },
    h('div', { class: 'reader-tools' },
      readerBack(),
      h('div', { class: 'group' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Smaller text'), onclick: font(-0.1) }, 'A−'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Larger text'), onclick: font(0.1) }, 'A+'),
        shareBtn,
        readBtn,
        starBtn)),
    h('div', { class: 'kicker', lang: siteLang(a.siteId) }, siteName(a.siteId)),
    h('h1', { lang: a.lang || null }, a.title),
    h('div', { class: 'byline' }, [a.byline, new Date(a.publishedAt).toLocaleString(OPI18N.locale, { dateStyle: 'medium', timeStyle: 'short' }), a.media ? lengthLabel(a) : t('{n} min read', { n: readMins(a) })].filter(Boolean).join(' · ')),
    pictures.link(),
    lead,
    player,
    a.media ? offlineStatus(a) : null,
    allEpisodesLink(a.siteId),
    content,
    limitedNote,
    // The end of the article: the top row's Back, Share and Star again, and the vote.
    ((v) => h('div', { class: 'reader-tools bottom' },
      readerBack(),
      h('div', { class: 'group' }, v.yes, v.no, shareButton(a), starButton(),
        // › as a swipe left does: marked read, on to the next unread item.
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('Mark as read and open the next unread'), title: t('Mark as read · next unread'), onclick: doneAndNext },
          svg('M9 5l7 7-7 7')))))(voteButtons(a)),
    h('div', { class: 'reader-foot' },
      h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, t('Open original ↗'))));
  // Swipe left: marked read, on to the next unread item (or back to the list).
  // Swipe right: star it, or unstar it (as the ★ buttons do).
  $view.replaceChildren(reader);
  swipeArticle(reader, { onLeft: doneAndNext, onRight: toggleStar, starred: () => a.starred });
  hideBroken($view);
  swipeHint(reader);
  scrollTo(0, 0);
  followReading(a.media ? null : content);
}

/** Open the share sheet (or copy) for a link; needs a fresh tap. */
async function shareLink(title, link) {
  if (navigator.share) {
    try { await navigator.share({ title, url: link }); } catch (e) { if (e.name !== 'AbortError') toast(t('Could not share: {error}', { error: e.message })); }
    return;
  }
  try { await navigator.clipboard.writeText(link); toast(t('Link copied')); } catch { prompt(t('Copy this link'), link); }
}

/**
 * Share: a link to the item alone (server page a/<id>/<slug>), for anyone.
 * An episode the server hasn't downloaded is fetched there first, so the link
 * plays from this server; `onReady` hears when it has it.
 */
function shareButton(a, onReady) {
  return h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': t('Share'), title: t('Share a link to this'),
    onclick: () => (a.preview ? prepareShare(a, onReady)
      : shareLink(a.title, new URL(articlePath(a), document.baseURI).href)), // without a slug, a/<id>: the server adds it
  }, svg(SHARE));
}

/** "Preparing to share…": the server downloads the episode, with a progress bar, then Share. */
function prepareShare(a, onReady) {
  if (!navigator.onLine) { toast(t('Connect to the internet to share')); return; }
  document.querySelector('.sheet-backdrop')?.remove();
  let stopped = false, timer = null;
  const close = () => { stopped = true; clearTimeout(timer); box.remove(); };
  const fill = h('span');
  const bar = h('div', { class: 'share-bar indeterminate' }, fill);
  const label = h('p', { class: 'hint' }, t('Asking the server for it…'));
  const title = h('h2', {}, t('Preparing to share…'));
  const actions = h('div', { class: 'sheet-actions' }, h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Cancel')));
  const box = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === box) close(); } },
    h('div', { class: 'sheet share-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Preparing to share') },
      title, h('p', {}, a.title), bar, label, actions));
  document.body.append(box);
  const set = (pct, text) => {
    bar.classList.toggle('indeterminate', pct == null);
    fill.style.width = pct == null ? '' : `${Math.round(pct)}%`;
    label.textContent = text;
  };
  const poll = async () => {
    if (stopped) return;
    let st;
    try {
      const r = await fetch('api/episodes/prepare', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [a.id] }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      st = (await r.json()).states[a.id];
    } catch (e) { set(null, navigator.onLine ? t('Trying again… ({error})', { error: e.message }) : t('Waiting for a connection…')); timer = setTimeout(poll, 4000); return; }
    if (stopped) return;
    if (st?.state === 'ready' && st.article) {
      const link = new URL(articlePath(st.article), document.baseURI).href;
      title.textContent = t('Ready to share');
      set(100, t('It plays from your server now.'));
      actions.replaceChildren(
        h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Close')),
        h('button', { class: 'btn', type: 'button', onclick: async () => { await shareLink(a.title, link); close(); } }, t('Share')));
      actions.lastChild.focus();
      onReady?.(st.article);
      return;
    }
    if (st?.state === 'failed' || st?.state === 'unknown' || !st) {
      title.textContent = t('Can’t share this episode');
      set(0, st?.error ? t('The server couldn’t get it: {error}', { error: st.error }) : t('The server doesn’t list it any more.'));
      return;
    }
    // preparing: in line, downloading (bytes) or making the smaller versions
    if (st.position > 1) set(null, t.n(st.position - 1, 'Waiting: {n} episode ahead', 'Waiting: {n} episodes ahead'));
    else if (st.phase === 'downloading') set(st.total ? 5 + 80 * st.bytes / st.total : null, t('Downloading to the server… {got}', { got: st.total ? t('{got} of {size}', { got: mb(st.bytes), size: mb(st.total) }) : mb(st.bytes) }));
    else if (st.phase === 'converting') set(85 + 15 * st.step / st.steps, t('Almost ready: making the smaller versions…'));
    else set(null, t('Starting…'));
    timer = setTimeout(poll, 2000);
  };
  poll();
}

/** "Saved for offline" line under the player, or a Download button. */
/**
 * "Should more people read this?" with 👍 and 👎 at the end of an article. The
 * vote is kept on the phone and sent when online; tapping it again takes it back.
 */
function voteButtons(a) {
  const kind = siteKind(a.siteId);
  const question = kind === 'video' ? t('Should more people watch this video?')
    : kind === 'podcast' ? t('Should more people listen to this episode?')
    : t('Should more people read this article?');
  let current = 0;
  // No text beside them: the question is their tooltip and what screen readers say.
  const btn = (v, icon, label) => h('button', {
    class: 'icon-btn vote-btn', type: 'button', 'aria-label': `${question} ${label}`, title: `${question} ${label}`, 'aria-pressed': 'false', 'data-vote': String(v),
    onclick: async () => { current = current === v ? 0 : v; show(); await OPSync.vote(a.id, current); },
  }, icon);
  const yes = btn(1, svg(THUMB_UP), t('Yes')), no = btn(-1, svg(THUMB_DOWN), t('No'));
  const show = () => { for (const b of [yes, no]) b.setAttribute('aria-pressed', String(Number(b.dataset.vote) === current)); };
  const load = () => OPSync.votes().then((all) => { current = all[a.id]?.vote || 0; show(); });
  load();
  // Voted on another device of the account.
  const changed = () => { if (yes.isConnected) load(); else removeEventListener('op-votes', changed); };
  addEventListener('op-votes', changed);
  return { question, yes, no };
}

function offlineStatus(a) {
  const box = h('div', { class: 'offline-status' });
  const show = async () => {
    const size = mb(OPSync.mediaSize(a, settings));
    if (!OPSync.hasCache) {
      box.replaceChildren(t('Videos and podcasts can only be saved for offline when the app is opened over HTTPS.'));
      return;
    }
    const saved = await OPSync.cachedMediaBytes(a);
    if (saved) {
      box.className = 'offline-status ok';
      box.replaceChildren(t('✓ Saved on this device ({size}) — plays without internet', { size: mb(saved) }));
      return;
    }
    box.className = 'offline-status';
    const now = await OPDB.getArticle(a.id), gone = now?.fileDeleted && now.finished; // not one brought back by Restore
    const btn = h('button', { class: 'btn', type: 'button' }, t('Download for offline ({size})', { size }));
    btn.addEventListener('click', async () => {
      if (!navigator.onLine) { toast(t('Connect to the internet to download')); return; }
      btn.disabled = true;
      const note = progressNote('download-' + a.id);
      try {
        await OPSync.downloadMedia(a, (bytes, total) => { note.set(t('Downloading… {got}', { got: t('{got} of {size}', { got: mb(bytes), size: total ? mb(total) : size }) })); });
        await OPDB.updateArticle(a.id, OPSync.KEEP_AGAIN);
        note.done();
        toast(t('Saved — it now plays offline'));
      } catch (e) {
        note.done();
        toast(t('Download failed: {error}', { error: e.message }), 6000);
      }
      show();
    });
    box.replaceChildren(h('span', {}, (gone ? t('Deleted from this device after you finished it — needs internet to play.') : t('Not saved on this device yet — needs internet to play.')) + ' '), btn);
  };
  show();
  return box;
}

/** Video/audio element that resumes where you stopped. */
function mediaPlayer(a) {
  const isVideo = a.media.type.startsWith('video');
  const el = h(isVideo ? 'video' : 'audio', {
    class: 'player', controls: true, preload: 'metadata', playsinline: true,
    src: a.media.url,
  });
  let saved = 0;
  const save = () => {
    const pos = el.currentTime;
    if (Math.abs(pos - saved) < 5 && !el.paused && !el.ended) return;
    saved = pos;
    // Finished: to the end, or to its last bit (5%, a minute at most), where the credits are.
    const finished = el.ended || (!el.seeking && el.duration - pos < Math.min(60, el.duration * 0.05));
    if (finished) finishedOne = true;
    OPDB.updateArticle(a.id, { position: el.ended ? 0 : pos, ...(finished ? { finished } : {}) });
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

/* ---------- search ---------- */

/** Text for matching: lower case, no accents, ς as σ (as the server folds it). */
const fold = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

/** Search waits for this many letters, and for a pause in typing (Enter searches at once). */
const SEARCH_MIN = 3, SEARCH_PAUSE_MS = 600;
const added = (id) => settings.sites.includes(id);
const addSite = async (id) => {
  if (!added(id)) settings = await OPDB.saveSettings({ sites: [...settings.sites, id] });
};

/** The articles and episodes a search finds: { found: { articles, episodes }, offline }. Offline, only what this device has. */
async function searchAll(text, topic) {
  let found, offline = !navigator.onLine;
  if (!offline) {
    try {
      const r = await fetch(topic ? 'api/search?topic=' + encodeURIComponent(topic.id) : 'api/search?q=' + encodeURIComponent(text));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      found = await r.json();
    } catch { offline = true; }
  }
  if (offline) { // this device's articles
    const ofTopic = topic && new Set(catalog.filter((s) => s.topics?.some((x) => x.id === topic.id)).map((s) => s.id));
    const words = fold(text).match(/[\p{L}\p{N}]+/gu) || [];
    const has = (hay) => words.every((w) => hay.includes(w));
    found = {
      articles: (await OPDB.listArticles()).filter((a) => (ofTopic ? ofTopic.has(a.siteId) : has(fold(a.title) + ' ' + (a.slug || '').replaceAll('-', ' ')))).slice(0, 50),
    };
  }
  return { found, offline };
}

/** Open a result: this device's copy, or the server's (asking to add its source first). */
async function openResult(a) {
  if (await OPDB.getArticle(a.id)) { location.hash = `#/${articlePath(a)}`; return; }
  // Podcasts and videos open on their own page, with a button to keep them offline.
  if (a.episode || a.media) { location.hash = `#/e/${a.id}`; return; }
  if (!added(a.siteId)) {
    const ok = await ask(h('div', {}, t.parts('{source} isn’t one of your sources. Add it to read this article, and get its new articles each time you sync?',
      { source: h('strong', { lang: siteLang(a.siteId) }, siteName(a.siteId)) })), t('Add and open'));
    if (!ok) return;
    await addSite(a.siteId);
    toast(addedText(siteName(a.siteId)));
    syncSources([a.siteId]);
  }
  try {
    const r = await fetch('api/article?id=' + encodeURIComponent(a.id));
    if (!r.ok) throw new Error(r.status === 404 ? t('it is no longer on the server') : 'HTTP ' + r.status);
    await OPDB.addArticles([(await r.json()).article]);
    location.hash = `#/${articlePath(a)}`;
  } catch (e) {
    toast(t('Could not open it: {error}', { error: navigator.onLine ? e.message : t('you are offline') }));
  }
}

/**
 * The search page (the magnifier, or Ctrl+K): the sources, narrowed by name as you
 * type, then the server's articles by title. One of your sources opens its articles;
 * another can be added. Results from a source this device hasn't added ask to add it
 * first. Offline, only this device's articles are searched.
 */
async function renderSearch() {
  const may = await imagesToShow();
  if (leftPage('search')) return;
  const input = h('input', {
    type: 'search', class: 'search-input', placeholder: t('Search titles and sources'), 'aria-label': t('Search'),
    autocomplete: 'off', enterkeyhint: 'search', value: sessionStorage.getItem('search') || '',
  });
  const sources = h('div', { class: 'search-sources' }), results = h('div', { class: 'search-results' });
  $view.replaceChildren(h('div', { class: 'search' }, input, sources, results));

  let timer = null, seq = 0;
  const run = async () => {
    if (!input.isConnected) return; // left the page meanwhile
    const text = input.value.trim();
    sessionStorage.setItem('search', input.value);
    const mine = ++seq;
    if (fold(text).replace(/[^\p{L}\p{N}]/gu, '').length < SEARCH_MIN) { results.replaceChildren(h('p', { class: 'hint' }, t('Type at least three letters. Greek works with or without accents, and in Latin letters too. Podcast episodes are searched too, downloaded or not.'))); return; }
    const topic = topicTyped(text);
    if (text.startsWith('#') && !topic) { results.replaceChildren(); return; } // one of those above, once it's pressed or typed whole
    const { found, offline } = await searchAll(text, topic);
    if (mine !== seq) return; // a newer search is on its way
    showResults(found, offline);
  };
  const HINT = () => h('p', { class: 'hint' }, t('Search article titles on the server, and the sources you can add.'));
  input.addEventListener('input', () => {
    clearTimeout(timer);
    showSources(); // at once: this device has the list
    if (input.value.trim()) timer = setTimeout(run, SEARCH_PAUSE_MS);
    else { seq++; sessionStorage.removeItem('search'); results.replaceChildren(); }
  });
  // ↓ and ↑ go through the sources and articles, Enter opens or adds.
  $view.firstChild.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || e.ctrlKey || e.metaKey || e.altKey) return;
    const stops = [input, ...$view.querySelectorAll('.search-sources button:not(:disabled), .search-results .item a')];
    const at = stops.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    stops[Math.min(stops.length - 1, Math.max(0, at + step))].focus();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); input.blur(); } });

  /** The sources that match, or all of them: yours open on the home page, the others can be added. */
  function showSources() {
    const text = input.value.trim(), found = matchSources(text);
    const topics = topicTyped(text) ? [] : !text ? topicsOf(catalog.filter(available)) : topicsLike(text);
    const chip = (x) => h('button', { class: 'chip', type: 'button', onclick: () => { input.value = hashtag(x); clearTimeout(timer); showSources(); run(); scrollTo(0, 0); } }, hashtag(x), h('small', {}, x.n));
    const opener = (s) => h('button', { class: 'source-open', type: 'button', onclick: () => goToSource(s.id) }, ...face(s));
    const face = (s) => [sourceFace(s.id), h('span', { class: 'label' }, h('span', {}, flag(s), h('span', { lang: s.lang }, s.name)), about(s) ? h('small', { lang: s.lang }, about(s)) : null)];
    const row = (s) => {
      if (added(s.id)) return h('div', { class: 'row' }, opener(s));
      const name = h('span', { class: 'source-open' }, ...face(s));
      const btn = h('button', { class: 'icon-btn add-btn', type: 'button', 'aria-label': `${t('Add')}: ${s.name}`, title: t('Add') }, svg(PLUS));
      btn.addEventListener('click', async () => {
        await addSite(s.id);
        navigator.storage?.persist?.();
        const open = opener(s);
        name.replaceWith(open);
        if (document.activeElement === btn) open.focus({ preventScroll: true }); // the button goes off
        btn.replaceChildren(svg(TICK)); btn.disabled = true; btn.title = t('Added'); btn.setAttribute('aria-label', `${t('Added')}: ${s.name}`);
        toast(addedText(s.name));
        syncSources([s.id]);
      });
      return h('div', { class: 'row' }, name, btn);
    };
    const group = (label, l) => (l.length ? [h('h2', { class: 'section-title' }, label), h('div', { class: 'panel' }, l.map(row))] : []);
    sources.replaceChildren(...(text ? [] : [HINT()]),
      ...(topics.length ? [h('h2', { class: 'section-title' }, t('Topics')), h('div', { class: 'chips topics' }, topics.map(chip))] : []),
      ...group(t('Your sources'), found.filter((s) => added(s.id))), ...group(t('More sources'), found.filter((s) => !added(s.id))));
  }

  function showResults({ articles, episodes = [] }, offline) {
    // Podcast episodes not downloaded yet go in with the rest, newest first.
    articles = [...articles, ...episodes].sort((x, y) => (y.publishedAt || 0) - (x.publishedAt || 0));
    const list = h('ul', { class: 'list' }, articles.map((a) => {
      const link = h('a', { href: `#/${articlePath(a)}` },
        h('div', {},
          h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), a.publishedAt ? h('span', {}, ago(a.publishedAt)) : null,
            a.media ? h('span', {}, `· ${a.media.type.startsWith('video') ? '▶' : '♪'}${a.media.duration ? ' ' + clock(a.media.duration) : ''}`) : null,
            a.episode ? h('span', { class: 'not-added' }, t('not downloaded')) : null,
            added(a.siteId) ? null : h('span', { class: 'not-added' }, t('not added'))),
          h('h2', { lang: a.lang || siteLang(a.siteId) }, a.title)),
        may(a.image) ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async' }) : null);
      link.addEventListener('click', (e) => { e.preventDefault(); openResult(a); });
      return h('li', { class: 'item' + (may(a.image) ? '' : ' noimg') }, link);
    }));
    results.replaceChildren(
      offline ? h('p', { class: 'hint' }, t('Offline: searching only the articles on this device.')) : '',
      articles.length ? h('h2', { class: 'section-title' }, articles.some((a) => a.media) ? t('Articles and episodes') : t('Articles')) : '',
      articles.length ? list : (sources.childElementCount ? '' : h('div', { class: 'empty' }, h('h2', {}, t('Nothing found')), h('p', {}, t('Search looks at article titles and source names.')))));
    hideBroken(results);
  }

  showSources();
  if (input.value.trim()) run();
  input.focus();
  if (selectSearch) input.select();
  selectSearch = false;
  if (!catalog.length && await refreshCatalog() && input.isConnected) showSources();
}

/**
 * A podcast episode or video this device doesn't have, from search: its notes,
 * a player when the server has the file, and Download for offline. Downloading
 * goes the way of a show page's Download (the server fetches it first if
 * needed) and keeps it on the device; then this becomes the usual reader.
 */
let episodeListener = null;
async function renderEpisode(id) {
  if (episodeListener) { removeEventListener('op-picks', episodeListener); episodeListener = null; }
  const toReader = async () => {
    const mine = await OPDB.getArticle(id);
    if (mine && !mine.later && !OPSync.pickState.has(id)) { location.replace(`#/${articlePath(mine)}`); return true; }
    return false;
  };
  if (await toReader()) return;
  $view.replaceChildren();
  const wait = waitNote('article');
  wait.show(t('Loading…'), 300);
  const here = () => route().name === 'episode' && route().id === id;
  let a, pictures;
  try {
    const r = await fetch('api/episode?id=' + encodeURIComponent(id));
    if (!r.ok) throw new Error(r.status === 404 ? t('It is no longer on the server.') : 'HTTP ' + r.status);
    a = (await r.json()).article;
    pictures = await articlePictures();
    wait.done();
    if (!here()) return;
  } catch (e) {
    wait.done();
    if (!here()) return;
    $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, t('Can’t open this episode')),
      h('p', {}, navigator.onLine ? e.message : t('Connect to the internet to open it.')), h('a', { class: 'btn', href: '#/search' }, t('Back to search'))));
    return;
  }
  const isVideo = a.media?.type?.startsWith('video');
  const size = a.preview ? a.media.bytes : OPSync.mediaSize(a, settings);
  const box = h('div', { class: 'offline-status' });
  let note = null; // how far its download is, while this page is open
  const noteOver = () => { note?.done(); note = null; };
  addEventListener('hashchange', noteOver, { once: true });
  const paint = () => {
    const st = OPSync.pickState.get(id);
    if (!st || st.state === 'failed') noteOver();
    if (!st) {
      const btn = h('button', { class: 'btn', type: 'button' }, size ? t('Download for offline ({size})', { size: mb(size) }) : t('Download for offline'));
      btn.addEventListener('click', () => {
        if (!navigator.onLine) { toast(t('Connect to the internet to download')); return; }
        OPSync.pick([id]);
      });
      box.className = 'offline-status';
      box.replaceChildren(h('span', {}, (a.preview ? t('Not downloaded yet.') : t('Not saved on this device yet.')) + ' '), btn);
    } else if (st.state === 'failed') {
      const btn = h('button', { class: 'btn', type: 'button', onclick: () => OPSync.pick([id]) }, t('Try again'));
      box.replaceChildren(h('span', {}, t('Download failed: {error}', { error: st.error }) + '. '), btn);
    } else {
      const what = st.state === 'waiting' ? t('Waiting for a connection…') : st.state === 'preparing'
        ? (st.position > 1 ? t('The server is getting it ({n} ahead)…', { n: st.position - 1 }) : t('The server is getting it…'))
        : t('Downloading… {got}', { got: st.size ? t('{got} of {size}', { got: mb(st.bytes || 0), size: mb(st.size) }) : mb(st.bytes || 0) });
      (note ||= progressNote('download')).set(what);
      box.replaceChildren(h('button', { class: 'btn secondary', type: 'button', onclick: () => OPSync.unpick([id]) }, t('Cancel')));
    }
  };
  episodeListener = async () => {
    if (route().name !== 'episode' || route().id !== id) { removeEventListener('op-picks', episodeListener); episodeListener = null; return; }
    if (!(await toReader())) paint();
  };
  addEventListener('op-picks', episodeListener);
  paint();

  const content = h('div', { class: 'content', lang: a.lang || null });
  pictures.fill(content, a.content || '');
  // Plays online: from this server when it has the file, else from the podcast's own host.
  const src = a.media?.url || a.media?.streamUrl;
  const player = src ? h(isVideo ? 'video' : 'audio', { class: 'player', controls: true, preload: 'metadata', playsinline: true, src }) : null;
  if (isVideo && player) pictures.poster(player, a.image);
  const lead = a.image && (!isVideo || !player) ? pictures.lead(a.image) : null;
  $view.replaceChildren(h('article', { class: 'reader' },
    h('div', { class: 'reader-tools' },
      // Back where it was opened from: search, or a show's episodes.
      h('a', { class: 'icon-btn', href: '#/search', 'aria-label': t('Back'), title: t('Back'), onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, svg('M15 5l-7 7 7 7')),
      h('div', { class: 'group' }, shareButton(a, () => { if (route().name === 'episode' && route().id === id) renderEpisode(id); }))),
    h('div', { class: 'kicker', lang: siteLang(a.siteId) }, siteName(a.siteId)),
    h('h1', { lang: a.lang || null }, a.title),
    h('div', { class: 'byline' }, [a.publishedAt ? new Date(a.publishedAt).toLocaleDateString(OPI18N.locale, { dateStyle: 'medium' }) : null,
      a.media?.duration ? `${isVideo ? '▶' : '♪'} ${clock(a.media.duration)}` : null].filter(Boolean).join(' · ')),
    pictures.link(),
    lead,
    player,
    player ? null : h('p', { class: 'hint' }, t('This one plays once it is downloaded.')),
    box,
    allEpisodesLink(a.siteId),
    content,
    h('div', { class: 'reader-foot' }, h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, t('Open original ↗')))));
  hideBroken($view);
  scrollTo(0, 0);
}

/** A small dialog: resolves true for `yes`, false for Cancel. */
function ask(message, yes) {
  return new Promise((resolve) => {
    const close = (v) => { box.remove(); resolve(v); };
    const box = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === box) close(false); }, onkeydown: (e) => { if (e.key === 'Escape') close(false); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
        message,
        h('div', { class: 'sheet-actions' },
          h('button', { class: 'btn secondary', type: 'button', onclick: () => close(false) }, t('Cancel')),
          h('button', { class: 'btn', type: 'button', onclick: () => close(true) }, yes))));
    document.body.append(box);
    box.querySelector('.sheet-actions .btn:last-child').focus();
  });
}

/* ---------- Ctrl+K: search ---------- */

const SEARCH_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';
let selectSearch = false; // the page opens with its text selected, to type over
// By the key's place, not its letter: it types κ with a Greek keyboard.
addEventListener('keydown', (e) => {
  if (e.code !== 'KeyK' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  e.preventDefault(); // some browsers go to their address bar
  if (document.querySelector('.sheet-backdrop')) return;
  const input = $view.querySelector('.search-input');
  if (route().name === 'search' && input) { scrollTo(0, 0); input.focus(); input.select(); }
  else { selectSearch = true; location.hash = '#/search'; }
});

/** Greek letters as Latin ones, so a name is found typed in either alphabet (nea, νεα). */
const LATIN = { α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o' };
const latin = (text) => fold(text).replace(/[α-ω]/g, (c) => LATIN[c] || c);

/** What sources are about, by the one most are: [{ id, en, el, n }]. */
const topicsOf = (list) => {
  const all = new Map();
  for (const s of list) for (const x of s.topics || []) all.set(x.id, { ...x, n: (all.get(x.id)?.n || 0) + 1 });
  return [...all.values()].sort((x, y) => y.n - x.n || hashtag(x).localeCompare(hashtag(y)));
};
const hashtag = (x) => '#' + (x[OPI18N.lang] || x.en);
const topicNames = (x) => [x.en, x.el].filter(Boolean).map(latin);
/** The topic that is what was typed, '#science'; null when it's something else. */
const topicTyped = (text) => { const w = /^\s*#(.+?)\s*$/.exec(text)?.[1]; return w ? topicsOf(catalog.filter(available)).find((x) => topicNames(x).includes(latin(w))) || null : null; };
/** Those that start with what was typed, with or without its #. */
const topicsLike = (text) => { const w = latin(text.trim().replace(/^#/, '')); return w.length < (text.trim().startsWith('#') ? 1 : 3) ? [] : topicsOf(catalog.filter(available)).filter((x) => topicNames(x).some((n) => n.startsWith(w))); };

/** The sources whose name, id or site has all the words typed, or whose topic starts with them, best first: yours, then those starting with them. `wide`: also in what they are about, after those; yours not first. */
function matchSources(text, wide = false) {
  const typed = topicTyped(text), tag = text.trim().startsWith('#');
  const like = typed ? [typed.id] : topicsLike(text).map((x) => x.id);
  const about = (s) => (s.topics || []).some((x) => like.includes(x.id));
  const words = latin(text).match(/[\p{L}\p{N}]+/gu) || [];
  const on = (s) => wide || settings.sites.includes(s.id);
  const has = (s, more) => { const all = latin([s.name, s.short, s.custom ? '' : s.id, host(s), more].join(' ')); return words.every((w) => all.includes(w)); };
  const rank = (s) => {
    const names = [s.name, s.short, s.custom ? '' : s.id].map(latin), first = words[0] || '';
    return (on(s) ? 0 : 4) + (!tag && !has(s) ? 8 : 0) + (names.some((n) => n.startsWith(first)) ? 0 : names.some((n) => n.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(first))) ? 1 : 2);
  };
  const host = (s) => { try { const x = new URL(s.url).hostname.replace(/^www\./, ''); return /youtube/.test(x) ? '' : x; } catch { return ''; } };
  return catalog.filter((s) => available(s) && (tag && words.length ? about(s) : has(s, wide ? s.description : '') || about(s)))
    .map((s, i) => [s, rank(s), i]).sort((x, y) => x[1] - y[1] || x[2] - y[2]).map(([s]) => s);
}

/** Show one source's articles on the home page; none: everyone's. */
function goToSource(id) {
  if (id) sessionStorage.setItem('filter', id); else sessionStorage.removeItem('filter');
  if (id) sessionStorage.setItem('chip', 'unread'); // all of it, whatever chip was in use
  document.querySelector('.note-bar[data-kind="synced"]')?.remove(); // it led here
  sessionStorage.setItem('scroll', '0');
  if (route().name === 'home') { scrollTo(0, 0); render(); } else location.hash = '#/';
}

/* ---------- a podcast's episodes ---------- */

let showListener = null;

/** Every episode a podcast has: pick which to download, or all. */
async function renderShow(siteId) {
  const s = site(siteId);
  if (!s) { $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, t('Not found')), h('a', { class: 'btn', href: '#/sources' }, t('Back')))); return; }
  const back = h('a', { class: 'icon-btn', href: '#/sources', 'aria-label': t('Back'), title: t('Back'), onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, svg('M15 5l-7 7 7 7'));
  const box = h('div', {});
  $view.replaceChildren(...[
    h('div', { class: 'stats-head' }, back, h('h2', { class: 'section-title', lang: s.lang }, flag(s), s.name)),
    about(s) ? h('p', { class: 'hint', lang: s.lang }, about(s)) : null,
    box].filter(Boolean));

  let list;
  const wait = waitNote('list');
  wait.show(s.kind === 'video' ? t('Loading videos…') : t('Loading episodes…'), 300); // most lists come sooner: no flash
  try { list = await OPSync.episodes(siteId); } catch {
    wait.done();
    if (!box.isConnected) return;
    box.replaceChildren(h('p', { class: 'hint' }, navigator.onLine ? t('Could not load the episodes from the server.') : t('The full list of episodes needs a connection.')));
    return;
  }
  if (!list.listing || list.length) wait.done();
  if (route().name !== 'show' || !box.isConnected) { wait.done(); return; }

  // Size at the chosen quality: the feed gives the full size; smaller versions
  // are about 64 kbps (medium) and 32 kbps (low). Unknown: the show's average.
  const q = OPSync.quality(settings);
  const known = list.filter((e) => e.bytes || e.duration);
  const avgSecs = known.length ? known.reduce((t, e) => t + (e.duration || e.bytes / 16000), 0) / known.length : 3600;
  const secs = (e) => e.duration || (e.bytes ? e.bytes / 16000 : avgSecs); // ~128 kbps when only the size is known
  // Videos (360p): about 48 KB a second, 32 medium, 17 low.
  const video = s.kind === 'video';
  const size = (e) => video ? (e.bytes || secs(e) * ({ high: 48000, medium: 32000, low: 17000 }[q] || 32000))
    : q === 'high' ? (e.bytes || secs(e) * 16000) : secs(e) * (q === 'medium' ? 8000 : 4000);

  const onDevice = new Map(); // id -> article
  const refreshDevice = async () => {
    onDevice.clear();
    for (const a of await OPDB.listArticles()) if (a.siteId === siteId && a.media && await OPSync.isMediaCached(a)) onDevice.set(a.id, a);
  };
  await refreshDevice();

  const cells = new Map(); // id -> action cell
  const paintRow = (e) => {
    const cell = cells.get(e.id);
    const st = OPSync.pickState.get(e.id);
    if (onDevice.has(e.id) && !st) {
      cell.replaceChildren(h('span', { class: 'ep-ok' }, t('✓ On device')),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: async () => { await OPSync.removeEpisode(e.id); onDevice.delete(e.id); paintAll(); } }, t('Remove')));
    } else if (st?.state === 'preparing') {
      cell.replaceChildren(h('span', { class: 'ep-wait' }, st.position > 1 ? t('Server: {pos} in line', { pos: OPI18N.ordinal(st.position) }) : t('Server is getting it…')),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: () => OPSync.unpick([e.id]) }, t('Cancel')));
    } else if (st?.state === 'waiting') {
      cell.replaceChildren(h('span', { class: 'ep-wait' }, t('Waiting for a connection…')),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: () => OPSync.unpick([e.id]) }, t('Cancel')));
    } else if (st?.state === 'downloading') {
      const pct = st.size ? Math.round((st.bytes / st.size) * 100) : 0;
      cell.replaceChildren(h('span', { class: 'ep-wait' }, t('Downloading {pct}%', { pct })),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: () => OPSync.unpick([e.id]) }, t('Cancel')));
    } else {
      cell.replaceChildren(...[
        st?.state === 'failed' ? h('span', { class: 'ep-err', title: st.error || '' }, t('Failed')) : null,
        h('button', { class: 'ep-btn', type: 'button', onclick: () => { OPSync.pick([e.id]); } }, st?.state === 'failed' ? t('Retry') : t('Download')),
      ].filter(Boolean)); // replaceChildren would print a null
    }
  };
  const allBtn = h('button', { class: 'btn', type: 'button' });
  const summary = h('p', { class: 'hint' });
  const missing = () => list.filter((e) => !onDevice.has(e.id) && !OPSync.pickState.has(e.id));
  const paintAll = () => {
    list.forEach(paintRow);
    const m = missing();
    const total = m.reduce((t, e) => t + size(e), 0);
    allBtn.disabled = !m.length;
    allBtn.hidden = !list.length; // nothing listed: nothing to say about it
    allBtn.textContent = m.length ? t('Download all {n} (about {size})', { n: m.length, size: total > 2 ** 30 ? (total / 2 ** 30).toFixed(1) + ' GB' : mb(total) }) : t('All episodes are on this device');
    summary.textContent = [video ? t.n(list.length, '{n} video', '{n} videos') : t.n(list.length, '{n} episode', '{n} episodes'), t('{n} on this device', { n: onDevice.size }), t(QUALITY_LABEL[q] || q)].join(' · ');
  };
  allBtn.onclick = () => {
    const m = missing();
    const total = m.reduce((t, e) => t + size(e), 0);
    const gb = total > 2 ** 30 ? (total / 2 ** 30).toFixed(1) + ' GB' : mb(total);
    if (!confirm(t('Download {n} episodes (about {size}) to this device? Older episodes are fetched by the server first, one at a time, so this can take a while.', { n: m.length, size: gb }))) return;
    OPSync.pick(m.map((e) => e.id));
  };

  const ul = h('ul', { class: 'episodes' }, list.map((e) => {
    const cell = h('div', { class: 'ep-action' });
    cells.set(e.id, cell);
    return h('li', { 'data-id': e.id },
      h('div', { class: 'ep-text' },
        // The episode's page (its notes, and the player once it's here; the reader if on this device).
        h('a', { class: 'ep-title', href: `#/e/${e.id}`, 'aria-label': t('Open {title}', { title: e.title }) },
          h('b', { lang: s.lang }, e.title, h('span', { class: 'ep-open', 'aria-hidden': 'true' }, svg('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5')))),
        h('small', {}, [e.publishedAt ? new Date(e.publishedAt).toLocaleDateString(OPI18N.locale) : null, e.duration ? clock(e.duration) : null, `~${mb(size(e))}`].filter(Boolean).join(' · '))),
      cell);
  }));
  // Nothing listed (yet): a line saying so, no Download all, count or empty panel.
  const none = () => box.replaceChildren(h('p', { class: 'hint' }, video ? t('No videos listed yet.') : t('No episodes listed yet.')));
  if (!list.length && list.listing) {
    // The server is reading the list now: still loading; ask again every few seconds, then offer Reload.
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      if (route().name !== 'show' || route().id !== siteId || !box.isConnected) { wait.done(); return; }
      let again;
      try { again = await OPSync.episodes(siteId); } catch { continue; }
      if (again.length) {
        wait.done();
        showNote('list', video ? t('The list of videos is ready.') : t('The list of episodes is ready.'),
          { label: t('Reload'), onclick: () => { if (route().name === 'show' && route().id === siteId) renderShow(siteId); else location.hash = '#/show/' + siteId; } });
        return;
      }
      if (!again.listing) break;
    }
    wait.done(); none(); return;
  }
  if (!list.length) { none(); return; }
  box.replaceChildren(h('div', { class: 'actions show-actions' }, allBtn), summary, h('div', { class: 'panel' }, ul));
  paintAll();
  // Coming from search: show the episode asked for.
  const focus = sessionStorage.getItem('focusEpisode');
  if (focus) {
    sessionStorage.removeItem('focusEpisode');
    const li = ul.querySelector(`li[data-id="${CSS.escape(focus)}"]`);
    if (li) { li.classList.add('focus'); li.scrollIntoView({ block: 'center' }); }
  }

  // Follow downloads while the page is open.
  if (showListener) removeEventListener('op-picks', showListener);
  let pending = false;
  showListener = async () => {
    if (route().name !== 'show') { removeEventListener('op-picks', showListener); showListener = null; return; }
    if (pending) return;
    pending = true;
    requestAnimationFrame(async () => { await refreshDevice(); paintAll(); pending = false; });
  };
  addEventListener('op-picks', showListener);
}

/* ---------- admin area (ADMIN_EMAILS only; the server checks): the tabs are in admin.js ---------- */

let adminCode = null;
const adminTools = () => ({
  h, t, svg, toast, showNote, waitNote, render, route, ago, mb, refreshCatalog, KINDS, CLOCK, PLUS, WARN, SOURCE_ERROR_LABEL, backupTrouble, faceOf, sourceError, turnOnAdded,
  get catalog() { return catalog; },
});
const ADMIN_TAB_LABEL = { overview: 'Overview', sources: 'Sources', ideas: 'Suggestions', backup: 'Backup' };

async function renderAdmin(tab) {
  const back = h('a', { class: 'icon-btn', href: '#/sites', 'aria-label': t('Back to settings'), title: t('Back') }, svg('M15 5l-7 7 7 7'));
  const tabs = h('div', { class: 'chips admin-tabs', role: 'tablist' }, Object.entries(ADMIN_TAB_LABEL).map(([id, label]) =>
    h('a', { class: 'chip', role: 'tab', href: id === 'overview' ? '#/admin' : `#/admin/${id}`, 'aria-pressed': String(tab === id), 'aria-selected': String(tab === id) }, t(label))));
  const box = h('div', { class: 'admin' }, h('p', { class: 'hint' }, t('Loading…')));
  $view.replaceChildren(h('div', { class: 'stats-head' }, back, h('h2', { class: 'section-title' }, t('Admin area'))), tabs, box);
  const on = tabs.querySelector('[aria-pressed=true]');
  tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2; // the open tab in sight, on a narrow screen
  if (!account?.user?.admin) { box.replaceChildren(h('p', { class: 'hint' }, t('Only the admin can open this.'))); return; } // the server checks too
  if (!navigator.onLine) { box.replaceChildren(h('p', { class: 'hint' }, t('The admin area needs a connection.'))); return; }
  try {
    // Its code comes only now: hardly anyone opens this page.
    adminCode ||= await import(`./admin.js?v=${APP_VERSION}`);
    if (box.isConnected) await adminCode.drawTab(tab, box, adminTools());
  } catch (e) {
    box.replaceChildren(h('p', { class: 'hint' }, e.admin ? t('Only the admin can open this.') : t('Could not load it from the server.')));
  }
}

/* ---------- sites & settings ---------- */

/** A source the server is still importing: its first articles or episodes are on their way. */
const importingNote = (s) => h('small', { class: 'importing' }, h('span', { class: 'pending-icon' }, svg(CLOCK)),
  (s.kind || 'news') === 'news' ? t('Importing: its first articles are on their way…')
    : t('Importing: its first episodes are on their way. Videos can take a few minutes.'));

/**
 * While a source is importing, ask the server now and then; when an import ends,
 * draw the settings page again (only then, so typing there isn't cut off).
 */
let importTimer = null;
function watchImports() {
  clearTimeout(importTimer);
  // Imports that ended, of sources added here: download them now.
  const ready = [...importWait].filter((id) => !site(id)?.importing);
  for (const id of ready) importWait.delete(id);
  if (ready.length) syncSources(ready.filter((id) => site(id)));
  const ids = () => catalog.filter((s) => s.importing).map((s) => s.id).join();
  const before = ids();
  if (!before) return;
  importTimer = setTimeout(async () => {
    if ((!['sites', 'sources'].includes(route().name) && !importWait.size) || !navigator.onLine) return;
    try {
      const r = await fetch('api/sites', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      catalog = (await r.json()).sites;
      await OPDB.setMeta('catalog', catalog);
    } catch { /* try again in a while */ }
    if (['sites', 'sources'].includes(route().name) && ids() !== before) render(); else watchImports();
  }, 15000);
}

/** The source list from the server. True when it changed; a slow answer that a later one, or a removal, overtook is dropped. */
let catalogAsk = 0;
async function refreshCatalog() {
  if (!navigator.onLine) return false;
  const ask = ++catalogAsk;
  try {
    const r = await fetch('api/sites', { cache: 'no-store', signal: AbortSignal.timeout?.(20000) });
    if (!r.ok) return false;
    const { sites, moved = {} } = await r.json();
    if (ask !== catalogAsk) return false;
    const changed = JSON.stringify(sites) !== JSON.stringify(catalog);
    catalog = sites; await OPDB.setMeta('catalog', catalog);
    // A source that became another (one people added, now a default): the new one is on instead.
    const move = settings.sites.some((id) => moved[id]);
    if (move) settings = await OPDB.saveSettings({ sites: [...new Set(settings.sites.map((id) => moved[id] || id))] });
    return changed || move;
  } catch { return false; /* offline or slow: the list we have */ }
}

/** About how much a sync of each source brings to this device with the settings as they are: id -> bytes, from the server. */
let needs = {}, needsAsk = 0;
let taken = {}; // what the sources on this device really take: id -> bytes (see OPSync's measure)
const needsText = (id) => (settings.sites.includes(id) && taken[id] ? t('Uses {size}', { size: mb(Math.max(taken[id], 1e5)) })
  : needs[id] ? t('Needs ~{size}', { size: mb(Math.max(needs[id], 1e6)) }) : '');
const showNeeds = () => {
  for (const el of document.querySelectorAll('.needs')) el.textContent = needsText(el.dataset.site);
  for (const el of document.querySelectorAll('.counts')) el.textContent = countsText(catalog.find((s) => s.id === el.dataset.site));
};
let stored = []; // what is on this device: articles, and episodes with their file
async function loadStored() {
  const all = await OPDB.listArticles();
  const here = await Promise.all(all.map(async (a) => articleKind(a) === 'news' || await OPSync.cachedMediaBytes(a) > 0));
  stored = all.filter((_, i) => here[i]);
}
const COUNTED = { news: (n) => t.n(n, '{n} article', '{n} articles'), podcast: (n) => t.n(n, '{n} episode', '{n} episodes'), video: (n) => t.n(n, '{n} video', '{n} videos') };
/** "26 articles": how many of a source's are on this device. Nothing for a source that's off. */
const countsText = (s) => (s && settings.sites.includes(s.id) ? COUNTED[s.kind || 'news'](stored.filter((a) => a.siteId === s.id).length) : '');
/** The facts under "Sources" in Settings: what syncs, when it last did, and what is on this device. */
async function drawFacts(box = document.querySelector('.facts')) {
  if (!box) return;
  const last = await OPDB.getMeta('lastSync', null);
  const at = last && (last.good ?? (last.errors?.length ? null : last.at)); // before the app kept `good`
  const here = { news: 0, podcast: 0, video: 0 };
  for (const a of stored) here[articleKind(a)]++;
  // This app's own articles and files only: the browser's figure is for the whole address, with any other app on it, and falls late after deleting.
  const size = { news: 0, podcast: 0, video: 0 };
  for (const [id, n] of Object.entries(taken)) size[siteKind(id)] += n;
  const bytes = size.news + size.podcast + size.video;
  const fact = (name, ...value) => h('b', { class: 'fact', 'data-fact': name }, ...value);
  const kinds = [['news', t.n(here.news, '{n} article', '{n} articles')], ['podcast', t.n(here.podcast, '{n} podcast', '{n} podcasts')], ['video', t.n(here.video, '{n} video', '{n} videos')]];
  const bar = h('div', { class: 'space-bar', 'aria-hidden': 'true' }, kinds.filter(([k]) => size[k]).map(([k]) => {
    const part = h('i', { class: k, title: mb(Math.max(size[k], 1e5)) });
    part.style.flexGrow = size[k] / bytes;
    return part;
  }));
  box.replaceChildren(
    h('div', { class: 'space' }, fact('used', `${(bytes / 1048576).toFixed(1)} MB`), h('span', {}, t('on this device'))),
    bar,
    h('div', { class: 'space-kinds' }, kinds.map(([k, text]) => h('span', { title: mb(size[k]) }, h('i', { class: k }), h('span', { 'data-fact': k }, text)))),
    h('p', { 'data-fact': 'on' }, t.n(catalog.filter((s) => settings.sites.includes(s.id)).length, '{n} source gets synced', '{n} sources get synced')),
    h('p', { title: at ? new Date(at).toLocaleString(OPI18N.locale, { dateStyle: 'medium', timeStyle: 'short' }) : null }, t('Last successful sync') + ': ', fact('last', at ? ago(at) : t('None yet'))));
}
addEventListener('op-sizes', async () => {
  if (!['sites', 'sources'].includes(route().name)) return;
  taken = await OPDB.getMeta('siteBytes', {}); await loadStored();
  showNeeds(); drawFacts();
});
async function loadNeeds() {
  const ask = ++needsAsk;
  try {
    const r = await fetch('api/storage', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout?.(20000),
      body: JSON.stringify({ sites: catalog.filter((s) => settings.downloadMedia || (s.kind || 'news') === 'news').map((s) => s.id), quality: OPSync.quality(settings),
        images: settings.downloadImages !== false, inlineImageDays: settings.inlineImageDays ?? 2, keepDays: settings.keepDays, keepEpisodes: settings.keepEpisodes, keepVideos: settings.keepVideos ?? settings.keepEpisodes }) });
    if (!r.ok || ask !== needsAsk) return;
    const { sizes } = await r.json();
    if (ask !== needsAsk) return; // a setting changed meanwhile: that answer is on its way
    needs = sizes;
    showNeeds();
  } catch { /* offline: the last ones, if any */ }
}

/** What the sources take on this device and how much of them is here, for their rows. */
async function loadSizes() {
  await loadStored();
  const sized = await OPDB.getMeta('siteBytes', null);
  taken = sized || {};
  if (!sized && stored.length) OPSync.measureSoon(); // synced before the app kept sizes
}

/** A source in a list: its icon, flag, name, address, what it is, how much of it is here, its own sync button and its switch. `after`: once it's turned on or off. */
function siteRow(s, after) {
  const desc = about(s) ? h('small', { class: 'about', lang: s.lang }, about(s)) : null;
  const all = s.kind === 'podcast' || s.kind === 'video' ? h('a', { class: 'row-link', href: `#/show/${s.id}` }, s.kind === 'video' ? t('All videos ›') : t('All episodes ›')) : null;
  const host = new URL(s.url).hostname.replace(/^www\./, '');
  const sub = s.importing ? [importingNote(s)] : [
    s.lastError ? h('small', { class: 'err' }, t('Server could not fetch this site recently')) : null,
    h('small', { class: 'counts', 'data-site': s.id }, countsText(s)), h('small', { class: 'needs', 'data-site': s.id }, needsText(s.id))];
  return h('label', { class: 'row site-row' },
    sourceFace(s.id),
    h('span', { class: 'label' }, h('span', { class: 'title' }, h('span', { class: 'name' }, flag(s), h('span', { lang: s.lang }, s.name)), host === s.name ? null : h('small', { class: 'host' }, host),
      s.custom ? h('small', { class: 'own-tag' }, t('Your source')) : null,
      s.limited ? h('small', { class: 'own-tag limited' }, t('Limited access')) : null), desc, ...sub, all),
    h('span', { class: 'row-side' }, syncOne(s),
      h('input', { type: 'checkbox', class: 'switch', 'data-site': s.id, checked: settings.sites.includes(s.id), onchange: async (e) => { await toggleSite(s.id, e.target.checked); after(); } })));
}

const PENCIL = 'M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20zM14.5 6l3.5 3.5';
const TRASH = 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13';
const ON = 'on'; // the chip with those that are on
const OWN = 'own'; // the chip with their own sources and the links they asked for
/** What the sources page is narrowed to, kept while a show's episodes are looked at. */
let picking = { text: '', kind: '', country: '', topic: '' };

/** Every source there is, each with its switch: by words, kind and country. Opens by itself the first time (see boot). */
async function renderSources() {
  if (!catalog.length) await refreshCatalog();
  else refreshCatalog().then((changed) => { if (changed && list.isConnected) { drawCountries(); draw(); if (!typingLink()) drawOwn(); watchImports(); } });
  watchImports();
  await loadSizes();
  if (leftPage('sources')) return;
  const back = h('a', { class: 'icon-btn', href: lastRoute === 'sites' ? '#/sites' : '#/', 'aria-label': t('Back'), title: t('Back') }, svg('M15 5l-7 7 7 7'));
  const input = h('input', { class: 'search-input', type: 'search', placeholder: t('Search sources'), 'aria-label': t('Search sources'), autocomplete: 'off', enterkeyhint: 'search', oninput: () => { picking.text = input.value; if (picking.kind === OWN) picking.kind = ''; draw(); } }); // the search is in all of them
  input.value = picking.text;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  const choices = [['', t('All')], [ON, t('Enabled')], ...KINDS, ...(account?.user ? [[OWN, t('Yours')]] : [])];
  if (!choices.some(([k]) => k === picking.kind)) picking.kind = '';
  const kinds = choices.map(([k, label]) => h('button', { class: 'chip', type: 'button', onclick: () => { picking.kind = k; if (k === OWN) picking.text = input.value = ''; draw(); } }, label));
  if (account?.user) { ownBox = h('div', { class: 'account own-box' }); drawOwn(); } else ownBox = null;
  const country = h('select', { class: 'country', 'aria-label': t('Country'), onchange: () => { picking.country = country.value; draw(); } });
  const list = h('div', {});

  const topic = h('select', { class: 'topic', 'aria-label': t('Topic'), onchange: () => { picking.topic = topic.value; draw(); } });
  let few = false; // from one country only: nothing to choose
  const countryOf = (s) => String(s.country || '').toUpperCase();
  /** Those there are sources from, the ones with most first; none to choose when it's only one. */
  function drawCountries() {
    const n = {};
    for (const s of catalog.filter(available)) if (/^[A-Z]{2}$/.test(countryOf(s))) n[countryOf(s)] = (n[countryOf(s)] || 0) + 1;
    const all = Object.keys(n).sort((x, y) => n[y] - n[x]);
    if (!n[picking.country]) picking.country = '';
    country.replaceChildren(h('option', { value: '' }), ...all.map((c) => h('option', { value: c }, `${flag({ country: c }).textContent} ${regionNames?.of(c) || c} (${n[c]})`)));
    country.value = picking.country;
    few = all.length < 2;
    const about = topicsOf(catalog.filter(available));
    if (!about.some((x) => x.id === picking.topic)) picking.topic = '';
    topic.replaceChildren(h('option', { value: '' }), ...about.map((x) => h('option', { value: x.id }, `${hashtag(x)} (${x.n})`)));
    topic.value = picking.topic;
  }
  function draw() {
    kinds.forEach((b, i) => b.setAttribute('aria-pressed', String(choices[i][0] === picking.kind)));
    const own = picking.kind === OWN;
    country.hidden = few || own;
    country.options[0].textContent = picking.country ? t('All countries') : t('Country'); // what it is, or the way back
    topic.hidden = own || topic.options.length < 2;
    topic.options[0].textContent = picking.topic ? t('All topics') : t('Topic');
    list.hidden = own;
    if (ownBox) ownBox.hidden = !own;
    if (own) return;
    const onOnly = picking.kind === ON; // one turned off stays until the list is drawn again, to turn on again
    const found = matchSources(picking.text, true).filter((s) => (!onOnly || settings.sites.includes(s.id)) && (!picking.country || countryOf(s) === picking.country) && (!picking.topic || s.topics?.some((x) => x.id === picking.topic)));
    const groups = KINDS.filter(([k]) => !picking.kind || onOnly || k === picking.kind).map(([k, label]) => [label, found.filter((s) => (s.kind || 'news') === k)]).filter(([, l]) => l.length);
    list.replaceChildren(...(groups.length ? groups.flatMap(([label, l]) => {
      // None of these on yet: one tap adds them all.
      const all = h('button', { class: 'linkbtn', type: 'button', onclick: async () => {
        settings = await OPDB.saveSettings({ sites: [...new Set([...settings.sites, ...l.map((s) => s.id)])] });
        navigator.storage?.persist?.();
        addedToast(l.length, l[0].name);
        syncSources(l.map((s) => s.id));
        draw();
      } }, t('Select all'));
      const after = () => { all.hidden = !!picking.text.trim() || l.some((s) => settings.sites.includes(s.id)); };
      after();
      return [h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, label), all), h('div', { class: 'panel' }, l.map((s) => siteRow(s, after)))];
    }) : [h('div', { class: 'empty' }, h('p', {}, catalog.length ? (onOnly && !settings.sites.length ? t('No source is on yet') : t('Nothing found')) : navigator.onLine ? t('Could not load the site list.') : t('Connect once to load the list of sites.')))]));
    paintRowSync(list);
  }
  drawCountries();
  draw();
  loadNeeds();
  $view.replaceChildren(h('div', { class: 'stats-head' }, back, h('h2', { class: 'section-title' }, t('Edit sources'))), input,
    h('div', { class: 'source-filters' }, kinds, country, topic), ownBox || '', list);
}

async function renderSites() {
  // Drawn at once from the list this device has; the server's comes in when it answers.
  if (!catalog.length) await refreshCatalog();
  else refreshCatalog().then((changed) => { if (changed && facts.isConnected) { drawFacts(facts); watchImports(); } });
  const facts = h('div', { class: 'facts' });
  watchImports();
  await loadSizes();

  const toggle = (key, label, hint, after) => h('label', { class: 'row' },
    h('span', { class: 'label' }, label, hint ? h('small', {}, hint) : null),
    h('input', { type: 'checkbox', class: 'switch', checked: settings[key], onchange: async (e) => { settings = await OPDB.saveSettings({ [key]: e.target.checked }); after?.(); } }));

  const select = (key, label, options, after, current = settings[key], hint) => h('label', { class: 'row' },
    h('span', { class: 'label' }, label, hint ? h('small', {}, hint) : null),
    h('select', { onchange: async (e) => { settings = await OPDB.saveSettings({ [key]: isNaN(e.target.value) ? e.target.value : Number(e.target.value) }); after?.(); } },
      options.map(([v, t]) => h('option', { value: v, selected: String(current) === String(v) }, t))));

  const EPISODES = [[1, t('Latest only')], [2, t('Latest {n}', { n: 2 })], [3, t('Latest {n}', { n: 3 })], [5, t('Latest {n}', { n: 5 })]];
  /** Fewer: free the space now. More: fetch the older ones. */
  const keepChanged = (what) => async () => {
    const n = await OPSync.prune(settings);
    await OPSync.collectGarbage();
    if (what === 'video') toast(n ? t.n(n, 'Removed {n} older video', 'Removed {n} older videos') : t('Press sync to download the older videos'));
    else toast(n ? t.n(n, 'Removed {n} older episode', 'Removed {n} older episodes') : t('Press sync to download the older episodes'));
  };

  const inBackground = await askBackground();
  await drawFacts(facts);

  if (leftPage('sites')) return;
  const conn = OPSync.connection();
  let imagesInside, imagesLow; // of no use without images
  const imageRows = () => { imagesInside.hidden = imagesLow.hidden = settings.downloadImages === false; };
  $view.replaceChildren(
    isSecureContext ? '' : h('div', { class: 'notice' },
      h('strong', {}, t('Limited offline mode.') + ' '),
      t('This page is open over plain HTTP, so the browser won’t let it install as an app or keep images offline.') + ' ',
      t('Article text is still saved. Open it over HTTPS for full offline reading.')),
    accountSection(),
    h('h2', { class: 'section-title' }, t('Sources')),
    h('div', { class: 'panel' }, facts,
      h('a', { class: 'row act add-sources', href: '#/sources' }, svg(PENCIL), h('span', { class: 'label' }, t('Edit sources')), h('span', { 'aria-hidden': 'true' }, '›')),
      h('button', {
        class: 'row act delete-data', type: 'button',
        onclick: async () => {
          if (!confirm(t('Delete all downloaded articles, images and videos from this device? Your site choices are kept.'))) return;
          const job = syncing;
          if (job) { OPSync.stop(); await job.done.catch(() => {}); } // it would bring them back
          await OPDB.clearAll();
          await OPSync.clearFiles();
          toast(t('Offline data deleted'));
          render();
        },
      }, svg(TRASH), h('span', { class: 'label' }, t('Delete offline data')))),

    h('h2', { class: 'section-title' }, t('Syncing')),
    h('div', { class: 'panel' },
      select('syncEvery', t('Sync automatically'), [[0, t('Off')], ...[1, 4, 12, 24].map((n) => [n, t.n(n, 'Every hour', 'Every {n} hours')])], () => { askBackground(); syncBySelf(); }, undefined,
        inBackground ? t('Also with the app closed. The browser picks the moment, and may do it less often') : t('While the app is open, or when you open it')),
      toggle('downloadMedia', t('Download videos and podcasts'), t('An hour of video is about 100 MB on high quality, 70 MB on medium, 35 MB on low')),
      h('label', { class: 'row' },
        h('span', { class: 'label' }, t('Download quality'),
          h('small', {}, t('For images, videos and podcasts. Lower uses less data and storage. Applies to what downloads from now on'))),
        h('select', { onchange: async (e) => { settings = await OPDB.saveSettings({ quality: e.target.value }); } },
          [['high', t('High')], ['medium', t('Medium')], ['low', t('Low')]].map(([v, label]) => h('option', { value: v, selected: OPSync.quality(settings) === v }, label)))),
      toggle('downloadImages', t('Download images'), t('When off, a link in each article loads its images'), imageRows),
      imagesInside = select('inlineImageDays', t('Pictures inside articles'), [[1, t('Last day')], [2, t('Last {n} days', { n: 2 })], [3, t('Last {n} days', { n: 3 })], [7, t('Last week')], [0, t('All articles')]], undefined, undefined,
        t('Older articles download only their main picture; the rest load when you’re online')),
      imagesLow = toggle('lowImagesOnCellular', t('Lower image quality on mobile data'), conn === 'unknown' ? t('This browser can’t tell Wi-Fi from mobile data, so this can’t apply here') : t('Images download in low quality over mobile data, whatever the quality above')),
      toggle('wifiOnly', t('Only on Wi-Fi'), conn === 'unknown' ? t('This browser can’t tell Wi-Fi from mobile data, so this can’t be enforced here') : t('Now: {connection}', { connection: t(CONNECTION_LABEL[conn] || conn) })),
      select('keepDays', t('Keep articles for'), [[2, t('{n} days', { n: 2 })], [3, t('{n} days', { n: 3 })], [7, t('1 week')], [14, t('{n} weeks', { n: 2 })], [30, t('1 month')]], () => OPSync.prune(settings)),
      select('keepEpisodes', t('Keep podcast episodes'), EPISODES, keepChanged('episode')),
      select('keepVideos', t('Keep videos'), EPISODES, keepChanged('video'), settings.keepVideos ?? settings.keepEpisodes),
      toggle('deleteFinished', t('Delete finished episodes'), t('Podcasts and videos you played to the end, unless starred'), async () => {
        const n = await dropFinished();
        if (n) toast(t.n(n, 'Deleted {n} finished episode', 'Deleted {n} finished episodes'));
      })),

    h('h2', { class: 'section-title' }, t('Reading')),
    h('div', { class: 'panel' },
      select('theme', t('Theme'), [['auto', t('Match system')], ['light', t('Light')], ['dark', t('Dark')]], applyAppearance),
      select('fontScale', t('Text size'), [[0.9, t('Small')], [1, t('Normal')], [1.15, t('Large')], [1.3, t('Extra large')]], applyAppearance),
      toggle('stressFree', t('Stress-free'), t('Hides how many unread you have')),
      h('label', { class: 'row' },
        h('span', { class: 'label' }, t('Language'), h('small', {}, t('Changes the app’s own text. Articles stay in their own language.'))),
        h('select', { onchange: (e) => { OPI18N.setLanguage(e.target.value); location.reload(); } },
          [['auto', t('Device language')], ...Object.entries(OPI18N.languages)].map(([v, label]) =>
            h('option', { value: v, selected: OPI18N.choice === v, lang: v === 'auto' ? null : v }, label))))),

    ...(account?.user?.admin ? [h('h2', { class: 'section-title' }, t('Admin area')),
      h('div', { class: 'panel' },
        h('a', { class: 'row', href: '#/admin' }, h('span', { class: 'label' }, t('Admin area'), h('small', {}, t('Usage, requested sources, and how each source syncs'))), h('span', { 'aria-hidden': 'true' }, '›')))] : []),

    h('h2', { class: 'section-title' }, t('About')),
    h('div', { class: 'panel' },
      installRow(),
      ideaRow(),
      h('a', { class: 'row', href: '#/whatsnew' }, h('span', { class: 'label' }, t("What's new"), h('small', {}, t('Version {version} · what changed in each version', { version: APP_VERSION }))), h('span', { 'aria-hidden': 'true' }, '›'))));
  imageRows();
}

/** Said once when several are ticked. */
const addedToast = (n, name) => toast(n === 1 ? addedText(name) : navigator.onLine ? t('Added {n} sources · downloading their latest', { n }) : t('Press sync to download'));
const ticked = new Set();
async function toggleSite(id, on) {
  const sites = on ? [...new Set([...settings.sites, id])] : settings.sites.filter((s) => s !== id);
  settings = await OPDB.saveSettings({ sites });
  showNeeds();
  paintRowSync();
  if (on) {
    // Ask the browser not to evict our data under storage pressure.
    navigator.storage?.persist?.();
    clearTimeout(toggleSite.t);
    ticked.add(id);
    toggleSite.t = setTimeout(() => { if (ticked.size) addedToast(ticked.size, siteName([...ticked][0])); ticked.clear(); }, 800);
    syncSources([id]);
  } else {
    ticked.delete(id);
    await unqueue(id);
    const n = await OPSync.removeSite(id);
    if (n) toast(t.n(n, 'Removed {n} article from {source}', 'Removed {n} articles from {source}', { source: siteName(id) }), 5000);
  }
}

/* ---------- service worker & background sync ---------- */


if ('serviceWorker' in navigator && !IN_APP) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update().catch(() => {});
      // An app left open looks for a new version when you come back to it, and every 30 minutes.
      const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, 30 * 60e3);
    });
  // A new version took over: say so, and reload when you choose (not in the
  // middle of reading, playing or syncing).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) showUpdate();
  });
}

/* ---------- what's new ---------- */

/** Release notes, newest first: [{ version, date, changes: [...] }] (public/changelog.json). */
async function loadChanges() {
  try {
    const r = await fetch('changelog.json', { cache: 'no-cache' });
    if (r.ok) return await r.json();
  } catch { /* offline: the copy the service worker keeps */ }
  return [];
}

/** -1, 0 or 1 as version a is before, the same as or after b. Old whole numbers N count as 0.N.0. */
function compareVersions(a, b) {
  const parts = (v) => { const s = String(v); return (s.includes('.') ? s : `0.${s}.0`).split('.').map((n) => parseInt(n, 10) || 0); };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}

/** Versions after `from`, up to and including `to` (or the newest). */
const changesBetween = (list, from, to) => list.filter((e) => compareVersions(e.version, from) > 0 && (to == null || compareVersions(e.version, to) <= 0));

/** One version's notes. */
const versionBlock = (e) => h('section', { class: 'version' },
  h('h3', {}, t('Version {version}', { version: e.version }), e.date ? h('small', {}, new Date(e.date + 'T12:00:00').toLocaleDateString(OPI18N.locale, { dateStyle: 'medium' })) : null),
  h('ul', {}, (e[OPI18N.lang] || e.changes).map((c) => h('li', {}, c)))); // notes in the app's language when written, else English

/** A sheet with the notes of `entries`; with `reload`, a Reload button too. */
function showChanges(entries, { title = t("What's new"), reload = false } = {}) {
  document.querySelector('.sheet-backdrop')?.remove();
  const close = () => box.remove();
  const box = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === box) close(); } },
    h('div', { class: 'sheet changes', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', {}, title),
      h('div', { class: 'changes-list' }, entries.length ? entries.map(versionBlock) : h('p', { class: 'hint' }, t('No notes for this version.'))),
      h('div', { class: 'sheet-actions' },
        h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Close')),
        reload ? h('button', { class: 'btn', type: 'button', onclick: reloadApp }, t('Reload')) : null)));
  document.body.append(box);
  box.querySelector('.sheet-actions .btn:last-child').focus();
}

/** Every version's notes (settings › What's new). */
/* ---------- account ---------- */

/**
 * Who is signed in on this server, kept on the device so Settings shows it offline
 * too: { signIn: whether the server offers it, user: { id, email, since } or null }. The server doesn't keep the address:
 * it's what this device typed (none if it signed in before keeping it).
 * Without an account anyone reads every source the server offers; an account
 * will add sources of their own.
 */
let account = await OPDB.getMeta('account', null);
const PLUS = 'M12 5v14M5 12h14';
const WARN = 'M12 4l9 16H3zM12 10v4.5M12 17.2v.3';
const CLOCK = 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2';
const ENTER = 'M5 12h14M13 6l6 6-6 6';
const SEND = 'M4 12L20 4l-5 16-3.5-6.5zM11.5 13.5L20 4';
const PERSON = 'M12 12.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0';
/** The letter that stands for them in the bar (their address's first). */
const initial = (u) => (u.email || '').trim().charAt(0).toLocaleUpperCase(OPI18N.locale);

/** Ask the server who is signed in (on start, coming online, after the email's link). */
async function refreshAccount() {
  if (!navigator.onLine) return;
  try {
    const r = await fetch('api/me', { cache: 'no-store' });
    if (!r.ok) return;
    const me = await r.json();
    const was = JSON.stringify(account), whoWas = account?.user?.id;
    const email = me.user && account?.user?.id === me.user.id ? account.user.email : me.user ? linkedEmail : null; // kept here only
    linkedEmail = null;
    account = { signIn: me.signIn !== false, user: me.user ? { id: me.user.id, email, since: me.user.since, admin: !!me.user.admin } : null,
      requests: me.requests || [], sourceMax: me.sourceMax || null, ideas: !!me.ideas };
    if (!IN_APP) { await takeAnsweredRequests(); await warnOfBackup(me.backup); }
    if (JSON.stringify(account) === was) return;
    await OPDB.setMeta('account', account);
    for (const el of document.querySelectorAll('.idea')) el.hidden = !account.ideas;
    // Redraw, unless they're typing in the form and nothing but that changed.
    if (accountBox?.isConnected && (account.user?.id !== whoWas || !document.activeElement?.closest?.('.account form'))) drawAccount();
    if (ownBox?.isConnected || route().name === 'sources') { if (account.user?.id !== whoWas) render(); else if (!typingLink()) drawOwn(); }
  } catch { /* offline or server away: keep what we knew */ }
}

/** What's wrong with the backups, for the admin: the last run failed, or none has worked for days. */
function backupTrouble(w) {
  const when = (ms) => new Date(ms).toLocaleString(OPI18N.locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (!w.at) return t('No backup for {n} days. The last one: {time}.', { n: Math.floor((Date.now() - w.good) / 86400e3), time: when(w.good) });
  return [t('The backup failed ({time}): {error}', { time: when(w.at), error: w.error }), w.good ? t('The last good one: {time}.', { time: when(w.good) }) : null].filter(Boolean).join('\n');
}
/** The admin hears of it wherever they are; closed, not again until the next one fails, or another day goes by without any. */
async function warnOfBackup(w) {
  if (!w) { document.querySelector('.note-bar[data-kind="backup-warning"]')?.remove(); return; }
  const what = w.at || `late ${Math.floor((Date.now() - w.good) / 86400e3)}`;
  if (await OPDB.getMeta('backupWarned', null) === what) return;
  showNote('backup-warning', h('span', { class: 'warned' }, h('span', { class: 'warn-icon' }, svg(WARN)), h('span', { class: 'said' }, backupTrouble(w))),
    { label: t('Show'), href: '#/admin/backup' }, () => OPDB.setMeta('backupWarned', what));
}

/** Links they asked for that the admin has since added: turned on here, once. */
async function takeAnsweredRequests() {
  const taken = new Set(await OPDB.getMeta('requestsTaken', []));
  const fresh = (account?.requests || []).filter((r) => r.status === 'added' && r.source_id && !taken.has(r.id));
  if (fresh.length) {
    for (const r of fresh) taken.add(r.id);
    settings = await OPDB.saveSettings({ sites: [...new Set([...settings.sites, ...fresh.map((r) => r.source_id)])] });
    await OPDB.setMeta('requestsTaken', [...taken]);
    await OPDB.setMeta('requestsToTell', [...await OPDB.getMeta('requestsToTell', []), ...fresh.map((r) => r.id)]);
    navigator.storage?.persist?.();
    await refreshCatalog();
    if (['sites', 'sources'].includes(route().name)) render();
  }
  await tellAnswered();
}

/** What became of them: what they asked for, what was added (it may be another link) and the
 *  admin's message, until they close it or download. */
async function tellAnswered() {
  const ids = await OPDB.getMeta('requestsToTell', []);
  const told = (account?.requests || []).filter((r) => ids.includes(r.id) && r.status === 'added');
  if (!told.length || document.querySelector('.note-bar[data-kind="answered"]')) return;
  const short = (s) => { const x = s.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''); return x.length > 60 ? x.slice(0, 59) + '…' : x; };
  const on = told.map((r) => r.source_id).filter((id) => settings.sites.includes(id));
  showNote('answered', told.map((r) => h('span', { class: 'answered' },
    h('span', {}, t('You asked for {link}. Added: {name}.', { link: short(r.input), name: r.name || siteName(r.source_id) })),
    r.note ? h('span', { class: 'answer-note' }, r.note) : null)),
  on.length ? { label: t('Download'), onclick: () => syncSources(on) } : null,
  () => OPDB.setMeta('requestsToTell', []));
}

/**
 * A sign-in under way, waiting for the code: { id, email, at }. On the device, not
 * just this tab: the email's link usually opens in a new one, which then knows the
 * address (the server doesn't keep it).
 */
const LOGIN_KEY = 'op-login' + self.OP_NS;
const pendingLogin = () => { try { const p = JSON.parse(localStorage.getItem(LOGIN_KEY) || 'null'); return p && Date.now() - p.at < 2 * 3600e3 ? p : null; /* as long as a code works: CODE_MIN on the server */ } catch { return null; } };
const setPendingLogin = (p) => { try { if (p) localStorage.setItem(LOGIN_KEY, JSON.stringify(p)); else localStorage.removeItem(LOGIN_KEY); } catch { /* private mode */ } };
/** Signed in by the email's link (#/sites?login=<its id>): the address it was for, if this device asked for it. */
let linkedEmail = null;
{
  const r = route();
  if (r.name === 'sites' && r.login) {
    const p = pendingLogin();
    if (p?.id === r.login) { linkedEmail = p.email; setPendingLogin(null); }
    history.replaceState(history.state, '', '#/sites');
  }
}

const LOGIN_ERROR_LABEL = {
  email: 'That does not look like an email address.',
  off: 'Signing in is not set up on this server.',
  send: 'The email could not be sent. Please try again later.',
  code: 'That code is not right.',
  expired: 'That code has expired. Ask for a new one.',
  offline: 'Signing in needs a connection.',
};

const SOURCE_ERROR_LABEL = {
  url: 'That does not look like a web address.',
  private: 'That address is not on the internet.',
  unreachable: 'That address did not open. Check it and try again.',
  notfound: 'There is no page at that address.',
  blocked: 'That site blocks automated readers like this one.',
  robots: 'This site asks apps like this one not to read it.',
  nofeed: 'No feed found there. Try the site’s home page, or its RSS link.',
  empty: 'That feed has nothing in it yet.',
  unreadable: 'The articles there could not be read.',
  spotify: 'Spotify does not share podcast feeds. Try the podcast’s own site or its Apple Podcasts link.',
  ytvideo: 'That is a single video. Paste the link of the channel or the playlist.',
  wait: 'Too many tries. Please try again in an hour.',
  signin: 'Please sign in again.',
  off: 'This server can’t add sources.',
  failed: 'Something went wrong. Please try again.',
  offline: 'Adding a source needs a connection.',
};

/** Why a source wasn't added, from the server's answer. */
const sourceError = (r) => (r.error === 'limit' ? t('You can add up to {n} sources. Remove one to add another.', { n: r.max })
  : r.error === 'limit-video' ? t.n(r.max, 'You can add {n} video source. Remove it to add another.', 'You can add up to {n} video sources. Remove one to add another.')
  : r.error === 'limit-audio' ? t.n(r.max, 'You can add {n} podcast. Remove it to add another.', 'You can add up to {n} podcasts. Remove one to add another.')
  : t(SOURCE_ERROR_LABEL[r.error] || SOURCE_ERROR_LABEL.failed));

/** One just added for this person: on, and its latest downloaded. Inside the Android app, that's for the app's own Settings. */
async function turnOnAdded(r) {
  if (IN_APP) { toast(t('Added {name}. Turn it on in the app’s Settings.', { name: r.name })); await refreshCatalog(); return; }
  settings = await OPDB.saveSettings({ sites: [...new Set([...settings.sites, r.source])] });
  navigator.storage?.persist?.();
  toast(r.builtin ? t('{name} is already here: turned it on', { name: r.name })
    : r.limited ? t('Added {name}, with limited access: the site blocks its full articles, so you get titles and the start of each', { name: r.name })
    : addedText(r.name));
  await refreshCatalog(); // with the new source in its section
  syncSources([r.source]);
}

/** Signed in: add a source of your own by its link, and the ones you added (to remove). */
function ownSources() {
  const msg = h('p', { class: 'err', role: 'alert' });
  const link = h('input', { type: 'text', name: 'source', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: t('Paste a link'), 'aria-label': t('Link of the source') });
  const go = h('button', { class: 'icon-btn send', type: 'submit', disabled: true, title: t('Add source'), 'aria-label': t('Add source') }, svg(PLUS));
  const ok = () => /\S+\.\S+/.test(link.value.trim()) && !/\s/.test(link.value.trim());
  // Full: their sources and the links waiting for approval (each may become one).
  const max = account?.sourceMax || 10;
  const used = () => catalog.filter((s) => s.custom).length + (account?.requests || []).filter((r) => r.status === 'pending').length;
  const full = () => used() >= max;
  const fullNote = h('small', { class: 'hint small' });
  const update = () => {
    const f = full();
    link.disabled = f;
    link.placeholder = f ? t('Limit reached') : t('Paste a link');
    fullNote.textContent = f ? t('You have {n} of {n} sources (waiting ones count). Remove one to add another.', { n: max }) : '';
    go.disabled = f || !ok();
  };
  link.addEventListener('input', update);
  link.addEventListener('change', update);
  link.addEventListener('input', () => { if (msg.classList.contains('warn')) msg.replaceChildren(); }); // "add anyway" was for that link
  const send = async (ignoreRobots = false) => {
    if (!ok()) return;
    if (!navigator.onLine) { msg.className = 'err'; msg.textContent = t(SOURCE_ERROR_LABEL.offline); return; }
    go.disabled = link.disabled = true;
    msg.className = 'hint'; msg.textContent = t('Looking for its feed…');
    let r;
    try {
      const res = await fetch('api/sources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: link.value.trim(), ...(ignoreRobots ? { ignoreRobots } : {}) }) });
      r = await res.json();
    } catch { r = { error: navigator.onLine ? 'failed' : 'offline' }; }
    update();
    msg.className = 'err';
    if (!r.source && r.request) {
      // Waits for the admin, who may find another way to it.
      msg.className = 'hint';
      msg.textContent = `${t(SOURCE_ERROR_LABEL[r.error] || SOURCE_ERROR_LABEL.failed)} ${t('It needs a check by hand: we’ve asked for it, and it will be added here if it can be.')}`;
      const reqs = account.requests || [];
      if (!reqs.some((x) => x.id === r.request)) account = { ...account, requests: [{ id: r.request, input: link.value.trim(), status: 'pending', created_at: Date.now() }, ...reqs] };
      await OPDB.setMeta('account', account);
      link.value = ''; update();
      drawRequests();
      return;
    }
    if (r.error === 'robots') {
      // A request, not a block: their call, once warned.
      msg.className = 'hint warn';
      msg.replaceChildren(h('span', { class: 'warn-icon' }, svg(WARN)), h('span', {}, `${t(SOURCE_ERROR_LABEL.robots)} `,
        h('button', { class: 'linkbtn', type: 'button', onclick: () => send(true) }, t('Add anyway'))));
      return;
    }
    if (!r.source) {
      msg.textContent = sourceError(r);
      if (r.error === 'signin') refreshAccount();
      return;
    }
    msg.textContent = '';
    await turnOnAdded(r);
    await render();
  };
  const form = h('form', { class: 'signin', onsubmit: (e) => { e.preventDefault(); send(); } }, h('label', { class: 'field' }, h('span', {}, t('Add a website, an RSS feed, a podcast, or a YouTube channel or playlist'), ' ', h('small', { class: 'try-tag' }, t('(works with most sites)'))),
      h('span', { class: 'inline-send' }, link, go)),
    fullNote, msg);
  update();

  const mine = catalog.filter((s) => s.custom);
  const list = mine.length ? h('div', { class: 'panel own-sources' }, mine.map((s) => {
    const remove = h('button', { class: 'linkbtn', type: 'button', onclick: async () => {
      remove.disabled = true;
      try {
        const res = await fetch(`api/sources/${s.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (settings.sites.includes(s.id)) await toggleSite(s.id, false);
        catalogAsk++; // an answer under way still has it
        catalog = catalog.filter((c) => c.id !== s.id);
        await OPDB.setMeta('catalog', catalog);
        toast(t('Removed {name}', { name: s.name }));
        await render();
      } catch { remove.disabled = false; toast(navigator.onLine ? t('Could not remove it. Please try again.') : t('Removing a source needs a connection.')); }
    } }, t('Remove'));
    return h('div', { class: 'row' },
      h('span', { class: 'label' }, h('span', {}, h('span', { lang: s.lang }, s.name), s.limited ? h('small', { class: 'own-tag limited' }, t('Limited access')) : null),
        s.importing ? importingNote(s) : h('small', {}, new URL(s.url).hostname.replace(/^www\./, ''),
        (account?.requests || []).some((r) => r.status === 'added' && r.source_id === s.id) ? ` · ${t('approved')}` : '')),
      remove);
  })) : null;
  const requests = h('div', { class: 'own-requests' });
  drawRequests = () => {
    update(); // a request made or cancelled changes the room left
    const list = (account?.requests || []).filter((r) => r.status === 'pending' || r.status === 'declined');
    requests.replaceChildren(...(list.length ? [h('div', { class: 'panel own-sources' }, list.map((r) => {
      const waits = r.status === 'pending';
      const cancel = h('button', { class: waits ? 'linkbtn' : 'update-close', type: 'button', 'aria-label': waits ? null : t('Dismiss'), title: waits ? null : t('Dismiss'), onclick: async () => {
        cancel.disabled = true;
        try {
          const res = await fetch(`api/sources/requests/${r.id}`, { method: 'DELETE' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          account = { ...account, requests: account.requests.filter((x) => x.id !== r.id) };
          await OPDB.setMeta('account', account);
          drawRequests();
        } catch { cancel.disabled = false; toast(waits ? (navigator.onLine ? t('Could not cancel it. Please try again.') : t('Cancelling needs a connection.'))
          : navigator.onLine ? t('Could not dismiss it. Please try again.') : t('Dismissing needs a connection.')); }
      } }, waits ? t('Cancel') : '×');
      return h('div', { class: 'row' + (waits ? ' pending' : '') },
        waits ? h('span', { class: 'pending-icon', title: t('Waiting for approval') }, svg(CLOCK)) : null,
        h('span', { class: 'label' }, h('span', {}, r.input),
          h('small', { class: waits ? '' : 'err' }, waits ? t('Waiting for approval')
            : r.note ? t('Could not be added: {why}', { why: r.note }) : t('Could not be added'))),
        cancel);
    }))] : []));
  };
  drawRequests();
  return [form, list, requests];
}
let drawRequests = () => {};
/** Where the above is shown: the sources page, under its own chip. */
let ownBox = null;
const drawOwn = () => ownBox?.replaceChildren(...ownSources().filter(Boolean)); // no list yet: null, which would be printed
const typingLink = () => !!document.activeElement?.closest?.('.own-box form');

/** The Account section at the top of Settings: who is signed in, or the sign-in form. */
let accountBox = null;
function accountSection() {
  accountBox = h('div', { class: 'account' });
  drawAccount();
  return accountBox;
}

function drawAccount() {
  const u = account?.user;
  const head = h('h2', { class: 'section-title' }, t('Account'));
  const privacy = h('p', { class: 'hint small' }, t('The server does not keep your email address, only a scrambled form of it to find your account. It keeps which articles you read, for up to 30 days, to show them as read on your other devices and to count them, what you starred, and which sources each device has on, to restore them. Without an account, what you read is kept under a random number for this device, and what you star stays on this device.'));
  if (u) {
    const signOut = h('button', { class: 'icon-btn sign-out', type: 'button', 'aria-label': t('Sign out'), title: t('Sign out'), onclick: async () => {
      signOut.disabled = true;
      try {
        const r = await fetch('api/logout', { method: 'POST' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        account = { ...account, user: null };
        await OPDB.setMeta('account', account);
        drawAccount();
        toast(t('Signed out'));
      } catch { signOut.disabled = false; toast(navigator.onLine ? t('Could not sign out. Please try again.') : t('Signing out needs a connection.')); }
    } }, svg('M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8M10 12h10M16.5 8.5L20 12l-3.5 3.5'));
    accountBox.replaceChildren(head,
      h('div', { class: 'panel account-card' },
        h('span', { class: 'avatar big', 'aria-hidden': 'true' }, initial(u) || svg(PERSON)),
        h('div', { class: 'who' }, h('strong', {}, u.email || t('Signed in')),
          u.admin ? h('a', { class: 'linkbtn', href: '#/admin' }, t('Admin area')) : null),
        signOut),
      restorePanel());
    return;
  }

  if (account && account.signIn === false) {
    accountBox.replaceChildren(head, h('p', { class: 'hint' }, t(LOGIN_ERROR_LABEL.off)));
    return;
  }
  const msg = h('p', { class: 'err', role: 'alert' });
  const say = (r) => {
    if (r.error === 'wait') msg.textContent = r.retryAfter > 120 ? t('Too many emails to this address. Please try again in an hour.') : t('An email was just sent. You can ask again in {n} seconds.', { n: r.retryAfter });
    else if (r.error === 'code' && r.triesLeft) msg.textContent = t.n(r.triesLeft, 'That code is not right. {n} try left.', 'That code is not right. {n} tries left.');
    else msg.textContent = t(LOGIN_ERROR_LABEL[r.error] || LOGIN_ERROR_LABEL.send);
  };
  const post = async (path, body) => {
    if (!navigator.onLine) return { error: 'offline' };
    try { return await (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); }
    catch { return { error: navigator.onLine ? 'send' : 'offline' }; }
  };
  const pending = pendingLogin();

  if (!pending) {
    const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: t('you@example.com'), 'aria-label': t('Email address') });
    const go = h('button', { class: 'icon-btn send', type: 'submit', disabled: true, title: t('Email me a code'), 'aria-label': t('Email me a code') }, svg(SEND));
    // Same check as the server's: something@something.tld, no spaces.
    const valid = () => { const v = email.value.trim(); return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); };
    const update = () => { go.disabled = !valid(); };
    email.addEventListener('input', update);
    email.addEventListener('change', update); // autofill
    const form = h('form', { class: 'signin', onsubmit: async (e) => {
      e.preventDefault();
      if (!valid()) return;
      go.disabled = true; msg.textContent = '';
      const address = email.value.trim().toLowerCase();
      const r = await post('api/login', { email: address, lang: OPI18N.lang });
      update();
      if (r.ok) { // beta: signed in without a code
        account = { ...account, user: { id: r.id, email: address, since: null } };
        await OPDB.setMeta('account', account);
        await refreshAccount(); drawAccount(); OPSync.sendMine(); toast(t('Signed in')); offerRestore(); return;
      }
      if (r.id) { setPendingLogin({ id: r.id, email: address, at: Date.now() }); drawAccount(); return; }
      say(r);
    } }, h('label', { class: 'field' }, h('span', {}, t('Sign up / Sign in')), h('span', { class: 'inline-send' }, email, go)), msg);
    accountBox.replaceChildren(head, form, privacy);
    return;
  }

  const code = h('input', { type: 'text', name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', pattern: '[0-9 ]*', maxlength: '7', required: true, placeholder: '123456', 'aria-label': t('Code from the email') });
  const go = h('button', { class: 'icon-btn send', type: 'submit', disabled: true, title: t('Sign in'), 'aria-label': t('Sign in') }, svg(ENTER));
  const codeOk = () => /^\d{6}$/.test(code.value.replace(/\s/g, ''));
  const updateGo = () => { go.disabled = !codeOk(); };
  code.addEventListener('input', updateGo);
  code.addEventListener('change', updateGo); // filled in from the email by the keyboard
  const again = h('button', { class: 'linkbtn', type: 'button', onclick: async () => {
    again.disabled = true; msg.textContent = '';
    const r = await post('api/login', { email: pending.email, lang: OPI18N.lang });
    again.disabled = false;
    if (r.id) { setPendingLogin({ id: r.id, email: pending.email, at: Date.now() }); toast(t('A new code is on its way.')); return; }
    say(r);
  } }, t('send a new code'));
  const other = h('button', { class: 'linkbtn', type: 'button', onclick: () => { setPendingLogin(null); drawAccount(); } }, t('use another address'));
  const form = h('form', { class: 'signin', onsubmit: async (e) => {
    e.preventDefault();
    if (!codeOk()) return;
    go.disabled = true; msg.textContent = '';
    const p = pendingLogin() || pending;
    const r = await post('api/login/verify', { id: p.id, code: code.value });
    updateGo();
    if (r.ok) {
      setPendingLogin(null);
      account = { ...account, user: { id: r.id, email: p.email, since: null } }; // the address stays on this device
      await OPDB.setMeta('account', account);
      await refreshAccount(); drawAccount(); OPSync.sendMine(); toast(t('Signed in')); offerRestore(); return;
    }
    say(r);
    code.select();
  } },
    h('p', {}, t.parts('We emailed a code to {email}. Type it here, or open the link in the email on this device.', { email: h('strong', {}, pending.email) })),
    h('label', { class: 'field' }, h('span', {}, t('Code from the email')), h('span', { class: 'inline-send' }, code, go)), msg,
    h('p', { class: 'hint small' }, t.parts('No email? Look in spam, wait a minute and {resend}, or {other}.', { resend: again, other })));
  accountBox.replaceChildren(head, form, privacy);
}

/* ----- Restore: the sources another device has on, and the starred articles missing here ----- */

const RESTORE = 'M4 12a8 8 0 1 0 2.6-5.9M4 4.5v4.5h4.5';
let checkRestore = null; // the one on screen: is there something now?
let restoreNow = false; // opened from the offer: Settings shows it open
/** What there is to restore here: lists that differ from this device's (each once), and stars missing here. Null: nothing. */
async function toRestore() {
  const got = navigator.onLine ? await OPSync.restorable().catch(() => null) : null, lists = [];
  const same = (a, b) => a.length === b.length && a.every((id) => b.includes(id));
  for (const l of got?.lists || []) if (!same(l.sites, settings.sites) && !lists.some((x) => same(x.sites, l.sites))) lists.push(l);
  return lists.length || got?.stars.length ? { lists, stars: got.stars } : null;
}
/** Shown only once the server says there is something. */
function restorePanel() {
  const box = h('div', { class: 'restore-box', hidden: true });
  const toggle = async () => {
    if (box.hidden) {
      const got = await toRestore(); // as it is now
      if (!got) { if (navigator.onLine) panel.hidden = true; else toast(t('Restoring needs a connection.')); return; }
      await refreshCatalog(); // their names
      drawRestore(box, got.lists, got.stars, got.lists[0]);
    }
    box.hidden = !box.hidden;
    go.setAttribute('aria-expanded', String(!box.hidden));
  };
  const go = h('button', { class: 'row act', type: 'button', 'aria-expanded': 'false', onclick: async () => { go.disabled = true; try { await toggle(); } finally { go.disabled = false; } } },
    svg(RESTORE), h('span', { class: 'label' }, t('Restore sources'), h('small', {}, t('From another device, with your stars'))));
  const panel = h('div', { class: 'panel restore', hidden: true }, go, box);
  checkRestore = async () => {
    const got = await toRestore();
    if (!box.hidden) return; // being looked at
    panel.hidden = !got;
    if (got && restoreNow) go.click();
    restoreNow = false;
  };
  checkRestore();
  return panel;
}

/**
 * The choices. Lists can be long: each shows its first icons, and the chosen one all its sources, grouped by what
 * would happen to them, in a box that scrolls and folds (`names`).
 */
function drawRestore(box, lists, stars, list, names = true) {
  const on = settings.sites, more = list ? list.sites.filter((id) => !on.includes(id)) : [], off = list ? on.filter((id) => !list.sites.includes(id)) : [];
  const act = (icon, label, text, run) => h('button', { class: 'row act', type: 'button', onclick: run }, icon, h('span', { class: 'label' }, label, text ? h('small', {}, text) : null), h('span', { 'aria-hidden': 'true' }, '›'));
  const group = (title, ids, cls = '') => (!ids.length ? null : h('div', { class: 'restore-group ' + cls }, h('h3', {}, `${title} (${ids.length})`),
    h('ul', {}, ids.map((id) => h('li', {}, sourceFace(id), h('span', { lang: siteLang(id) }, siteName(id)))))));
  const row = (l) => h('label', { class: 'row restore-list' },
    h('span', { class: 'label' }, t.n(l.sites.length, '{n} source', '{n} sources'),
      h('small', {}, `${l.kind === 'android' ? t('Android app') : t('Browser')} · ${ago(l.at)}`),
      l.gone ? h('small', {}, t.n(l.gone, '{n} is no longer offered', '{n} are no longer offered')) : null,
      h('span', { class: 'restore-faces', 'aria-hidden': 'true' }, l.sites.slice(0, 6).map(sourceFace), l.sites.length > 6 ? h('b', {}, `+${l.sites.length - 6}`) : null)),
    lists.length > 1 ? h('input', { type: 'radio', name: 'restore-list', checked: l === list, onchange: () => drawRestore(box, lists, stars, l, names) }) : null);
  const all = list && h('div', { class: 'restore-names', role: 'group', tabindex: '0', 'aria-label': t('Sources'), hidden: !names },
    group(t('Will be turned on'), more, 'on'), group(t('Already on'), list.sites.filter((id) => on.includes(id))), group(t('Turned off by Overwrite'), off, 'off'));
  const fold = list && h('button', { class: 'linkbtn restore-fold', type: 'button', 'aria-expanded': String(names), onclick: () => {
    names = !names; all.hidden = !names; fold.textContent = names ? t('Hide sources') : t('Show sources'); fold.setAttribute('aria-expanded', String(names));
  } }, names ? t('Hide sources') : t('Show sources'));
  box.replaceChildren(
    ...lists.flatMap((l) => (l === list ? [h('div', { class: 'restore-chosen' }, row(l), fold, all)] : [row(l)])),
    stars.length ? act(svg(STAR), t.n(stars.length, 'Sync {n} missing star', 'Sync {n} missing stars'), list ? null : t('Episodes come without their file, until you download it'), () => restore(null, [], [], stars)) : '',
    more.length ? act(null, t('Merge'), t.n(more.length, 'Turns on {n} more source and keeps yours', 'Turns on {n} more sources and keeps yours'), () => restore(list, more, [], stars)) : '',
    off.length ? act(null, t('Overwrite'), t.n(off.length, 'Leaves only these. Turns off {n} source', 'Leaves only these. Turns off {n} sources'), () => restore(list, more, off, stars)) : '');
  box.querySelector('input:checked')?.focus({ preventScroll: true });
}

async function restore(list, more, off, stars) {
  if (!navigator.onLine) { toast(t('Restoring needs a connection.')); return; }
  const names = off.length > 3 ? t('{n} sources', { n: off.length }) : off.map(siteName).join(', ');
  if (off.length && !confirm(t('Turn off {names}? Their articles and episodes are deleted from this device. Starred ones stay.', { names }))) return;
  const note = progressNote('restoring');
  let got = { added: 0, gone: 0 }, lost = false;
  settings = await OPDB.saveSettings({ sites: [...settings.sites.filter((id) => !off.includes(id)), ...more] });
  navigator.storage?.persist?.();
  for (const id of off) { await unqueue(id); await OPSync.removeSite(id); }
  if (route().name === 'sites') render();
  if (stars.length) {
    const say = (n) => note.set(t('Bringing back starred articles… {n} of {total}', { n, total: stars.length }));
    say(0);
    try { got = await OPSync.restoreStars(stars, say); } catch { lost = true; }
  }
  note.done();
  if (route().name === 'sites') drawAccount(); // is there more?
  const said = [more.length ? t.n(more.length, 'Turned on {n} source', 'Turned on {n} sources') : null, off.length ? t.n(off.length, 'Turned off {n} source', 'Turned off {n} sources') : null,
    got.added ? t.n(got.added, '{n} starred article is back', '{n} starred articles are back') : null, got.gone ? t.n(got.gone, '{n} starred article is no longer on the server', '{n} starred articles are no longer on the server') : null,
    lost ? t('The starred articles didn’t all come.') : null].filter(Boolean);
  const here = lost ? new Set((await OPDB.listArticles()).map((a) => a.id)) : null;
  showNote('restored', said.join(' · '), lost ? { label: t('Try again'), onclick: () => restore(null, [], [], stars.filter((id) => !here.has(id))) } : null);
  if (route().name === 'home') renderHome(scrollY);
  if (more.length) syncSources(more); // as when they are added by hand
}

/** Signed in on a device with no sources: another's can come here. Offered until they close it or go on. */
async function offerRestore() {
  const user = account?.user?.id;
  if (!user || settings.sites.length || !navigator.onLine || await OPDB.getMeta('restoreOffered', null) === user) return;
  const got = await OPSync.restorable().catch(() => null);
  if (!got?.lists.length || settings.sites.length || document.querySelector('.restore-box:not([hidden])')) return;
  showNote('restore', t('You have sources on another device.'), { label: t('Restore'), onclick: () => {
    restoreNow = true;
    if (route().name === 'sites') drawAccount(); else location.hash = '#/sites';
  } }, () => OPDB.setMeta('restoreOffered', user));
}

async function renderWhatsNew() {
  const list = await loadChanges();
  if (leftPage('whatsnew')) return;
  $view.replaceChildren(h('div', { class: 'whatsnew' },
    h('h2', { class: 'section-title' }, t("What's new")),
    h('p', { class: 'hint' }, t('You have version {version}.', { version: APP_VERSION })),
    list.length ? h('div', { class: 'panel changes-list' }, list.map(versionBlock)) : h('p', { class: 'hint' }, t('Connect to the internet to see the notes.'))));
}

function reloadApp() {
  if (OPSync.running && !confirm(t('A sync is running. Reload now and stop it?'))) return;
  location.reload();
}

/** Where the pop-up bars go: at the bottom, the newest lowest, none over another. */
function noteStack() {
  let el = document.querySelector('.note-stack');
  if (!el) document.body.append(el = h('div', { class: 'note-stack' }));
  return el;
}

/**
 * A notice in an info bar at the bottom, as for updates: text, × and an optional
 * action ({label, href} or {label, onclick}). `kind` names it: one of each kind at a time.
 * `onClose`: they closed it, or took the action.
 */
function showNote(kind, text, action, onClose) {
  document.querySelector(`.note-bar[data-kind="${kind}"]`)?.remove();
  const close = () => { bar.remove(); onClose?.(); };
  // Beside the text when both fit on a line, else under it.
  const act = !action ? null : action.href
    ? h('a', { class: 'toast-action', href: action.href, onclick: close }, action.label)
    : h('button', { class: 'toast-action', type: 'button', onclick: () => { close(); action.onclick(); } }, action.label);
  const bar = h('div', { class: 'update-bar note-bar', role: 'status', 'data-kind': kind, 'data-at': Date.now() },
    h('div', { class: 'update-head' },
      h('div', { class: 'note-line' }, h('span', {}, text), act),
      h('button', { class: 'update-close', type: 'button', 'aria-label': t('Dismiss'), onclick: close }, '×')));
  noteStack().append(bar);
  return bar;
}

/** An info bar for something under way on this page, with a spinner; it goes with done(), or on leaving the page. */
function waitNote(kind) {
  let timer = null, bar = null;
  const done = () => { clearTimeout(timer); bar?.remove(); bar = null; removeEventListener('hashchange', done); };
  const show = (text, after = 0) => {
    done();
    addEventListener('hashchange', done);
    const open = () => { bar = showNote(kind, [h('span', { class: 'spin', 'aria-hidden': 'true' }), text]); bar.classList.add('waiting'); };
    if (after) timer = setTimeout(open, after); else open();
  };
  return { show, done };
}

/** An info bar that follows a download, on other pages too: set(text) as it goes on, done() at its end. Closed by hand, it stays closed. */
function progressNote(kind) {
  let bar = null, over = false;
  const line = h('span', { 'aria-live': 'off' }); // said once, not at every step
  return {
    set(text) {
      line.textContent = text;
      if (bar || over) return;
      bar = showNote(kind, [h('span', { class: 'spin', 'aria-hidden': 'true' }), line], null, () => { over = true; });
      bar.classList.add('waiting');
    },
    done() { over = true; bar?.remove(); },
  };
}

/** The first sync: its articles are here; the rest goes on in the background. */
function showSyncNote() {
  if (document.querySelector('.note-bar[data-kind="sync"]')) return;
  showNote('sync', t('Your articles are ready to read. Pictures, podcasts and videos keep downloading in the background.'),
    route().name !== 'home' ? { label: t('Show'), href: '#/' } : null);
}

/** "A new version is available", what's new in it, and Reload: until reloaded or dismissed. */
function showUpdate() {
  if (document.querySelector('.update-bar[data-kind=update]')) return;
  // What's new shows after the reload (the "Updated to version X" note), not here.
  const bar = h('div', { class: 'update-bar', role: 'status', 'data-kind': 'update' },
    h('div', { class: 'update-head' },
      h('span', {}, t('A new version is available.')),
      h('button', { class: 'toast-action', type: 'button', onclick: reloadApp }, t('Reload')),
      h('button', {
        class: 'update-close', type: 'button', 'aria-label': t('Dismiss'),
        onclick: () => bar.remove(),
      }, '×')));
  noteStack().prepend(bar);
}

/* ---------- boot ---------- */

OPI18N.applyStatic(); // the header buttons in index.html
// The beta app (see OP_NS in db.js) says so next to the name, and in the tab title.
if (self.OP_NS) {
  document.getElementById('brand').append(h('span', { class: 'beta-badge' }, 'beta'));
  document.title += ' beta';
}
applyAppearance();
// The first time there is nothing to read: the sources, to choose from. Back leads to the list.
if (!IN_APP && route().name === 'home' && !settings.sites.length && !(await OPDB.getMeta('sourcesShown', false))) {
  OPDB.setMeta('sourcesShown', true);
  if (!(await OPDB.listArticles()).length) history.pushState(null, '', '#/sources');
}
// First open: the source list comes in after the first screen, which is then drawn again (Settings asks for it itself).
if (!catalog.length && !['sites', 'sources'].includes(route().name)) {
  refreshCatalog().then((changed) => { if (changed && ['home', 'article', 'show', 'episode'].includes(route().name)) render(); });
} else if (route().name === 'home') {
  // Sources' icons may be new or changed; the list on screen is drawn again only then.
  const logos = () => catalog.map((s) => `${s.id} ${s.logo || ''}`).join(), before = logos();
  refreshCatalog().then(async () => {
    if (logos() === before || route().name !== 'home') return;
    await renderHome(scrollY);
  });
}
addEventListener('op-picks', () => { if (!progress) renderStatus(); });
addEventListener('op-reads', () => { if (route().name === 'home') renderHome(scrollY); }); // read or starred on another device
if (IN_APP) await refreshAccount(); // the app signed it in: nothing is known here yet
await render();
if (!IN_APP) {
  refreshAccount().then(() => { OPSync.sendMine(); offerRestore(); }); // who is signed in, and what its other devices read, starred and voted
  let last = Date.now(); // back in the app after a while: those again
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - last > 60e3) { last = Date.now(); OPSync.sendMine(); if (account?.user?.admin) refreshAccount(); } });
}
addEventListener('online', refreshAccount);
addEventListener('online', () => { if (route().name === 'sites') checkRestore?.(); });
renderStatus();

// Just updated: offer what changed since the version this device last ran
// (once). A first install has nothing to compare with, and sees no note.
if (!IN_APP) {
  const stored = await OPDB.getMeta('seenVersion', null);
  const seen = stored ?? APP_VERSION;
  if (compareVersions(seen, APP_VERSION) < 0) {
    setTimeout(async () => {
      const news = changesBetween(await loadChanges(), seen, APP_VERSION);
      if (news.length) toast(t('Updated to version {version}', { version: APP_VERSION }), 10000, { label: t("What's new"), run: () => showChanges(news) });
    }, 1200);
  }
  if (stored !== APP_VERSION) OPDB.setMeta('seenVersion', APP_VERSION); // first install too, so its next update is noted
}
if (!IN_APP) {
  OPSync.runPicks(); // carry on with episodes asked for before the app was closed
  addEventListener('online', OPSync.resumePicks);
  navigator.connection?.addEventListener?.('change', OPSync.resumePicks);
  askBackground();
  setTimeout(syncBySelf, 2000);
  setInterval(syncBySelf, 60e3);
  addEventListener('online', syncBySelf);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncBySelf(); });
  addEventListener('op-synced', () => { renderStatus(); if (route().name === 'home') renderHome(scrollY); }); // by the service worker meanwhile
}
setInterval(renderStatus, 60e3);
