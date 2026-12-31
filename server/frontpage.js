// A news site with no open feed whose publisher agreed to be read: "feedType": "page" in
// sources.json, with `feed` the page that lists its articles (its front page). Plain requests
// with the server's own user agent, one at a time: FRONTPAGE_PER_HOUR pages a site (the front
// page itself counts), spread over the hour's runs, FRONTPAGE_GAP_SECONDS apart. robots.txt
// is followed, and a site that refuses rests (breaker.js).
import { JSDOM, VirtualConsole } from 'jsdom';
import { config } from './config.js';
import { Breaker, isRefusal } from './breaker.js';
import { fetchWithTimeout } from './util.js';

export const pageBreaker = new Breaker('front page', () => config.crawlPauseHours);
const recent = new Map(); // host -> when its pages were asked for, within the last hour
const quiet = new VirtualConsole();

const hour = (host) => {
  const h = (recent.get(host) || []).filter((t) => t > Date.now() - 3600e3);
  recent.set(host, h);
  return h;
};
/** Pages a site may still be asked for in this run. */
function left(host) {
  const max = config.frontPagePerHour;
  const run = config.fetchIntervalMin > 0 ? Math.max(2, Math.ceil(max * Math.min(60, config.fetchIntervalMin) / 60)) : max;
  return Math.min(run, max - hour(host).length);
}

/**
 * The articles a page links to, in its order: same site, the last part of the address a title
 * (three hyphens or more), and not under one of `skip` (paths: "/tag/", "/videos/").
 */
export function articleLinks(html, base, skip = []) {
  const { document } = new JSDOM(html, { url: base, virtualConsole: quiet }).window;
  const home = new URL(base), found = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.getAttribute('href'), base); } catch { continue; }
    if (u.host !== home.host || !/^https?:$/.test(u.protocol) || skip.some((p) => u.pathname.startsWith(p))) continue;
    const last = u.pathname.split('/').filter(Boolean).at(-1) || '';
    if (last.split('-').length > 3 && !/\.(jpe?g|png|webp|gif|pdf|mp[34])$/i.test(last)) found.add(u.origin + u.pathname);
  }
  return [...found];
}

/** When the page says it was published, or null. */
export function publishedAt(html) {
  const tag = /<meta\b[^>]*article:published_time[^>]*>/i.exec(html)?.[0];
  const at = Date.parse(/content\s*=\s*["']([^"']+)["']/i.exec(tag || '')?.[1] || '');
  return at > 0 ? Math.min(at, Date.now()) : null;
}

/** Read the page's new articles: `isNew(link)` says which, `store(link, html, url)` keeps one, `failed(link, error)`. */
export async function readFrontPage(site, { isNew, store, failed }) {
  const host = new URL(site.feed).host;
  if (left(host) < 2) return; // no room for an article after the front page: the next run
  const resting = pageBreaker.may(host, site.id);
  if (resting) throw new Error(resting);
  const { robotsAllow } = await import('./sources.js'); // it imports the fetcher itself
  let room = left(host);
  const get = async (url) => {
    if (!(await robotsAllow(url))) throw new Error('robots.txt disallows it');
    const wait = (hour(host).at(-1) || 0) + config.frontPageGapMs - Date.now();
    if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    hour(host).push(Date.now());
    room--;
    const res = await fetchWithTimeout(url, { headers: { accept: 'text/html,application/xhtml+xml' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { html: await res.text(), url: res.url || url };
  };
  const refused = (e) => (e.code === 'blocked' || isRefusal(e.message)) && (pageBreaker.refused(host, e.message), true);
  let front;
  try { front = await get(site.feed); } catch (e) { if (!refused(e)) pageBreaker.neither(host); throw e; }
  const links = articleLinks(front.html, front.url, site.skip);
  if (!links.length) { pageBreaker.neither(host); throw new Error('no articles found on the page'); }
  for (const link of links.filter(isNew)) {
    if (room < 1) break;
    try {
      const r = await get(link);
      await store(link, r.html, r.url);
    } catch (e) {
      failed(link, e); // three times and it's given up, so one such article never holds back the rest
      if (refused(e)) throw e; // and nothing more is asked in this run
    }
  }
  pageBreaker.ok(host);
}
