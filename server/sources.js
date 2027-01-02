/**
 * Sources people add themselves (signed in only). They paste a link: a feed, a
 * website, a YouTube channel or playlist, or a podcast (its feed or its Apple
 * Podcasts page). We find the feed behind it, check that we may read it, and
 * store it as an entry the fetcher runs with the rest.
 *
 * A site that refuses automated readers (HTTP 401/403/429/451, a "checking your
 * browser" page) is refused here too: we never get around that. robots.txt is a
 * request, not a block: the app warns and the person may add the source anyway
 * (ignoreRobots), which the log records.
 * Every try is logged in source_imports, failed ones with the reason.
 */
import { mailRequests } from './notices.js';
import { cleanTopics } from './topics.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Parser from 'rss-parser';
import { config, online, mayGoOnline } from './config.js';
import { db } from './db.js';
import { extract } from './extract-pool.js';
import { fetchOne, loadSites, purgeSite, shortDescription } from './fetcher.js';
import { listVideos, youtubePage } from './youtube.js';
import { askApple, suggestionOf } from './suggest.js';
import { fetchWithTimeout, log } from './util.js';

const MAX_PER_USER = 10; // sources one person can have, of which…
const MAX_KIND = { video: 1, audio: 3 }; // …this many videos (YouTube) and podcasts: they take the most room
const TRIES_PER_HOUR = 20; // links one person can try
const MAX_BYTES = 20 * 1024 * 1024; // a page or feed bigger than this isn't read (long-running podcasts' feeds are big)
const SHOW_EPISODES = 3; // podcasts and channels people add: the server keeps this many

const q = {
  byId: db.prepare('SELECT * FROM custom_sources WHERE id = ?'),
  byFeed: db.prepare('SELECT * FROM custom_sources WHERE feed = ?'),
  all: db.prepare('SELECT * FROM custom_sources'),
  setSite: db.prepare('UPDATE custom_sources SET site = ? WHERE id = ?'),
  makeShared: db.prepare('UPDATE custom_sources SET shared = 1, site = ? WHERE id = ?'),
  addShared: db.prepare('INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, ?, 1)'),
  // A default from sources.json: new, or its entry updated (its place in the list kept).
  putDefault: db.prepare(`INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT (id) DO UPDATE SET feed = excluded.feed, site = excluded.site, shared = 1`),
  defaults: db.prepare('SELECT site FROM custom_sources WHERE shared = 1 ORDER BY created_at'),
  unlinkAll: db.prepare('DELETE FROM user_sources WHERE source_id = ?'),
  addMove: db.prepare('INSERT OR REPLACE INTO source_moves (old_id, new_id, at) VALUES (?, ?, ?)'),
  moves: db.prepare('SELECT old_id, new_id FROM source_moves'),
  add: db.prepare('INSERT INTO custom_sources (id, feed, site, created_at) VALUES (?, ?, ?, ?)'),
  link: db.prepare('INSERT OR IGNORE INTO user_sources (user_id, source_id, added_at) VALUES (?, ?, ?)'),
  unlink: db.prepare('DELETE FROM user_sources WHERE user_id = ? AND source_id = ?'),
  users: db.prepare('SELECT count(*) n FROM user_sources WHERE source_id = ?'),
  drop: db.prepare('DELETE FROM custom_sources WHERE id = ?'),
  mine: db.prepare('SELECT source_id FROM user_sources WHERE user_id = ?'),
  count: db.prepare('SELECT count(*) n FROM user_sources WHERE user_id = ?'),
  sitesOf: db.prepare('SELECT c.id, c.site FROM user_sources u JOIN custom_sources c ON c.id = u.source_id WHERE u.user_id = ?'),
  tries: db.prepare('SELECT count(*) n FROM source_imports WHERE user_id = ? AND at > ?'),
  log: db.prepare('INSERT INTO source_imports (at, user_id, input, source_id, error, detail) VALUES (?, ?, ?, ?, ?, ?)'),
  // Links waiting for the admin (source_requests).
  request: db.prepare('SELECT * FROM source_requests WHERE id = ?'),
  pendingFor: db.prepare("SELECT * FROM source_requests WHERE user_id = ? AND input = ? AND status = 'pending'"),
  addRequest: db.prepare('INSERT INTO source_requests (id, user_id, input, error, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  pendingCount: db.prepare("SELECT count(*) n FROM source_requests WHERE user_id = ? AND status = 'pending'"),
  resolve: db.prepare('UPDATE source_requests SET status = ?, source_id = ?, note = ?, resolved_at = ? WHERE id = ?'),
  // Theirs: waiting, and what became of the others in the last 30 days.
  dismiss: db.prepare("UPDATE source_requests SET status = 'dismissed' WHERE id = ?"),
  requestsOf: db.prepare(`SELECT id, input, status, source_id, note, created_at, resolved_at FROM source_requests
    WHERE user_id = ? AND (status = 'pending' OR (status IN ('added', 'declined') AND resolved_at > ?)) ORDER BY created_at DESC`),
  requests: db.prepare(`SELECT r.*, (SELECT count(*) FROM user_sources u WHERE u.user_id = r.user_id) AS has
    FROM source_requests r WHERE (?1 = 'all' OR r.status = 'pending') ORDER BY r.status <> 'pending', coalesce(r.resolved_at, r.created_at) DESC LIMIT 200`),
  // Failed tries that didn't become requests (blocks, robots.txt, limits…), newest first.
  failures: db.prepare(`SELECT i.at, i.user_id, i.input, i.error, i.detail FROM source_imports i
    WHERE i.error IS NOT NULL AND i.error NOT IN ('wait', 'off') AND i.at > ?
      AND NOT EXISTS (SELECT 1 FROM source_requests r WHERE r.user_id = i.user_id AND r.input = i.input)
    ORDER BY i.at DESC LIMIT 100`),
  triesOf: db.prepare('SELECT at, input, source_id, error, detail FROM source_imports WHERE user_id = ? ORDER BY at DESC LIMIT 20'),
};

/**
 * What the server couldn't do by itself but a person may find a way to
 * (another link to the feed, the podcast's own RSS): those become requests for
 * the admin. A block too: never got around, but the admin may get the publisher's
 * permission or another feed, and the person hears when it's there. Not robots.txt (they
 * may add it anyway), private addresses, nor typos.
 */
const REQUESTABLE = new Set(['nofeed', 'notfound', 'unreachable', 'empty', 'unreadable', 'spotify', 'blocked', 'failed']);

/** The ids of the sources this person added. */
export const mySourceIds = (userId) => new Set(userId ? q.mine.all(userId).map((r) => r.source_id) : []);

/** Why adding failed, as the app shows it (code), and what happened (detail, for the log). */
class ImportError extends Error {
  constructor(code, detail) { super(detail || code); this.code = code; }
}

const parser = new Parser({ timeout: config.requestTimeoutMs });

/** GET a page or feed: {res, text}. Refusals and network trouble become ImportErrors. */
async function get(url, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5') {
  let res;
  try {
    res = await fetchWithTimeout(url, { headers: { accept } });
  } catch (e) {
    const code = e.code === 'PRIVATE_ADDRESS' || e.cause?.code === 'PRIVATE_ADDRESS' ? 'private' : 'unreachable';
    throw new ImportError(code, `${url}: ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`);
  }
  if ([401, 403, 429, 451].includes(res.status) || res.headers.get('cf-mitigated')) {
    res.body?.cancel().catch(() => {});
    throw new ImportError('blocked', `${url}: HTTP ${res.status}${res.headers.get('cf-mitigated') ? ' (Cloudflare challenge)' : ''}`);
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const c of res.body || []) {
      size += c.length;
      if (size > MAX_BYTES) throw new ImportError('unreachable', `${url}: over ${MAX_BYTES} bytes`); // leaving the loop ends the download
      chunks.push(c);
    }
  } catch (e) { // it stopped in the middle, or took too long
    throw e instanceof ImportError ? e : new ImportError('unreachable', `${url}: ${e.message}`);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (/<title>\s*(Just a moment|Attention Required|Access denied)/i.test(text.slice(0, 5000))) {
    throw new ImportError('blocked', `${url}: a "checking your browser" page`);
  }
  return { res, text };
}

const looksLikeFeed = (text) => /^\uFEFF?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*|<\?[\s\S]*?\?>\s*)*<(rss|feed|rdf:RDF)\b/i.test(text);

