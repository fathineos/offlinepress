/* OfflinePress UI. Storage and sync live in db.js / sync.js (globals OPDB, OPSync). */

const $view = document.getElementById('view');
const $status = document.getElementById('status');
const $syncBtn = document.getElementById('sync-btn');
const $markAllBtn = document.getElementById('mark-all-btn');

// Semantic version: minor for features (or anything that resets what's stored here), patch for fixes.
// Keep in step with SHELL_CACHE in sw.js and the top entry of changelog.json (npm run check-version).
const APP_VERSION = '0.55.0';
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

const mb = (b) => { const m = (b || 0) / 1048576; return `${m > 0 && m < 10 ? m.toFixed(1) : Math.round(m)} MB`; };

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
const STAR = 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z';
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

/** "Queued · you're next · starts in about 2 min (11:42)": another device is syncing. */
/** "a few seconds", "about 40 s", "about 3 min", "about 1 h 20 min": rounded so it doesn't jitter. */
function duration(s) {
  if (s < 10) return 'a few seconds';
  if (s < 60) return `about ${Math.round(s / 10) * 10} s`;
  if (s < 3600) return `about ${Math.max(1, Math.round(s / 60))} min`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 300) * 5;
  return `about ${h} h${m ? ` ${m} min` : ''}`;
}

