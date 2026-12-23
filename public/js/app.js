/* OfflinePress UI. Storage and sync live in db.js / sync.js (globals OPDB, OPSync). */

const $view = document.getElementById('view');
const $status = document.getElementById('status');
const $syncBtn = document.getElementById('sync-btn');

const AUTO_SYNC_AFTER_MS = 15 * 60e3;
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

const readMins = (a) => Math.max(1, Math.round((a.wordCount || 0) / WORDS_PER_MIN));

function toast(msg, ms = 3000) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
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

async function renderStatus() {
  $status.replaceChildren();
  $status.classList.toggle('offline', !navigator.onLine);
  $syncBtn.classList.toggle('spinning', !!progress);
  if (progress) {
    const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    const label = progress.phase === 'images'
      ? `Saving images ${progress.done}/${progress.total}`
      : `Syncing ${siteName(progress.site)}…`;
    $status.append(label, h('div', { class: 'bar-progress' }, h('i', { style: null })));
    $status.querySelector('i').style.width = (progress.phase === 'images' ? pct : Math.max(5, pct)) + '%';
    return;
  }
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
    const r = await OPSync.run({ onProgress: (p) => { progress = p; renderStatus(); } });
    catalog = await OPDB.getMeta('catalog', catalog);
    if (manual || r.added) toast(r.added ? `${r.added} new article${r.added === 1 ? '' : 's'} saved for offline` : 'Already up to date');
    if (r.errors.length) console.warn('sync errors', r.errors);
  } catch (e) {
    toast('Sync failed: ' + e.message);
  } finally {
    progress = null;
    renderStatus();
    if (route().name !== 'article') render();
  }
}

async function maybeAutoSync() {
  if (!settings.autoSync || !settings.sites.length) return;
  const conn = OPSync.connection();
  if (conn === 'offline' || (settings.wifiOnly && conn === 'cellular')) return;
  const last = await OPDB.getMeta('lastSync', null);
  if (!last || Date.now() - last.at > AUTO_SYNC_AFTER_MS) sync();
}

$syncBtn.addEventListener('click', () => sync({ manual: true }));
window.addEventListener('online', () => { renderStatus(); maybeAutoSync(); });
window.addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderStatus(); maybeAutoSync(); } });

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
  if (r.name === 'article') await renderArticle(r.id);
  else if (r.name === 'sites') await renderSites();
  else await renderHome(lastRoute === 'article');
  lastRoute = r.name;
}
window.addEventListener('hashchange', render);

/* ---------- home: article list ---------- */

const getFilter = () => sessionStorage.getItem('filter') || 'all';

function applyFilter(list, f) {
  if (f === 'unread') return list.filter((a) => !a.read);
  if (f === 'saved') return list.filter((a) => a.starred);
  if (f === 'all') return list;
  return list.filter((a) => a.siteId === f);
}