/** The feed at url, parsed, or null when there's no feed there. */
async function tryFeed(url) {
  let got;
  try { got = await get(url, 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5'); } catch (e) {
    if (e.code === 'unreachable') return null; // just not here
    throw e;
  }
  if (!got.res.ok || !looksLikeFeed(got.text)) return null;
  try {
    const feed = await parser.parseString(got.text);
    return { url: got.res.url || url, feed };
  } catch { return null; }
}

/* ---------- robots.txt ---------- */

const robotsCache = new Map(); // origin -> rules, for one import

/** The Allow/Disallow rules robots.txt gives us (our group if it names us, else *). */
async function robotsRules(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  let rules = [];
  try {
    const { res, text } = await get(`${origin}/robots.txt`, 'text/plain');
    if (res.ok) {
      const groups = [];
      let cur = null, inRules = false;
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1].toLowerCase(), val = m[2].trim();
        if (key === 'user-agent') {
          if (!cur || inRules) { cur = { agents: [], rules: [] }; groups.push(cur); inRules = false; }
          cur.agents.push(val.toLowerCase());
        } else if (cur) {
          inRules = true; // any other line (Crawl-delay too) ends the group's User-agent list
          if (val && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val });
        }
      }
      const ours = groups.filter((g) => g.agents.includes('offlinepress'));
      rules = (ours.length ? ours : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
    }
  } catch (e) {
    if (e.code === 'blocked') rules = 'blocked'; // refusing robots.txt itself: a block
  }
  robotsCache.set(origin, rules);
  setTimeout(() => robotsCache.delete(origin), 86400e3).unref(); // read again after a day
  return rules;
}

const importing = new AsyncLocalStorage(); // {ignoreRobots}: for one import, the person chose to add it anyway