function queueLabel({ position, wait, eta }) {
  const place = position <= 1 ? 'you’re next' : `${position}${['th', 'st', 'nd', 'rd'][position % 100 > 10 && position % 100 < 14 ? 0 : position % 10] || 'th'} in line`;
  const mins = Math.round(wait / 60);
  const when = wait < 45 ? 'starts in under a minute'
    : `starts in about ${mins} min (${new Date(Date.now() + wait * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
  return `Queued · ${place} · ${when}${eta ? ` · yours takes ${duration(eta)}` : ''}`;
}

async function renderStatus() {
  $status.classList.toggle('offline', !navigator.onLine && !progress);
  $status.classList.toggle('queued', progress?.phase === 'queued');
  $syncBtn.classList.toggle('spinning', !!progress);
  if (!progress) $syncBtn.classList.remove('stopping');
  const tip = progress ? 'Stop sync' : 'Sync now';
  $syncBtn.setAttribute('aria-label', tip);
  $syncBtn.title = tip;
  if (progress) {
    let pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    // What is downloading now, most useful part first (the line is cut short on narrow screens).
    const n = (x) => x.toLocaleString();
    let label = progress.found
      ? `New articles: ${n(progress.found)} · checked ${progress.done}/${progress.total} sources`
      : `Checking ${progress.total} source${progress.total === 1 ? '' : 's'} for new articles…`;
    if (progress.phase === 'images') {
      label = `Downloading images ${n(progress.done)}/${n(progress.total)}${progress.bytes ? ` · ${mb(progress.bytes)}` : ''}${progress.low ? ' · low quality on mobile data' : ''}`;
    }
    if (progress.phase === 'queued') label = queueLabel(progress);
    if (progress.phase === 'media') {
      pct = progress.size ? Math.min(100, Math.round((progress.bytes / progress.size) * 100)) : 0;
      const what = progress.kind === 'video' ? 'videos' : 'podcasts';
      label = `Downloading ${what} ${progress.done + 1}/${progress.total} · ${mb(progress.bytes)}${progress.size ? ' of ' + mb(progress.size) : ''}`;
    }
    if (progress.phase === 'cleanup') { pct = 100; label = 'Finishing: removing old articles and files…'; }
    // Built once per sync and updated in place (no flicker while it counts).
    if (!$status.querySelector('.progress-label')) {
      $status.replaceChildren(
        h('div', { class: 'progress-row' }, h('span', { class: 'progress-label' }), h('span', { class: 'progress-eta' })),
        h('div', { class: 'bar-progress' }, h('i', {})));
    }
    $status.querySelector('.progress-label').textContent = label;
    // Time left, from what remains to download and this device's speed.
    $status.querySelector('.progress-eta').textContent = progress.eta != null && progress.phase !== 'queued' ? `${duration(progress.eta)} left` : '';
    $status.querySelector('.bar-progress').classList.toggle('waiting', progress.phase === 'queued');
    $status.querySelector('.progress-label').title = progress.phase === 'queued' ? 'Another device is syncing; this one starts when it is done' : '';
    $status.querySelector('.bar-progress i').style.width = (progress.phase === 'queued' ? 0 : progress.phase === 'articles' ? Math.max(5, pct) : pct) + '%';
    return;
  }
  $status.replaceChildren();
  const last = await OPDB.getMeta('lastSync', null);
  const parts = [];
  if (!navigator.onLine) parts.push('Offline — reading saved articles');
  const picks = [...OPSync.pickState.values()];
  const getting = picks.filter((p) => p.state === 'downloading' || p.state === 'preparing').length;
  if (getting) parts.push(`Getting ${getting} episode${getting === 1 ? '' : 's'}…`);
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
    progress = { phase: 'articles', done: 0, total: settings.sites.length };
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
    if (r.media) bits.push(`${r.media} episode${r.media === 1 ? '' : 's'}`); // videos and podcasts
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
    if (OPSync.running) toast('Still syncing');
    else sync({ manual: true });
  });
  addEventListener('touchcancel', reset);
})();

window.addEventListener('online', renderStatus);
window.addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderStatus(); });

/* ---------- routing ---------- */

function route() {
  const hash = location.hash.slice(1) || '/';
  let m;
  if ((m = hash.match(/^\/a\/([\w-]+)$/))) return { name: 'article', id: m[1] };
  if (hash === '/sites') return { name: 'sites' };
  if (hash === '/stats') return { name: 'stats' };
  if (hash === '/search') return { name: 'search' };
  if (hash === '/whatsnew') return { name: 'whatsnew' };
  if ((m = hash.match(/^\/show\/([\w-]+)$/))) return { name: 'show', id: m[1] };
  return { name: 'home' };
}

let lastRoute = null, lastArticle = null;
async function render() {
  const r = route();
  // Opening an article marks it read; a redraw of the same one (after a sync,
  // say) doesn't, so "mark unread" in the reader sticks.
  const opened = r.name === 'article' && !(lastRoute === 'article' && lastArticle === r.id);
  lastArticle = r.name === 'article' ? r.id : null;
  if (lastRoute === 'home' && r.name !== 'home') sessionStorage.setItem('scroll', String(scrollY));
  // The gear is lit on the settings pages; tapping it there goes back to the list.
  const inSettings = r.name === 'sites' || r.name === 'stats' || r.name === 'whatsnew';
  const gear = document.getElementById('sites-btn');
  gear.classList.toggle('on', inSettings);
  gear.setAttribute('href', inSettings ? '#/' : '#/sites');
  gear.setAttribute('aria-label', inSettings ? 'Close settings' : 'Sites and settings');
  gear.title = inSettings ? 'Close settings' : 'Sites and settings';
  // The magnifier is lit on the search page; tapping it there goes back to the list.
  const searchBtn = document.getElementById('search-btn');
  searchBtn.classList.toggle('on', r.name === 'search');
  searchBtn.setAttribute('href', r.name === 'search' ? '#/' : '#/search');
  searchBtn.setAttribute('aria-label', r.name === 'search' ? 'Close search' : 'Search');
  clearInterval(statsTimer);
  $markAllBtn.hidden = r.name !== 'home'; // ✓✓ only makes sense on the list
  if (r.name === 'article') await renderArticle(r.id, opened);
  else if (r.name === 'sites') await renderSites();
  else if (r.name === 'stats') await renderStats();
  else if (r.name === 'show') await renderShow(r.id);
  else if (r.name === 'search') await renderSearch();
  else if (r.name === 'whatsnew') await renderWhatsNew();
  else await renderHome(lastRoute === 'article');
  lastRoute = r.name;
}
window.addEventListener('hashchange', render);

/* ---------- home: article list ---------- */

/** The chip in use. Older names: 'all' is now Unread, 'saved' is now Starred; the Read chip is gone. */
const getFilter = () => ({ all: 'unread', saved: 'starred', read: 'unread' })[sessionStorage.getItem('filter')] || sessionStorage.getItem('filter') || 'unread';
/** "Include read": type and site chips show read items too (Unread and Starred never change). */
const getWithRead = () => sessionStorage.getItem('withRead') === '1';

const KINDS = [['news', 'News'], ['podcast', 'Podcasts'], ['video', 'Video']];
/** 'news', 'podcast' or 'video' (older catalogs don't say: guess from the article). */
const siteKind = (id) => catalog.find((s) => s.id === id)?.kind || 'news';
const articleKind = (a) => a.media ? (a.media.type.startsWith('video') ? 'video' : 'podcast') : siteKind(a.siteId);

/** Starred shows everything starred; other chips show unread items, or all with "Include read". */
function applyFilter(list, f, withRead = false) {
  if (f === 'starred') return list.filter((a) => a.starred);
  const pool = withRead ? list : list.filter((a) => !a.read);
  if (f.startsWith('kind:')) return pool.filter((a) => articleKind(a) === f.slice(5));
  if (f !== 'unread') return pool.filter((a) => a.siteId === f);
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

async function renderHome(restoreScroll) {
  const all = await OPDB.listArticles();
  const filter = getFilter();
  const switchable = filter !== 'unread' && filter !== 'starred';
  const withRead = getWithRead() && switchable;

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
    counters.push(() => { const n = count(); small.textContent = n === 0 && id !== 'unread' ? '' : n; });
    return h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(filter === id),
      onclick: () => { sessionStorage.setItem('filter', id); scrollTo(0, 0); render(); },
    }, label, small);
  };
  // The numbers count what the chip would show: unread items, or all of them with "Include read".
  const unreadOf = (pred) => () => all.filter((a) => (withRead || !a.read) && pred(a)).length;

  // ★ Starred only shows while something is starred (or it is the current filter).
  const starredChip = chip('starred', [h('span', { class: 'star-glyph' }, '★'), ' Starred'], () => all.filter((a) => a.starred).length);
  counters.push(() => { starredChip.hidden = filter !== 'starred' && !all.some((a) => a.starred); });

  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Filter' },
    chip('unread', 'Unread', () => all.filter((a) => !a.read).length),
    starredChip,
    kindsPresent.length > 1 ? kindsPresent.map(([k, label]) => chip('kind:' + k, label, unreadOf((a) => articleKind(a) === k))) : null,
    sitesWithArticles.map((id) => chip(id, h('span', { lang: siteLang(id) }, siteShort(id)), unreadOf((a) => a.siteId === id))));

  const setWithRead = (on) => { sessionStorage.setItem('withRead', on ? '1' : '0'); scrollTo(0, 0); render(); };
  const includeRead = !switchable ? null : h('label', { class: 'include-read' },
    'Include read',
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
  const redraw = async () => { const y = scrollY; await renderHome(); scrollTo(0, y); };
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
    if (message) toast(message, leaving.length ? 6000 : 2500, leaving.length ? { label: 'Undo', run: undo } : undefined);
  };
  const setRead = async (list, read, message) => {
    for (const a of list) a.read = read;
    await OPDB.setRead(list.map((a) => a.id), read);
    apply(list, async () => { await OPDB.setRead(list.map((a) => a.id), !read); redraw(); }, message);
  };
  const setStar = async (a, starred) => {
    a.starred = starred;
    await OPDB.updateArticle(a.id, { starred });
    apply([a], async () => { await OPDB.updateArticle(a.id, { starred: !starred }); redraw(); },
      starred ? '★ Starred — kept until you unstar it' : 'Unstarred');
  };
  const toggleRead = (a) => setRead([a], !a.read, a.read ? 'Marked as unread' : 'Marked as read');

  // ✓✓ (top bar) marks everything in the current filter read, with Undo.
  const markAll = $markAllBtn;
  markAll.onclick = async () => {
    const changed = shown.filter((a) => !a.read);
    if (!changed.length) return;
    await setRead(changed, true, `Marked ${changed.length} as read`);
  };

  const list = h('ul', { class: 'list' });
  let day = null;
  for (const a of shown) {
    const d = dayLabel(a.publishedAt);
    if (d !== day) { day = d; list.append(h('li', { class: 'day' }, d)); }
    const star = h('span', { class: 'star', 'aria-label': 'Starred' }, '★');
    // Swipe right to star, left to mark read (again to undo). Keys s and r do the same.
    const link = h('a', {
      href: `#/a/${a.id}`, draggable: 'false',
      onkeydown: (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === 's') setStar(a, !a.starred);
        else if (e.key === 'r') toggleRead(a);
      },
    },
      h('div', {},
        h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), h('span', {}, ago(a.publishedAt)), h('span', {}, `· ${lengthLabel(a)}`), star),
        h('h2', { lang: a.lang }, a.title),
        a.excerpt ? h('p', { lang: a.lang }, a.excerpt) : null),
      a.image ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }) : null);
    const li = h('li', { class: 'item' + (a.image ? '' : ' noimg') },
      h('div', { class: 'swipe-bg', 'aria-hidden': 'true' },
        h('span', { class: 'swipe-star' }, svg(STAR)), h('span', { class: 'swipe-read' }, svg(TICK))),
      link);
    swipeable(li, link, { onRight: () => setStar(a, !a.starred), onLeft: () => toggleRead(a) });
    rows.set(a.id, { li, star });
    paint(a);
    list.append(li);
  }

  const caughtUp = all.length && filter !== 'starred' && !withRead;
  const body = shown.length ? list : h('div', { class: 'empty' },
    h('h2', {}, caughtUp ? 'All caught up' : all.length ? 'Nothing here' : 'No articles yet'),
    h('p', {}, caughtUp ? 'Nothing unread here.' : all.length ? 'Try another filter.' : navigator.onLine ? 'Tap sync to download articles from your sites.' : 'Connect to the internet once to download articles.'),
    caughtUp && switchable && applyFilter(all, filter, true).length ? h('button', { class: 'btn secondary', type: 'button', onclick: () => setWithRead(true) }, 'Show what I have read') : null,
    !all.length && navigator.onLine ? h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, 'Sync now') : null);

  refresh();
  $view.replaceChildren(chips, ...(includeRead ? [includeRead] : []), body);
  hideBroken(list);
  if (restoreScroll) scrollTo(0, Number(sessionStorage.getItem('scroll') || 0));
}