async function renderHome(restoreScroll) {
  const all = await OPDB.listArticles();
  const filter = getFilter();

  if (!settings.sites.length && !all.length) {
    $view.replaceChildren(h('div', { class: 'empty' },
      h('h2', {}, 'Your newsstand is empty'),
      h('p', {}, 'Pick the sites you want to read. Their articles are saved on this device so you can read them without a connection.'),
      h('a', { class: 'btn', href: '#/sites' }, 'Choose sites')));
    return;
  }

  const unread = all.filter((a) => !a.read).length;
  const sitesWithArticles = [...new Set(all.map((a) => a.siteId))];
  const chip = (id, label, count) => h('button', {
    class: 'chip', type: 'button', 'aria-pressed': String(filter === id),
    onclick: () => { sessionStorage.setItem('filter', id); scrollTo(0, 0); render(); },
  }, label, count != null ? h('small', {}, count) : null);

  const chips = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Filter' },
    chip('all', 'All', all.length),
    chip('unread', 'Unread', unread),
    all.some((a) => a.starred) ? chip('saved', '★ Saved') : null,
    sitesWithArticles.map((id) => chip(id, h('span', { lang: siteLang(id) }, siteShort(id)), all.filter((a) => a.siteId === id && !a.read).length || null)));

  const shown = applyFilter(all, filter);
  const list = h('ul', { class: 'list' });
  let day = null;
  for (const a of shown) {
    const d = dayLabel(a.publishedAt);
    if (d !== day) { day = d; list.append(h('li', { class: 'day' }, d)); }
    list.append(h('li', { class: 'item' + (a.read ? ' read' : '') + (a.image ? '' : ' noimg') },
      h('a', { href: `#/a/${a.id}` },
        h('div', {},
          h('div', { class: 'meta' }, h('b', { lang: siteLang(a.siteId) }, siteShort(a.siteId)), h('span', {}, ago(a.publishedAt)), h('span', {}, `· ${readMins(a)} min`), a.starred ? h('span', {}, '★') : null),
          h('h2', { lang: a.lang }, a.title),
          a.excerpt ? h('p', { lang: a.lang }, a.excerpt) : null),
        a.image ? h('img', { src: a.image, alt: '', loading: 'lazy', decoding: 'async' }) : null)));
  }

  const body = shown.length ? list : h('div', { class: 'empty' },
    h('h2', {}, all.length ? 'Nothing here' : 'No articles yet'),
    h('p', {}, all.length ? 'Try another filter.' : navigator.onLine ? 'Tap sync to download articles from your sites.' : 'Connect to the internet once to download articles.'),
    !all.length && navigator.onLine ? h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, 'Sync now') : null);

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

  const font = (d) => async () => {
    settings = await OPDB.saveSettings({ fontScale: Math.min(1.6, Math.max(0.8, +(settings.fontScale + d).toFixed(2))) });
    applyAppearance();
  };

  const content = h('div', { class: 'content', lang: a.lang || null });
  content.innerHTML = a.content; // sanitised on the server; CSP blocks any script
  const showLead = a.image && !a.content.includes(a.image);

  // Next unread article in the current filter.
  const list = applyFilter(await OPDB.listArticles(), getFilter());
  const next = list.slice(list.findIndex((x) => x.id === id) + 1).find((x) => !x.read);

  $view.replaceChildren(h('article', { class: 'reader' },
    h('div', { class: 'reader-tools' },
      h('a', { class: 'icon-btn', href: '#/', 'aria-label': 'Back to list', title: 'Back' }, svg('M15 5l-7 7 7 7')),
      h('div', { class: 'group' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Smaller text', onclick: font(-0.1) }, 'A−'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Larger text', onclick: font(0.1) }, 'A+'),
        starBtn)),
    h('div', { class: 'kicker', lang: siteLang(a.siteId) }, siteName(a.siteId)),
    h('h1', { lang: a.lang || null }, a.title),
    h('div', { class: 'byline' }, [a.byline, new Date(a.publishedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), `${readMins(a)} min read`].filter(Boolean).join(' · ')),
    showLead ? h('img', { class: 'lead', src: a.image, alt: '' }) : null,
    content,
    h('div', { class: 'reader-foot' },
      h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗'),
      next ? h('a', { class: 'btn', href: `#/a/${next.id}` }, 'Next unread →') : h('a', { class: 'btn secondary', href: '#/' }, 'Back to list'))));
  hideBroken($view);
  scrollTo(0, 0);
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
      const r = await fetch('/api/sites', { cache: 'no-store' });
      if (r.ok) { catalog = (await r.json()).sites; await OPDB.setMeta('catalog', catalog); }
    } catch { /* use cached catalog */ }
  }
  const all = await OPDB.listArticles();
  const localCount = (id) => all.filter((a) => a.siteId === id).length;

  const siteRows = catalog.length ? catalog.map((s) => {
    const checked = settings.sites.includes(s.id);
    const sub = s.lastError ? h('small', { class: 'err' }, 'Server could not fetch this site recently')
      : h('small', {}, `${new URL(s.url).hostname.replace(/^www\./, '')} · ${localCount(s.id)} on this device`);
    return h('label', { class: 'row' },
      h('span', { class: 'label' }, h('span', { lang: s.lang }, s.name), sub),
      h('input', { type: 'checkbox', class: 'switch', checked, onchange: (e) => toggleSite(s.id, e.target.checked) }));
  }) : [h('div', { class: 'row' }, h('span', { class: 'label' }, navigator.onLine ? 'Could not load the site list.' : 'Connect once to load the list of sites.'))];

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
    h('h2', { class: 'section-title' }, 'Sites'),
    h('p', { class: 'hint' }, 'Articles from the sites you turn on are downloaded to this device with their images.'),
    h('div', { class: 'panel' }, siteRows),

    h('h2', { class: 'section-title' }, 'Syncing'),
    h('div', { class: 'panel' },
      toggle('autoSync', 'Sync when the app opens'),
      toggle('wifiOnly', 'Only on Wi-Fi', conn === 'unknown' ? 'This browser can’t tell Wi-Fi from mobile data, so this can’t be enforced here' : `Now: ${conn}`),
      select('keepDays', 'Keep articles for', [[2, '2 days'], [3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']], () => OPSync.prune(settings))),

    h('h2', { class: 'section-title' }, 'Reading'),
    h('div', { class: 'panel' },
      select('theme', 'Theme', [['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], applyAppearance),
      select('fontScale', 'Text size', [[0.9, 'Small'], [1, 'Normal'], [1.15, 'Large'], [1.3, 'Extra large']], applyAppearance)),

    h('h2', { class: 'section-title' }, 'Storage'),
    h('p', { class: 'hint' }, usage),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => sync({ manual: true }) }, 'Sync now'),
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (!confirm('Delete all downloaded articles and images from this device? Your site choices are kept.')) return;
          await OPDB.clearAll();
          if (OPSync.hasCache) await caches.delete(OPSync.IMAGE_CACHE);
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
    registerPeriodicSync();
    clearTimeout(toggleSite.t);
    toggleSite.t = setTimeout(() => sync(), 1200); // debounce while ticking several sites
  } else {
    const n = await OPSync.removeSite(id);
    if (n) toast(`Removed ${n} article${n === 1 ? '' : 's'} from ${siteName(id)}`);
  }
}

/* ---------- service worker & background sync ---------- */

async function registerPeriodicSync() {
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (!reg?.periodicSync) return;
    const { state } = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (state === 'granted') await reg.periodicSync.register('op-sync', { minInterval: 6 * 3600e3 });
  } catch { /* unsupported: syncing on open still works */ }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(() => { if (settings.sites.length) registerPeriodicSync(); });
}

/* ---------- boot ---------- */

applyAppearance();
if (!catalog.length && navigator.onLine) {
  try { const r = await fetch('/api/sites'); if (r.ok) { catalog = (await r.json()).sites; await OPDB.setMeta('catalog', catalog); } } catch {}
}
await render();
renderStatus();
setInterval(renderStatus, 60e3);
maybeAutoSync();