/** May we read this address? The longest matching rule decides; Allow wins a tie. */
export async function robotsAllow(url) {
  const u = new URL(url), path = u.pathname + u.search;
  const rules = await robotsRules(u.origin);
  if (rules === 'blocked') throw new ImportError('blocked', `${u.origin}/robots.txt: refused`);
  if (importing.getStore()?.ignoreRobots) return true;
  let best = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

/* ---------- finding the feed ---------- */

const YT_FEED = 'https://www.youtube.com/feeds/videos.xml';

/** A YouTube link's feed: channel or playlist. */
async function youtubeFeed(u) {
  const list = u.searchParams.get('list');
  if (list && /^[\w-]{10,64}$/.test(list)) return `${YT_FEED}?playlist_id=${list}`;
  if (u.pathname === '/feeds/videos.xml') {
    const ch = u.searchParams.get('channel_id'), pl = u.searchParams.get('playlist_id');
    if (ch && /^UC[\w-]{22}$/.test(ch)) return `${YT_FEED}?channel_id=${ch}`;
    if (pl && /^[\w-]{10,64}$/.test(pl)) return `${YT_FEED}?playlist_id=${pl}`;
  }
  const ch = /^\/channel\/(UC[\w-]{22})/.exec(u.pathname)?.[1];
  if (ch) return `${YT_FEED}?channel_id=${ch}`;
  if (u.hostname === 'youtu.be' || u.pathname === '/watch' || u.pathname.startsWith('/shorts/')) {
    throw new ImportError('ytvideo', `${u}: one video`);
  }
  const named = /^\/(@[^/]+|c\/[^/]+|user\/[^/]+)/.exec(u.pathname)?.[1];
  if (!named) throw new ImportError('nofeed', `${u}: not a channel or playlist`);
  const { text } = await get(`https://www.youtube.com/${named}`);
  const id = /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(text)?.[1]
    || /"externalId":"(UC[\w-]{22})"/.exec(text)?.[1]
    || /feeds\/videos\.xml\?channel_id=(UC[\w-]{22})/.exec(text)?.[1]
    || /"channelId":"(UC[\w-]{22})"/.exec(text)?.[1];
  if (!id) throw new ImportError('nofeed', `${u}: no channel id on the page`);
  return `${YT_FEED}?channel_id=${id}`;
}

/** An Apple Podcasts page's feed, from Apple's lookup service. */
async function appleFeed(u) {
  const id = /\/id(\d+)/.exec(u.pathname)?.[1];
  if (!id) throw new ImportError('nofeed', `${u}: no podcast id`);
  const { text } = await get(`https://itunes.apple.com/lookup?id=${id}&entity=podcast`, 'application/json');
  let feed = null;
  try { feed = JSON.parse(text).results?.find((r) => r.feedUrl)?.feedUrl; } catch { /* not JSON */ }
  if (!feed) throw new ImportError('nofeed', `${u}: Apple lists no feed`);
  return feed;
}

/** The feeds a page names in <link rel="alternate">, RSS or Atom. */
function alternates(html, base) {
  const out = [];
  for (const tag of html.slice(0, 300000).match(/<link\b[^>]*>/gi) || []) {
    const attr = (n) => new RegExp(`\\b${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(2).find((v) => v != null);
    if (!/\balternate\b/i.test(attr('rel') || '') || !/(rss|atom)\+xml/i.test(attr('type') || '')) continue;
    const href = attr('href');
    if (!href || /comments/i.test(href)) continue;
    try { out.push(new URL(href.replace(/&amp;/g, '&'), base).href); } catch { /* bad link */ }
  }
  return [...new Set(out)];
}

const COMMON = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/rss', '/feeds/posts/default'];

/** A channel or playlist as yt-dlp lists it, shaped like its feed (no dates), or null. */
async function listedFeed(url) {
  let listing = null;
  try { listing = await listVideos(url, 15); } catch { return null; }
  if (!listing?.entries.length) return null;
  return { url, feed: {
    title: (listing.title || '').replace(/ - (Videos|Βίντεο)$/, ''), description: shortDescription(listing.description), link: youtubePage(url),
    items: listing.entries.map((e) => ({ title: e.title, link: `https://www.youtube.com/watch?v=${e.id}` })),
  } };
}

/** The feed behind what someone pasted: {url, feed, kind: 'youtube'|'feed'}. */
async function findFeed(u) {
  const host = u.hostname.replace(/^(www|m)\./, '');
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
    const url = await youtubeFeed(u);
    // YouTube's feeds often fail for a while (503, 404): its list from yt-dlp will do.
    const f = await tryFeed(url) || await listedFeed(url);
    if (!f) throw new ImportError('nofeed', `${url}: YouTube gave no feed, and yt-dlp listed no videos`);
    return { ...f, kind: 'youtube' };
  }
  if (host === 'open.spotify.com' || host === 'spotify.com') throw new ImportError('spotify', `${u}: Spotify has no feeds`);
  if (host === 'podcasts.apple.com' || host === 'itunes.apple.com') {
    const url = await appleFeed(u);
    const f = await tryFeed(url);
    if (!f) throw new ImportError('nofeed', `${url}: the podcast's feed didn't open`);
    return { ...f, kind: 'feed' };
  }

  // The page itself: a feed, or one it names. A page that doesn't open (blocked, missing,
  // down) isn't the end: its site's feed may be open, so the usual places are tried anyway.
  let page = u.href, why = null;
  try {
    const { res, text } = await get(u.href);
    page = res.url || u.href;
    if (!res.ok) why = new ImportError(res.status === 404 || res.status === 410 ? 'notfound' : 'unreachable', `${u}: HTTP ${res.status}`);
    else {
      if (looksLikeFeed(text)) {
        try { return { url: page, feed: await parser.parseString(text), kind: 'feed' }; } catch (e) {
          throw new ImportError('nofeed', `${page}: a feed that doesn't read: ${e.message}`);
        }
      }
      for (const url of alternates(text, page).slice(0, 3)) {
        const f = await tryFeed(url);
        if (f) return { ...f, kind: 'feed' };
      }
    }
  } catch (e) {
    if (!(e instanceof ImportError) || !['blocked', 'unreachable'].includes(e.code)) throw e;
    why = e;
  }
  // The usual places, one after another (gently), on the page's path and on its site.
  const p = new URL(page), tries = [];
  // Blocked without "www.", the same site's www. address may be open (and the other way round).
  const origins = [p.origin];
  if (why) origins.push(`${p.protocol}//${p.hostname.startsWith('www.') ? p.hostname.slice(4) : 'www.' + p.hostname}`);
  if (p.pathname !== '/') tries.push(p.origin + p.pathname.replace(/\/+$/, '') + '/feed');
  for (const o of origins) for (const c of COMMON) tries.push(o + c);
  for (const url of [...new Set(tries)]) {
    let f = null;
    try { f = await tryFeed(url); } catch (e) {
      if (e.code !== 'blocked') throw e; // a blocked place: try the next one
    }
    if (f) return { ...f, kind: 'feed' };
  }
  if (why) { why.message += `; no open feed at ${COMMON.join(', ')} (with and without www.) either`; throw why; }
  throw new ImportError('nofeed', `${page}: no feed on the page or at ${COMMON.join(', ')}`);
}