/* ---------- reader ---------- */

async function renderArticle(id, opened = false) {
  const a = await OPDB.getArticle(id);
  if (!a) { $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Article not found'), h('a', { class: 'btn', href: '#/' }, 'Back'))); return; }
  if (opened && !a.read) { a.read = true; await OPDB.updateArticle(id, { read: true }); }

  const starBtn = h('button', {
    class: 'icon-btn star-btn' + (a.starred ? ' on' : ''), type: 'button', 'aria-pressed': String(!!a.starred),
    'aria-label': 'Star (keep this article)', title: 'Star · starred items are never removed automatically',
    onclick: async () => {
      a.starred = !a.starred;
      await OPDB.updateArticle(id, { starred: a.starred });
      starBtn.classList.toggle('on', a.starred);
      starBtn.setAttribute('aria-pressed', String(a.starred));
      toast(a.starred ? '★ Starred — kept until you unstar it' : 'Unstarred');
    },
  }, svg(STAR));

  // Opening it marked it read; ✓ marks it unread again. On one marked unread,
  // ✓ marks it read and moves on to the next unread item.
  const next = await nextUnread(id, getFilter());
  const doneAndNext = async () => {
    a.read = true;
    await OPDB.updateArticle(id, { read: true });
    if (next) { location.replace(`#/a/${next.id}`); toast('Marked as read'); }
    else { location.replace('#/'); toast('Marked as read · all caught up'); }
  };
  const readBtn = h('button', {
    class: 'icon-btn on-tick', type: 'button',
    onclick: async () => {
      if (!a.read) return doneAndNext();
      a.read = false;
      paintRead();
      toast('Marked as unread');
      await OPDB.updateArticle(id, { read: false });
    },
  }, svg(TICK));
  const paintRead = () => {
    readBtn.setAttribute('aria-pressed', String(!!a.read));
    readBtn.setAttribute('aria-label', a.read ? 'Mark as unread' : 'Mark as read and open the next unread');
    readBtn.title = a.read ? 'Read · tap to mark unread' : 'Mark as read · next unread';
  };
  paintRead();

  // Share: a link to the article alone (server page /s/<id>), for anyone.
  const shareBtn = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'Share', title: 'Share a link to this article',
    onclick: async () => {
      const link = new URL(`s/${a.slug || a.id}`, document.baseURI).href; // older copies have no slug: the id link redirects to it
      if (navigator.share) {
        try { await navigator.share({ title: a.title, url: link }); } catch (e) { if (e.name !== 'AbortError') toast('Could not share: ' + e.message); }
        return;
      }
      try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { prompt('Copy this link', link); }
    },
  }, svg(SHARE));

  const font = (d) => async () => {
    settings = await OPDB.saveSettings({ fontScale: Math.min(1.6, Math.max(0.8, +(settings.fontScale + d).toFixed(2))) });
    applyAppearance();
  };

  const content = h('div', { class: 'content', lang: a.lang || null });
  content.innerHTML = a.content; // sanitised on the server; CSP blocks any script
  const showLead = a.image && !a.media && !a.content.includes(a.image);
  const player = a.media ? mediaPlayer(a) : null;


  $view.replaceChildren(h('article', { class: 'reader' },
    h('div', { class: 'reader-tools' },
      h('a', { class: 'icon-btn', href: '#/', 'aria-label': 'Back to list', title: 'Back' }, svg('M15 5l-7 7 7 7')),
      h('div', { class: 'group' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Smaller text', onclick: font(-0.1) }, 'A−'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Larger text', onclick: font(0.1) }, 'A+'),
        shareBtn,
        readBtn,
        starBtn)),
    h('div', { class: 'kicker', lang: siteLang(a.siteId) }, siteName(a.siteId)),
    h('h1', { lang: a.lang || null }, a.title),
    h('div', { class: 'byline' }, [a.byline, new Date(a.publishedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), a.media ? lengthLabel(a) : `${readMins(a)} min read`].filter(Boolean).join(' · ')),
    showLead ? h('img', { class: 'lead', src: a.image, alt: '' }) : null,
    player,
    a.media ? offlineStatus(a) : null,
    siteKind(a.siteId) === 'podcast' ? h('p', { class: 'hint' }, h('a', { href: `#/show/${a.siteId}` }, `All episodes of ${siteName(a.siteId)} ›`)) : null,
    content,
    h('div', { class: 'reader-foot' },
      h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗'),
      a.read ? (next ? h('a', { class: 'btn', href: `#/a/${next.id}` }, 'Next unread →') : h('a', { class: 'btn secondary', href: '#/' }, 'Back to list'))
        : h('button', { class: 'btn', type: 'button', onclick: doneAndNext }, next ? 'Mark read · next →' : 'Mark read · back to list'))));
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

