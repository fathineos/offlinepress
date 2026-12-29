// A real browser for sites that agreed to it (BROWSER_HOSTS): the page of a
// limited-access article someone opened, when the plain request was blocked.
// No disguise: the server's own user agent, no fingerprint tricks; if the site
// still refuses, the article stays a teaser. Rate limited per site, one at a time.
import { config, mayGoOnline } from './config.js';
import { db } from './db.js';
import { log } from './util.js';

const TIMEOUT_MS = 45000; // the page, its checks included
const CHALLENGE = /^(Just a moment|Attention Required|Access denied)/i;
const recent = new Map(); // host -> times of the last hour
let chain = Promise.resolve(); // one page at a time
let lib;

const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };
const permits = {
  has: db.prepare('SELECT 1 FROM browser_permits WHERE host = ?'),
  add: db.prepare('INSERT OR REPLACE INTO browser_permits (host, at) VALUES (?, ?)'),
  drop: db.prepare('DELETE FROM browser_permits WHERE host = ?'),
};
// BROWSER_HOSTS, or the admin's Permit in the Sources tab (by site: www. or not).
const allowed = (host) => config.browserHosts.some((h) => h === host || siteOf(h) === siteOf(host)) || !!permits.has.get(siteOf(host));

/** Has this site (a url of it) agreed to the browser? */
export const browserPermitted = (url) => allowed(hostOf(url));
/** The admin notes a site's permission, or takes it back. */
export function setBrowserPermit(url, on) {
  const host = siteOf(hostOf(url));
  if (!host) return false;
  if (on) permits.add.run(host, Date.now()); else permits.drop.run(host);
  log(`browser: ${host} ${on ? 'permitted' : 'no longer permitted'} by the admin`);
  return true;
}
// The site's own pages and its Cloudflare checks; nothing else (no other hosts, no pictures or media).
const siteOf = (host) => host.split('.').slice(-2).join('.');

/** May this url be read with the browser now? Else why not. */
export function browserMay(url) {
  const host = hostOf(url);
  if (!allowed(host)) return 'not a site that agreed';
  if (!mayGoOnline()) return 'offline (NO_EXTERNAL)';
  const hour = (recent.get(host) || []).filter((t) => t > Date.now() - 3600e3);
  recent.set(host, hour);
  if (hour.length >= config.browserPerHour) return `rate limit (${config.browserPerHour} an hour)`;
  return null;
}

/** The page's HTML after the browser loaded it, or throws (why). */
export function browserPage(url) {
  const host = hostOf(url);
  const no = browserMay(url);
  if (no) return Promise.reject(new Error(no));
  (recent.get(host) || recent.set(host, []).get(host)).push(Date.now());
  const run = chain.then(async () => {
    const last = recent.get(host).at(-2);
    if (last && Date.now() - last < config.browserGapMs) await new Promise((ok) => setTimeout(ok, config.browserGapMs - (Date.now() - last)));
    return load(url, host);
  });
  chain = run.catch(() => {});
  return run;
}

async function load(url, host) {
  lib ||= await import('playwright-core');
  const site = siteOf(host);
  const browser = await lib.chromium.launch({ executablePath: config.chromium, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const started = Date.now();
  try {
    const page = await browser.newPage({ userAgent: config.userAgent, javaScriptEnabled: true });
    await page.route('**/*', (r) => {
      const req = r.request(), h = hostOf(req.url());
      const ours = h === site || h.endsWith('.' + site) || h === 'challenges.cloudflare.com';
      return ours && !['image', 'media', 'font'].includes(req.resourceType()) ? r.continue() : r.abort();
    });
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    // A check page may pass by itself (and reload to the article); wait for it a while.
    const until = Date.now() + 20000;
    while (CHALLENGE.test(await page.title()) && Date.now() < until) await page.waitForTimeout(1000);
    if (CHALLENGE.test(await page.title())) throw new Error('the site still shows its "checking your browser" page');
    const html = await page.content();
    log(`  browser: ${url} (HTTP ${res?.status() ?? '?'}, ${Math.round((Date.now() - started) / 1000)}s)`);
    return html;
  } finally { await browser.close().catch(() => {}); }
}