/* ---------- making the source ---------- */

const isAudio = (it) => /^audio\//i.test(it.enclosure?.type || '') || /\.(mp3|m4a|aac|ogg|opus)(\?|$)/i.test(it.enclosure?.url || '');
const clean = (s, max) => {
  const t = String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
};
const langOf = (feed) => {
  const l = String(feed.language || '').toLowerCase().slice(0, 2);
  if (/^[a-z]{2}$/.test(l)) return l;
  const sample = feed.items.slice(0, 10).map((it) => it.title || '').join(' ');
  return /[\u0370-\u03ff]/.test(sample) ? 'el' : 'en';
};

/**
 * Can we read its articles? Two tries from the newest items; one readable is enough.
 * Article pages that block us, behind an open feed: 'blocked', limited access (the
 * feed's titles, pictures and teasers only; the pages are never asked for again).
 */
async function checkReadable(feed) {
  let blocked = 0;
  let why = 'no items with links';
  for (const it of feed.items.filter((i) => i.link).slice(0, 2)) {
    if (!(await robotsAllow(it.link))) throw new ImportError('robots', `${it.link}: robots.txt disallows the articles`);
    try {
      const { res, text } = await get(it.link);
      if (!res.ok) { why = `${it.link}: HTTP ${res.status}`; continue; }
      const art = await extract(text, res.url || it.link, { title: it.title, creator: it.creator, contentSnippet: it.contentSnippet }, {});
      if (art) return;
      why = `${it.link}: no readable article (or under 60 words)`;
    } catch (e) {
      if (e.code === 'blocked') { blocked++; why = e.message; continue; }
      if (e.code === 'robots' || e.code === 'private') throw e;
      why = e.message;
    }
  }
  if (blocked) return 'blocked';
  throw new ImportError('unreadable', why);
}

/** Make the source entry for a found feed, or say why it can't be one. */
async function makeSite({ url, feed, kind }) {
  if (!feed.items?.length) throw new ImportError('empty', `${url}: the feed has no items`);
  // YouTube's robots.txt asks readers to stay off its channel feeds; the app reads them
  // anyway, as it does for the default channels (the owner's call).
  if (kind !== 'youtube' && !(await robotsAllow(url))) throw new ImportError('robots', `${url}: robots.txt disallows the feed`);
  const home = (() => { try { const l = new URL(feed.link || url); return /^https?:$/.test(l.protocol) ? l.href : new URL(url).origin; } catch { return new URL(url).origin; } })();
  const base = {
    name: clean(feed.title, 80) || new URL(home).hostname.replace(/^www\./, ''),
    description: clean(feed.description || feed.itunes?.summary, 160) || null,
    url: home, feed: url, lang: langOf(feed),
  };
  if (kind === 'youtube') {
    // The feed has no description: the playlist's or channel's own, from yt-dlp (if it answers).
    let about = null;
    try { about = (await listVideos(url, 1))?.description; } catch { /* the first fetch tries again */ }
    return { ...base, description: base.description || shortDescription(about), url: youtubePage(url) || base.url,
      type: 'youtube', media: 'video', maxItems: SHOW_EPISODES };
  }
  const audio = feed.items.slice(0, 10).filter(isAudio).length;
  if (audio && audio >= Math.min(10, feed.items.length) / 2) return { ...base, type: 'podcast', maxItems: SHOW_EPISODES };
  const limited = await checkReadable(feed);
  return limited ? { ...base, limited } : base;
}

/* ---------- a picture for its icon ---------- */

const ICONS = 4; // at most this many to choose from
const ICON_MIN = 64; // smaller ones would be a blur