/* ---------- search ---------- */

/** Text for matching: lower case, no accents, ς as σ (as the server folds it). */
const fold = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

/**
 * Search the server's articles by title, and its sources by name. Results
 * from a source this device hasn't added ask to add it first. Offline, only
 * this device's articles are searched.
 */
async function renderSearch() {
  const input = h('input', {
    type: 'search', class: 'search-input', placeholder: 'Search titles and sources', 'aria-label': 'Search',
    autocomplete: 'off', enterkeyhint: 'search', value: sessionStorage.getItem('search') || '',
  });
  const results = h('div', { class: 'search-results' });
  $view.replaceChildren(h('div', { class: 'search' }, input, results));

  let timer = null, seq = 0;
  const run = async () => {
    const text = input.value.trim();
    sessionStorage.setItem('search', input.value);
    const mine = ++seq;
    if (fold(text).replace(/[^\p{L}\p{N}]/gu, '').length < 2) { results.replaceChildren(h('p', { class: 'hint' }, 'Type at least two letters. Greek works with or without accents, and in Latin letters too.')); return; }
    let found, offline = !navigator.onLine;
    if (!offline) {
      try {
        const r = await fetch('api/search?q=' + encodeURIComponent(text));
        if (!r.ok) throw new Error('HTTP ' + r.status);
        found = await r.json();
      } catch { offline = true; }
    }
    if (offline) { // this device's articles and the source list it has
      const words = fold(text).match(/[\p{L}\p{N}]+/gu) || [];
      const has = (hay) => words.every((w) => hay.includes(w));
      found = {
        sites: catalog.filter((s) => has(fold([s.id, s.name, s.short, s.description, s.url].join(' ')))).map((s) => s.id),
        articles: (await OPDB.listArticles()).filter((a) => has(fold(a.title) + ' ' + (a.slug || '').replaceAll('-', ' '))).slice(0, 50),
      };
    }
    if (mine !== seq) return; // a newer search is on its way
    showResults(found, offline);
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); input.blur(); } });

  const added = (id) => settings.sites.includes(id);
  const addSite = async (id) => {
    if (!added(id)) settings = await OPDB.saveSettings({ sites: [...settings.sites, id] });
  };

  function showResults({ sites, articles }, offline) {
    const known = sites.filter((id) => site(id));
    const sources = known.length ? [
      h('h2', { class: 'section-title' }, 'Sources'),
      h('div', { class: 'panel' }, known.map((id) => {
        const s = site(id);
        const btn = h('button', { class: 'btn' + (added(id) ? ' secondary' : ''), type: 'button', disabled: added(id) }, added(id) ? '✓ Added' : 'Add');
        btn.addEventListener('click', async () => {
          await addSite(id);
          btn.textContent = '✓ Added'; btn.disabled = true; btn.classList.add('secondary');
          toast(`Added ${s.name} · sync to download its articles`);
        });
        return h('div', { class: 'row' },
          h('span', { class: 'label' }, h('span', { lang: s.lang }, s.name), s.description ? h('small', {}, s.description) : null), btn);
      })),
    ] : [];
    const list = h('ul', { class: 'list' }, articles.map((a) => {
      const link = h('a', { href: `#/a/${a.id}` },
        h('div', {},
          h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), h('span', {}, ago(a.publishedAt)),
            added(a.siteId) ? null : h('span', { class: 'not-added' }, 'not added')),
          h('h2', { lang: a.lang || siteLang(a.siteId) }, a.title)),
        a.image ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async' }) : null);
      link.addEventListener('click', (e) => { e.preventDefault(); openResult(a); });
      return h('li', { class: 'item' + (a.image ? '' : ' noimg') }, link);
    }));
    results.replaceChildren(
      offline ? h('p', { class: 'hint' }, 'Offline: searching only the articles on this device.') : '',
      ...sources,
      articles.length ? h('h2', { class: 'section-title' }, 'Articles') : '',
      articles.length ? list : (known.length ? '' : h('div', { class: 'empty' }, h('h2', {}, 'Nothing found'), h('p', {}, 'Search looks at article titles and source names.'))));
    hideBroken(results);
  }

  /** Open a result: this device's copy, or the server's (asking to add its source first). */
  async function openResult(a) {
    if (await OPDB.getArticle(a.id)) { location.hash = `#/a/${a.id}`; return; }
    if (!added(a.siteId)) {
      const ok = await ask(h('div', {}, h('strong', { lang: siteLang(a.siteId) }, siteName(a.siteId)),
        ' isn’t one of your sources. Add it to read this article, and get its new articles each time you sync?'), 'Add and open');
      if (!ok) return;
      await addSite(a.siteId);
      toast(`Added ${siteName(a.siteId)} · sync to download its other articles`);
    }
    try {
      const r = await fetch('api/article?id=' + encodeURIComponent(a.id));
      if (!r.ok) throw new Error(r.status === 404 ? 'it is no longer on the server' : 'HTTP ' + r.status);
      await OPDB.addArticles([(await r.json()).article]);
      location.hash = `#/a/${a.id}`;
    } catch (e) {
      toast('Could not open it: ' + (navigator.onLine ? e.message : 'you are offline'));
    }
  }

  if (input.value.trim()) run(); else results.replaceChildren(h('p', { class: 'hint' }, 'Search article titles on the server, and the sources you can add.'));
  input.focus();
}

/** A small dialog: resolves true for `yes`, false for Cancel. */
function ask(message, yes) {
  return new Promise((resolve) => {
    const close = (v) => { box.remove(); resolve(v); };
    const box = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === box) close(false); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
        message,
        h('div', { class: 'sheet-actions' },
          h('button', { class: 'btn secondary', type: 'button', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: 'btn', type: 'button', onclick: () => close(true) }, yes))));
    document.body.append(box);
    box.querySelector('.sheet-actions .btn:last-child').focus();
  });
}

/* ---------- a podcast's episodes ---------- */

let showListener = null;

/** Every episode a podcast has: pick which to download, or all. */
async function renderShow(siteId) {
  const s = site(siteId);
  if (!s) { $view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Podcast not found'), h('a', { class: 'btn', href: '#/sites' }, 'Back'))); return; }
  const back = h('a', { class: 'icon-btn', href: '#/sites', 'aria-label': 'Back', title: 'Back', onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, svg('M15 5l-7 7 7 7'));
  const box = h('div', {}, h('p', { class: 'hint' }, 'Loading episodes…'));
  $view.replaceChildren(
    h('div', { class: 'stats-head' }, back, h('h2', { class: 'section-title', lang: s.lang }, s.name)),
    s.description ? h('p', { class: 'hint' }, s.description) : null,
    box);

  let list;
  try { list = await OPSync.episodes(siteId); } catch {
    box.replaceChildren(h('p', { class: 'hint' }, navigator.onLine ? 'Could not load the episodes from the server.' : 'The full list of episodes needs a connection.'));
    return;
  }
  if (route().name !== 'show') return;

  // Size at the chosen quality: the feed gives the full size; smaller versions
  // are about 64 kbps (medium) and 32 kbps (low). Unknown: the show's average.
  const q = OPSync.quality(settings);
  const known = list.filter((e) => e.bytes || e.duration);
  const avgSecs = known.length ? known.reduce((t, e) => t + (e.duration || e.bytes / 16000), 0) / known.length : 3600;
  const secs = (e) => e.duration || (e.bytes ? e.bytes / 16000 : avgSecs); // ~128 kbps when only the size is known
  const size = (e) => q === 'high' ? (e.bytes || secs(e) * 16000) : secs(e) * (q === 'medium' ? 8000 : 4000);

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
      cell.replaceChildren(h('span', { class: 'ep-ok' }, '✓ On device'),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: async () => { await OPSync.removeEpisode(e.id); onDevice.delete(e.id); paintAll(); } }, 'Remove'));
    } else if (st?.state === 'preparing') {
      cell.replaceChildren(h('span', { class: 'ep-wait' }, st.position > 1 ? `Server: ${st.position} in line` : 'Server is getting it…'),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: () => OPSync.unpick([e.id]) }, 'Cancel'));
    } else if (st?.state === 'downloading') {
      const pct = st.size ? Math.round((st.bytes / st.size) * 100) : 0;
      cell.replaceChildren(h('span', { class: 'ep-wait' }, `Downloading ${pct}%`),
        h('button', { class: 'ep-btn quiet', type: 'button', onclick: () => OPSync.unpick([e.id]) }, 'Cancel'));
    } else {
      cell.replaceChildren(...[
        st?.state === 'failed' ? h('span', { class: 'ep-err', title: st.error || '' }, 'Failed') : null,
        h('button', { class: 'ep-btn', type: 'button', onclick: () => { OPSync.pick([e.id]); } }, st?.state === 'failed' ? 'Retry' : 'Download'),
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
    allBtn.textContent = m.length ? `Download all ${m.length} (about ${total > 2 ** 30 ? (total / 2 ** 30).toFixed(1) + ' GB' : mb(total)})` : 'All episodes are on this device';
    summary.textContent = `${list.length} episode${list.length === 1 ? '' : 's'} · ${onDevice.size} on this device · ${q} quality`;
  };
  allBtn.onclick = () => {
    const m = missing();
    const total = m.reduce((t, e) => t + size(e), 0);
    const gb = total > 2 ** 30 ? (total / 2 ** 30).toFixed(1) + ' GB' : mb(total);
    if (!confirm(`Download ${m.length} episodes (about ${gb}) to this device? Older episodes are fetched by the server first, one at a time, so this can take a while.`)) return;
    OPSync.pick(m.map((e) => e.id));
  };

  const ul = h('ul', { class: 'episodes' }, list.map((e) => {
    const cell = h('div', { class: 'ep-action' });
    cells.set(e.id, cell);
    return h('li', {},
      h('div', { class: 'ep-text' },
        h('b', { lang: s.lang }, e.title),
        h('small', {}, [e.publishedAt ? new Date(e.publishedAt).toLocaleDateString() : null, e.duration ? clock(e.duration) : null, `~${mb(size(e))}`].filter(Boolean).join(' · '))),
      cell);
  }));
  box.replaceChildren(h('div', { class: 'actions show-actions' }, allBtn), summary, h('div', { class: 'panel' }, ul));
  paintAll();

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

/* ---------- stats ---------- */

let statsTimer = null;

/** Devices syncing now, and how many times each source was downloaded. Refreshes every 10 s. */
async function renderStats() {
  const num = (n) => (n ? n.toLocaleString() : '–');
  const back = h('a', { class: 'icon-btn', href: '#/sites', 'aria-label': 'Back to settings', title: 'Back' }, svg('M15 5l-7 7 7 7'));
  const box = h('div', {}, h('p', { class: 'hint' }, 'Loading…'));
  $view.replaceChildren(h('div', { class: 'stats-head' }, back, h('h2', { class: 'section-title' }, 'Stats')), box);

  const draw = async () => {
    let s;
    try {
      const midnight = new Date().setHours(0, 0, 0, 0);
      const r = await fetch(`api/stats?today=${midnight}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      s = await r.json();
    } catch {
      box.replaceChildren(h('p', { class: 'hint' }, navigator.onLine ? 'Could not load stats from the server.' : 'Stats need a connection to the server.'));
      return;
    }
    if (route().name !== 'stats') return;
    const by = Object.fromEntries(s.sites.map((x) => [x.id, x]));
    const d = s.devices;
    const tile = (n, label) => h('div', { class: 'tile' }, h('b', {}, String(n)), h('span', {}, label));
    const head = h('tr', {}, h('th', {}, 'Source'), h('th', {}, 'Today'), h('th', {}, '7 days'), h('th', {}, '30 days'), h('th', {}, 'Total'));
    const sections = KINDS.map(([k, label]) => {
      const list = catalog.filter((x) => (x.kind || 'news') === k)
        .sort((x, y) => (by[y.id]?.total || 0) - (by[x.id]?.total || 0) || x.name.localeCompare(y.name));
      if (!list.length) return null;
      const sum = (f) => s.kinds?.[k]?.[f] ?? 0; // each device once, however many sources it uses
      return [
        h('h3', { class: 'stats-kind' }, label),
        h('div', { class: 'panel' }, h('table', { class: 'stats' },
          h('thead', {}, head.cloneNode(true)),
          h('tbody', {}, list.map((x) => h('tr', {},
            h('td', { lang: x.lang }, x.short || x.name),
            ['today', 'week', 'month', 'total'].map((f) => h('td', {}, num(by[x.id]?.[f])))))),
          h('tfoot', {}, h('tr', {}, h('td', {}, 'All'), ['today', 'week', 'month', 'total'].map((f) => h('td', {}, num(sum(f)))))))),
      ];
    });
    box.replaceChildren(
      h('div', { class: 'tiles' },
        h('div', { class: 'tile now' + (s.syncingNow ? ' live' : '') }, h('b', {}, String(s.syncingNow)), h('span', {}, s.syncingNow === 1 ? 'device syncing now' : 'devices syncing now')),
        h('div', { class: 'tile now' }, h('b', {}, String(s.waiting ?? 0)), h('span', {}, `waiting in line${s.typicalSyncSeconds ? ` · a sync takes about ${Math.max(1, Math.round(s.typicalSyncSeconds / 60))} min` : ''}`))),
      h('p', { class: 'hint' }, 'Devices that synced'),
      h('div', { class: 'tiles' }, tile(d.today, 'today'), tile(d.week, '7 days'), tile(d.month, '30 days'), tile(d.total, 'ever')),
      h('p', { class: 'hint' }, 'Devices that downloaded from each source. “All” counts each device once.'),
      ...sections.flat().filter(Boolean),
      h('p', { class: 'hint small' }, `Updated ${new Date(s.serverTime).toLocaleTimeString()} · refreshes every 10 seconds. Devices are counted by a random id the app makes; nothing else about them is stored.`));
  };
  await draw();
  statsTimer = setInterval(() => { if (document.visibilityState === 'visible') draw(); }, 10e3);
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
    const about = s.description ? h('small', { class: 'about' }, s.description) : null;
    const all = s.kind === 'podcast' ? h('a', { class: 'row-link', href: `#/show/${s.id}` }, 'All episodes ›') : null;
    const sub = s.lastError ? h('small', { class: 'err' }, 'Server could not fetch this site recently')
      : h('small', {}, new URL(s.url).hostname.replace(/^www\./, ''), ' · ', counts(s));
    return h('label', { class: 'row' },
      h('span', { class: 'label' }, h('span', { lang: s.lang }, s.name), about, sub, all),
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

  const select = (key, label, options, after, current = settings[key], hint) => h('label', { class: 'row' },
    h('span', { class: 'label' }, label, hint ? h('small', {}, hint) : null),
    h('select', { onchange: async (e) => { settings = await OPDB.saveSettings({ [key]: isNaN(e.target.value) ? e.target.value : Number(e.target.value) }); after?.(); } },
      options.map(([v, t]) => h('option', { value: v, selected: String(current) === String(v) }, t))));

  const EPISODES = [[1, 'Latest only'], [2, 'Latest 2'], [3, 'Latest 3'], [5, 'Latest 5']];
  /** Fewer: free the space now. More: fetch the older ones. */
  const keepChanged = (what) => async () => {
    const n = await OPSync.prune(settings);
    await OPSync.collectGarbage();
    toast(n ? `Removed ${n} older ${what}${n === 1 ? '' : 's'}` : `Press sync to download the older ${what}s`);
  };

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
      select('inlineImageDays', 'Pictures inside articles', [[1, 'Last day'], [2, 'Last 2 days'], [3, 'Last 3 days'], [7, 'Last week'], [0, 'All articles']], null, undefined,
        'Downloaded with sync for articles this recent. Older ones keep their main picture; the others load when you open the article online'),
      toggle('lowImagesOnCellular', 'Lower image quality on mobile data', conn === 'unknown' ? 'This browser can’t tell Wi-Fi from mobile data, so this can’t apply here' : 'Images download in low quality over mobile data, whatever the quality above'),
      toggle('wifiOnly', 'Only on Wi-Fi', conn === 'unknown' ? 'This browser can’t tell Wi-Fi from mobile data, so this can’t be enforced here' : `Now: ${conn}`),
      select('keepDays', 'Keep news for', [[2, '2 days'], [3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']], () => OPSync.prune(settings)),
      select('keepEpisodes', 'Keep podcast episodes', EPISODES, keepChanged('episode')),
      select('keepVideos', 'Keep videos', EPISODES, keepChanged('video'), settings.keepVideos ?? settings.keepEpisodes)),

    h('h2', { class: 'section-title' }, 'Reading'),
    h('div', { class: 'panel' },
      select('theme', 'Theme', [['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], applyAppearance),
      select('fontScale', 'Text size', [[0.9, 'Small'], [1, 'Normal'], [1.15, 'Large'], [1.3, 'Extra large']], applyAppearance)),

    h('h2', { class: 'section-title' }, 'Stats'),
    h('div', { class: 'panel' },
      h('a', { class: 'row', href: '#/stats' }, h('span', { class: 'label' }, 'Usage stats', h('small', {}, 'Devices syncing now and devices per source')), h('span', { 'aria-hidden': 'true' }, '›'))),

    h('h2', { class: 'section-title' }, 'About'),
    h('div', { class: 'panel' },
      h('a', { class: 'row', href: '#/whatsnew' }, h('span', { class: 'label' }, "What's new", h('small', {}, `Version ${APP_VERSION} · what changed in each version`)), h('span', { 'aria-hidden': 'true' }, '›'))),

    h('h2', { class: 'section-title' }, 'Storage'),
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
    .then((reg) => {
      reg.update().catch(() => {});
      reg.periodicSync?.unregister('op-sync').catch(() => {});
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
  h('h3', {}, `Version ${e.version}`, e.date ? h('small', {}, new Date(e.date + 'T12:00:00').toLocaleDateString(undefined, { dateStyle: 'medium' })) : null),
  h('ul', {}, e.changes.map((c) => h('li', {}, c))));

/** A sheet with the notes of `entries`; with `reload`, a Reload button too. */
function showChanges(entries, { title = "What's new", reload = false } = {}) {
  document.querySelector('.sheet-backdrop')?.remove();
  const close = () => box.remove();
  const box = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === box) close(); } },
    h('div', { class: 'sheet changes', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', {}, title),
      h('div', { class: 'changes-list' }, entries.length ? entries.map(versionBlock) : h('p', { class: 'hint' }, 'No notes for this version.')),
      h('div', { class: 'sheet-actions' },
        h('button', { class: 'btn secondary', type: 'button', onclick: close }, 'Close'),
        reload ? h('button', { class: 'btn', type: 'button', onclick: reloadApp }, 'Reload') : null)));
  document.body.append(box);
  box.querySelector('.sheet-actions .btn:last-child').focus();
}

/** Every version's notes (settings › What's new). */
async function renderWhatsNew() {
  const list = await loadChanges();
  $view.replaceChildren(h('div', { class: 'whatsnew' },
    h('h2', { class: 'section-title' }, "What's new"),
    h('p', { class: 'hint' }, `You have version ${APP_VERSION}.`),
    list.length ? h('div', { class: 'panel changes-list' }, list.map(versionBlock)) : h('p', { class: 'hint' }, 'Connect to the internet to see the notes.')));
}

function reloadApp() {
  if (OPSync.running && !confirm('A sync is running. Reload now and stop it?')) return;
  location.reload();
}

/** "A new version is available", what's new in it, and Reload: until reloaded or dismissed. */
async function showUpdate() {
  if (document.querySelector('.update-bar')) return;
  // This page still runs the old version: the notes are those after it.
  const news = changesBetween(await loadChanges(), APP_VERSION);
  if (document.querySelector('.update-bar')) return;
  const bar = h('div', { class: 'update-bar' + (news.length ? ' with-notes' : ''), role: 'status' },
    h('div', { class: 'update-head' },
      h('span', {}, 'A new version of OfflinePress is available.'),
      h('button', { class: 'toast-action', type: 'button', onclick: reloadApp }, 'Reload'),
      h('button', {
        class: 'update-close', type: 'button', 'aria-label': 'Dismiss',
        onclick: () => { bar.remove(); document.body.classList.remove('has-update', 'has-update-notes'); },
      }, '×')),
    news.length ? h('div', { class: 'update-notes' }, h('b', {}, "What's new"), news.map(versionBlock)) : null);
  document.body.append(bar);
  document.body.classList.add('has-update');
  if (news.length) document.body.classList.add('has-update-notes');
}

/* ---------- boot ---------- */

applyAppearance();
if (!catalog.length && navigator.onLine) {
  try { const r = await fetch('api/sites'); if (r.ok) { catalog = (await r.json()).sites; await OPDB.setMeta('catalog', catalog); } } catch {}
}
addEventListener('op-picks', () => { if (!progress) renderStatus(); });
await render();
renderStatus();

// Just updated: offer what changed since the version this device last ran
// (once). A first install has nothing to compare with, and sees no note.
{
  const stored = await OPDB.getMeta('seenVersion', null);
  const seen = stored ?? APP_VERSION;
  if (compareVersions(seen, APP_VERSION) < 0) {
    setTimeout(async () => {
      const news = changesBetween(await loadChanges(), seen, APP_VERSION);
      if (news.length) toast(`Updated to version ${APP_VERSION}`, 10000, { label: "What's new", run: () => showChanges(news) });
    }, 1200);
  }
  if (stored !== APP_VERSION) OPDB.setMeta('seenVersion', APP_VERSION); // first install too, so its next update is noted
}
OPSync.runPicks(); // carry on with episodes asked for before the app was closed
setInterval(renderStatus, 60e3);