/** A picture as a PNG for the admin to look at, or null: not one, too small, or refused. */
async function iconPicture(url, squareOnly) {
  try {
    if (!/^https?:$/.test(new URL(url).protocol)) return null;
    const res = await fetchWithTimeout(url, { headers: { accept: 'image/*' } });
    if (!res.ok) { res.body?.cancel().catch(() => {}); return null; }
    const chunks = [];
    let size = 0;
    for await (const c of res.body || []) {
      if ((size += c.length) > 8 * 1024 * 1024) { res.body.cancel().catch(() => {}); return null; }
      chunks.push(c);
    }
    const buf = Buffer.concat(chunks), { default: sharp } = await import('sharp');
    const m = await sharp(buf, { limitInputPixels: 6000 * 6000 }).metadata();
    if (!['png', 'jpeg', 'webp', 'gif', 'svg'].includes(m.format)) return null;
    if (m.format !== 'svg' && Math.min(m.width, m.height) < ICON_MIN) return null;
    if (squareOnly && Math.abs(m.width / m.height - 1) > 0.25) return null;
    const png = await sharp(buf, { limitInputPixels: 6000 * 6000, ...(m.format === 'svg' ? { density: 300 } : {}) })
      .rotate().resize(384, 384, { fit: 'inside' }).png().toBuffer();
    return png.toString('base64');
  } catch { return null; }
}

/** The icons a page names, the biggest first (Apple's touch icon counts as 180). */
function pageIcons(html, base) {
  const out = [];
  for (const tag of html.slice(0, 300000).match(/<link\b[^>]*>/gi) || []) {
    const attr = (n) => new RegExp(`\\b${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(2).find((v) => v != null) || '';
    const touch = /apple-touch-icon/i.test(attr('rel'));
    if (!touch && !/(^|\s)icon(\s|$)/i.test(attr('rel'))) continue;
    const size = Number(/(\d+)x\d+/i.exec(attr('sizes'))?.[1]) || (/svg/i.test(attr('type') + attr('href')) ? 170 : touch ? 180 : ICON_MIN); // no size given: seen once it's here
    try { out.push({ size, url: new URL(attr('href').replace(/&amp;/g, '&'), base).href }); } catch { /* bad link */ }
  }
  return out.filter((i) => i.size >= ICON_MIN).sort((a, b) => b.size - a.size).map((i) => i.url);
}

/**
 * POST /api/admin/icon {url} or {source}: pictures the publisher uses for it, for the admin
 * to pick one as its icon: a show's cover or a channel's picture first; for a site, its own
 * icon. {images: [PNG in base64]}. Nothing is kept.
 */
export function findIcons(body) {
  return online.run(true, () => importing.run({}, async () => {
    try {
      if (!mayGoOnline()) return [400, { error: 'off' }];
      const known = body?.source && loadSites().find((s) => s.id === body.source);
      const u = known ? toUrl(known.feed) : toUrl(body?.url);
      if (!u) return [400, { error: 'url' }];
      robotsCache.clear();
      let found = null;
      try { found = await (known ? tryFeed(known.feed) : findFeed(u)); } catch (e) { if (!(e instanceof ImportError)) throw e; }
      const feed = found?.feed, video = known ? known.type === 'youtube' : found?.kind === 'youtube';
      const cover = [feed?.itunes?.image, feed?.image?.url].filter((x) => typeof x === 'string');
      const home = (video && youtubePage(known?.feed || found.url)) || known?.url || feed?.link || u.origin;
      const site = [];
      let shut = null;
      try {
        const { res, text } = await get(home);
        const base = res.url || home;
        if (video) {
          const og = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i.exec(text)?.[1];
          if (og) site.push(og.replace(/&amp;/g, '&'));
        } else site.push(...pageIcons(text, base), new URL('/apple-touch-icon.png', base).href);
      } catch (e) { if (!(e instanceof ImportError)) throw e; shut = e; } // the page is closed to us: the feed's picture, if any
      const show = known ? known.type === 'podcast' : feed?.items?.slice(0, 10).some(isAudio);
      const images = [];
      for (const url of new Set(show ? [...cover, ...site] : [...site, ...cover])) {
        const png = await iconPicture(url, video);
        if (png && !images.includes(png)) images.push(png);
        if (images.length >= ICONS) break;
      }
      if (images.length) return [200, { images }];
      log(`sources: no icon for ${JSON.stringify(body?.source || body?.url)}: ${shut?.message || `none of use at ${home}`}`);
      return [404, { error: shut?.code === 'blocked' ? 'blocked' : 'noicon' }];
    } catch (e) {
      log(`sources: no icon for ${JSON.stringify(body?.source || body?.url)}: ${e.message}`);
      return [500, { error: 'failed' }];
    }
  }));
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
/** One feed however it's written: http or https, with or without www and a last slash. */
const feedKey = (url) => { try { const x = new URL(url); return hostOf(url) + x.pathname.replace(/\/+$/, '') + x.search; } catch { return url; } };
const sameFeed = (a, b) => feedKey(a) === feedKey(b);

/** Someone's pasted text as a web address, or null. */
function toUrl(input) {
  let s = String(input || '').trim();
  if (!s || s.length > 2000 || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u : null;
  } catch { return null; }
}

/**
 * POST /api/sources {url}: add a source for this person. [status, body]:
 * {source: id, name, existing?} or {error, detail?}. A feed a default already
 * has gives that source (builtin: true): the app simply turns it on.
 */
export function addSource(userId, body) {
  return online.run(true, () => add(userId, body)); // on staging, this may go online
}

/** 'news', 'video' or 'audio': what a source takes room for. */
const kindOf = (site) => site.type === 'podcast' || (site.type === 'youtube' && site.media === 'audio') ? 'audio'
  : site.type === 'youtube' ? 'video' : 'news';

/** Has this person room for one more of this kind? Else the error to give. */
function roomFor(userId, site) {
  const kind = kindOf(site), max = MAX_KIND[kind];
  if (!max) return null;
  const have = q.sitesOf.all(userId).filter((r) => kindOf(JSON.parse(r.site)) === kind).length;
  return have >= max ? new ImportError(`limit-${kind}`, `already ${have} ${kind} sources (at most ${max})`) : null;
}

/**
 * `request`: the admin adding a link for a request (the person's, or the feed
 * they found): no try limit, and the request's own place under the limit.
 */
function add(userId, body, request = null, asDefault = false, byAdmin = asDefault) {
  return importing.run({ ignoreRobots: body?.ignoreRobots === true }, () => adding(userId, body, request, asDefault, byAdmin));
}

/**
 * The admin adds a default source: found and checked as one people add, but offered
 * to everyone, in nobody's own list; no limits, and nothing waits for a request.
 */
export function addDefault(userId, body) {
  return online.run(true, () => add(userId, body, null, true));
}

/** The admin adds one just for themselves: as anybody's own, but nothing waits for a request when it fails. */
export function addForAdmin(userId, body) {
  return online.run(true, () => add(userId, body, null, false, true));
}

// A default keeps as many episodes as EPISODES_PER_SHOW (people's own: SHOW_EPISODES).
const asDefaultSite = (site) => { const { maxItems, ...rest } = site; return rest; };

async function adding(userId, body, request, asDefault, byAdmin) {
  const input = String(body?.url || '').slice(0, 2000);
  const done = (source, error, detail) => {
    q.log.run(Date.now(), userId, input, source, error,
      (request ? `request ${request.id}: ` : '') + (detail ? String(detail).slice(0, 1000) : '') || null);
    // Added now, by trying again: the request for it waits no longer.
    const had = source && !request && q.pendingFor.get(userId, input);
    if (had) { q.resolve.run('added', source, null, Date.now(), had.id); log(`sources: request ${had.id} added as ${source} (tried again)`); }
  };
  if (!request && !byAdmin && q.tries.get(userId, Date.now() - 3600e3).n >= TRIES_PER_HOUR) return [429, { error: 'wait' }];
  const u = toUrl(input);
  if (!u) { done(null, 'url'); return [400, { error: 'url' }]; }
  // Waiting requests count: each may become a source.
  if (!asDefault && q.count.get(userId).n + q.pendingCount.get(userId).n - (request || q.pendingFor.get(userId, input) ? 1 : 0) >= MAX_PER_USER) {
    done(null, 'limit'); return [400, { error: 'limit', max: MAX_PER_USER }];
  }
  robotsCache.clear();
  const note = importing.getStore()?.ignoreRobots ? ' (robots.txt ignored)' : '';
  try {
    if (!mayGoOnline()) throw new ImportError('off', 'NO_EXTERNAL: this server reads nothing from outside');
    const found = await findFeed(u);
    const builtin = loadSites().filter((s) => !s.custom).find((s) => sameFeed(s.feed, found.url) || sameFeed(s.feed, u.href)
      // A site's home page, for a news site we already offer: that one.
      || (!s.type && found.kind === 'feed' && /^\/?$/.test(u.pathname) && hostOf(s.url) === hostOf(u.href)));
    if (builtin) { done(builtin.id, null, 'already offered'); return [200, { source: builtin.id, name: builtin.name, builtin: true }]; }
    const known = q.byFeed.get(found.url) || q.all.all().find((r) => sameFeed(r.feed, found.url));
    if (known && asDefault) {
      // One people added: it becomes the default.
      const site = JSON.parse(known.site);
      if (known.shared) { done(known.id, null, 'already a default'); return [200, { source: known.id, name: site.name, builtin: true }]; }
      makeDefault(known.id);
      done(known.id, null, 'added by someone before: made a default');
      return [200, { source: known.id, name: site.name, madeDefault: true }];
    }
    if (known) {
      const site = JSON.parse(known.site);
      if (!mySourceIds(userId).has(known.id)) { const full = roomFor(userId, site); if (full) throw full; }
      q.link.run(userId, known.id, Date.now());
      done(known.id, null, 'added by someone before');
      return [200, { source: known.id, name: site.name, ...(site.limited ? { limited: true } : {}) }];
    }
    let site = { id: 'c' + crypto.randomBytes(4).toString('hex'), ...(await makeSite(found)) };
    if (asDefault) site = asDefaultSite(site);
    else { const full = roomFor(userId, site); if (full) throw full; }
    db.exec('BEGIN');
    try {
      if (asDefault) q.addShared.run(site.id, site.feed, JSON.stringify(site), Date.now());
      else { q.add.run(site.id, site.feed, JSON.stringify(site), Date.now()); q.link.run(userId, site.id, Date.now()); }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const lim = site.limited ? ' (limited access: the articles block us)' : '';
    const as = asDefault ? ' as a default' : '';
    done(site.id, null, `${site.type || 'news'}: ${site.feed}${note}${lim}${as}`);
    log(`sources: added ${site.id} (${site.type || 'news'}) ${site.feed}${note}${lim}${as}`);
    // Its first articles, now; removed meanwhile, what that fetch brought goes too.
    const first = fetchOne(site).catch((e) => log(`sources: first fetch of ${site.id} failed: ${e.message}`))
      .finally(() => { fetching.delete(site.id); if (!q.byId.get(site.id)) purge(site); });
    fetching.set(site.id, first);
    return [200, { source: site.id, name: site.name, ...(site.limited ? { limited: true } : {}) }];
  } catch (e) {
    const code = e instanceof ImportError ? e.code : 'failed';
    done(null, code, e.message);
    log(`sources: could not add ${JSON.stringify(input)}: ${code}: ${e.message}`);
    const out = { error: code, ...(code.startsWith('limit-') ? { max: MAX_KIND[code.slice(6)] } : {}) };
    // The admin may find a way: it waits for them (once per link and person).
    if (!request && !byAdmin && REQUESTABLE.has(code)) {
      const had = q.pendingFor.get(userId, input);
      out.request = had?.id || 'r' + crypto.randomBytes(6).toString('hex');
      if (!had) {
        q.addRequest.run(out.request, userId, input, code, String(e.message).slice(0, 1000), Date.now());
        log(`sources: request ${out.request} waits for the admin`);
        askApple(out.request, input); // a suggestion for them, meanwhile
        mailRequests();
      }
    }
    return [code === 'failed' ? 500 : 400, out];
  }
}

/**
 * The admin makes a source people added a default: offered to everyone, under the
 * same id (phones keep what they have), and no longer in anyone's own list (so it
 * no longer counts towards their limit).
 */
export function makeDefault(id) {
  const row = q.byId.get(id);
  if (!row) return [404, { error: 'notfound' }];
  if (row.shared) return [409, { error: 'already' }];
  const people = q.users.get(id).n;
  db.exec('BEGIN');
  try { q.makeShared.run(JSON.stringify(asDefaultSite(JSON.parse(row.site))), id); q.unlinkAll.run(id); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  const name = JSON.parse(row.site).name;
  log(`sources: ${id} (${name}) made a default; out of ${people} people's own lists`);
  return [200, { ok: true, name }];
}

/** What a source is about, as the admin chose. */
export function setTopics(id, topics) {
  const row = q.byId.get(id);
  if (!row) return;
  const { topics: was, ...site } = JSON.parse(row.site), now = cleanTopics(topics);
  q.setSite.run(JSON.stringify({ ...site, ...(now.length ? { topics: now } : {}) }), id);
}

/** The admin's {name, short, description, topics} for a source; an empty short or description goes. */
export function editSource(id, body) {
  const row = q.byId.get(id);
  if (!row) return [404, { error: 'notfound' }];
  const name = clean(body?.name, 80), short = clean(body?.short, 24), description = clean(body?.description, 160);
  if (!name) return [400, { error: 'name' }];
  const { short: a, description: b, ...site } = JSON.parse(row.site);
  q.setSite.run(JSON.stringify({ ...site, name, ...(short ? { short } : {}), ...(description ? { description } : {}) }), id);
  if (Array.isArray(body.topics)) setTopics(id, body.topics);
  log(`sources: ${id} edited by the admin`);
  return [200, { ok: true }];
}

/**
 * The default sources come from outside the code: a private file, sources.json in
 * the data folder (a list of entries, see README), read into the database at start
 * and then renamed, so it's read once. An entry whose id is there already updates it.
 * Ids stay as written: phones' choices, share links, articles and stats go by them.
 * One people added with the same feed is folded into it (its data deleted; phones
 * switch over by the moves api/sites lists).
 */
export function importDefaults() {
  const file = path.join(config.dataDir, 'sources.json');
  if (fs.existsSync(file)) {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) throw new Error('sources.json: not a list');
    const ids = new Set();
    for (const s of list) {
      if (!/^[\w-]+$/.test(s?.id || '') || !s.name || !s.feed || !s.url) throw new Error(`sources.json: id, name, url and feed needed: ${JSON.stringify(s).slice(0, 100)}`);
      if (ids.has(s.id)) throw new Error(`sources.json: ${s.id} is there twice`);
      ids.add(s.id);
    }
    const folded = [], now = Date.now();
    db.exec('BEGIN');
    try {
      list.forEach((s, i) => {
        for (const row of q.all.all()) {
          if (row.id === s.id || !sameFeed(row.feed, s.feed)) continue;
          if (row.shared) throw new Error(`sources.json: ${s.id} has the feed of the default ${row.id}`);
          q.addMove.run(row.id, s.id, now); q.unlinkAll.run(row.id); q.drop.run(row.id);
          folded.push(JSON.parse(row.site));
        }
        q.putDefault.run(s.id, s.feed, JSON.stringify(s), now + i); // in the file's order
        q.unlinkAll.run(s.id);
      });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    fs.renameSync(file, `${file}.imported`);
    log(`sources: ${list.length} defaults read from sources.json${folded.length ? `, ${folded.length} people had added folded into them` : ''}`);
    folded.forEach(purge);
  }
  // Without its sources the server would delete every article as a dropped site's, and
  // phones would turn their sources off: better not to start.
  if (!q.all.all().length && db.prepare('SELECT 1 FROM articles LIMIT 1').get()) {
    throw new Error(`there are articles but no sources: put the list in ${file} (see README, "Adding a site")`);
  }
}

/** The defaults, as sources.json has them (for the command line). */
export const listDefaults = () => q.defaults.all().map((r) => JSON.parse(r.site));

/** A default no longer offered: it goes, with everything kept for it. */
export function removeDefault(id) {
  const row = q.byId.get(id);
  if (!row?.shared) return [404, { error: 'notfound' }];
  q.drop.run(id);
  log(`sources: default ${id} removed`);
  purge(JSON.parse(row.site));
  return [200, { ok: true }];
}

/** Sources that became another (old id -> new), for phones to switch their choice. */
export const sourceMoves = () => Object.fromEntries(q.moves.all().map((r) => [r.old_id, r.new_id]));

/** How many sources a person may have (waiting requests count), for the app. */
export const SOURCE_MAX = MAX_PER_USER;

/** The person's requests: waiting, and those answered in the last 30 days (for the app). */
export function requestsOf(userId) {
  const names = new Map(loadSites().map((s) => [s.id, s.name]));
  return q.requestsOf.all(userId, Date.now() - 30 * 86400e3).map((r) => (r.source_id ? { ...r, name: names.get(r.source_id) } : r));
}

/** DELETE /api/sources/requests/<id>: the person no longer wants it, or has seen that it was declined. */
export function cancelRequest(userId, id) {
  const r = q.request.get(id);
  if (!r || r.user_id !== userId) return [404, { error: 'notfound' }];
  if (r.status === 'pending') q.resolve.run('cancelled', null, null, Date.now(), id);
  else if (r.status === 'declined') q.dismiss.run(id); // out of their list; the admin keeps the answer
  return [200, { ok: true }];
}

/** GET /api/admin/requests[?all]: waiting first, then answered; with the person's last tries. */
export function listRequests(all) {
  return q.requests.all(all ? 'all' : 'pending').map((r) => (r.status !== 'pending' ? r
    : { ...r, tries: q.triesOf.all(r.user_id), suggestion: suggestionFor(r.id) }));
}

/** A request's suggested feed; `have`: the default source that has it already. */
function suggestionFor(id) {
  const s = suggestionOf(id), have = haveFeed(s?.feed);
  return have ? { ...s, have } : s;
}
/** The default source with this feed, or null. */
export const haveFeed = (feed) => (feed && loadSites().find((x) => !x.custom && sameFeed(x.feed, feed))?.id) || null;

/** GET /api/admin/requests: also the failed tries of the last 30 days that aren't requests. */
export const listFailures = () => q.failures.all(Date.now() - 30 * 86400e3);

/**
 * The admin answers a request. {action: 'add', url}: add that link (the one
 * pasted, or the feed they found) for the person, as if they had pasted it:
 * the same checks, robots.txt (unless ignoreRobots) and blocks included; with
 * everyone: true it becomes a default, not just theirs. {action: 'add', source}: a default
 * that's here already, whatever link it came from. {action: 'decline'}. `note`, with
 * any of them: a message the person sees.
 */
export async function answerRequest(id, body) {
  const r = q.request.get(id);
  if (!r) return [404, { error: 'notfound' }];
  if (r.status !== 'pending') return [409, { error: 'answered', status: r.status }];
  const note = String(body?.note || '').trim().slice(0, 500) || null; // a message to them
  if (body?.action === 'decline') {
    q.resolve.run('declined', null, note, Date.now(), id);
    log(`sources: request ${id} declined`);
    return [200, { ok: true, status: 'declined' }];
  }
  if (body?.action !== 'add') return [400, { error: 'action' }];
  if (body.source) { // one everyone is offered already: nothing to look for
    const s = loadSites().find((x) => x.id === body.source && !x.custom);
    if (!s) return [404, { error: 'notfound' }];
    q.resolve.run('added', s.id, note, Date.now(), id);
    log(`sources: request ${id} answered with ${s.id}`);
    return [200, { source: s.id, name: s.name, status: 'added' }];
  }
  const [status, out] = await online.run(true, () => add(r.user_id, { url: body.url || r.input, ignoreRobots: body.ignoreRobots === true }, r, body.everyone === true));
  if (!out.source) return [status, out]; // still pending: the admin sees why, and may try another link
  q.resolve.run('added', out.source, note, Date.now(), id);
  log(`sources: request ${id} added as ${out.source}`);
  return [200, { ...out, status: 'added' }];
}

const fetching = new Map(); // source id -> its first fetch, still running
/** Every first fetch under way, done (for the admin command line, before it exits). */
export const firstFetches = () => Promise.allSettled([...fetching.values()]);
/** The sources whose first fetch is still running (a video can take minutes), for the app. */
export const importingIds = () => new Set(fetching.keys());

function purge(site) {
  try {
    const r = purgeSite(site);
    log(`sources: deleted ${site.id}'s data: ${r.articles} articles, ${r.pictures} pictures, ${r.files} media files`);
  } catch (e) { log(`sources: could not delete ${site.id}'s data: ${e.message}`); }
}

/**
 * DELETE /api/sources/<id>: this person no longer has it. With nobody left it
 * goes, and with it everything the server kept for it (purgeSite). The import
 * log keeps its lines (what was tried, and when).
 */
export function removeSource(userId, id) {
  q.unlink.run(userId, id);
  const row = q.byId.get(id);
  if (row && !row.shared && !q.users.get(id).n) {
    q.drop.run(id);
    log(`sources: removed ${id}, nobody has it`);
    if (!fetching.has(id)) purge(JSON.parse(row.site)); // else once that fetch ends
  }
  return [200, { ok: true }];
}
