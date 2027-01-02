import { fileURLToPath } from 'node:url';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  root,
  port: num(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'data')),
  publicDir: path.join(root, 'public'),
  // Optional sub-path the app is also served under, e.g. /news behind a proxy
  // that keeps the prefix. The app keeps working at / too.
  basePath: (process.env.BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/'),
  // How often the built-in scheduler fetches news (minutes). 0 disables it.
  fetchIntervalMin: num(process.env.FETCH_INTERVAL_MIN, 30),
  // Podcasts and video channels: a separate run (big downloads never hold up news),
  // overnight, between these hours in Greek time (see night.js); 0 turns it off.
  mediaHours: process.env.MEDIA_HOURS || '2-7',
  // News older than this (or a site's keepDays) leaves syncs and goes to the
  // archive: text compressed, pictures in low quality only. Search and share
  // links still find it.
  retentionDays: num(process.env.RETENTION_DAYS, 7),
  // Archived news is deleted after this many days (5 years).
  archiveDays: num(process.env.ARCHIVE_DAYS, 1826),
  // Podcasts and video channels: the server keeps each show's newest N episodes
  // however old (phones choose how many of them to keep, up to this).
  episodesPerShow: num(process.env.EPISODES_PER_SHOW, 5),
  // Newest N feed items considered per site on each run.
  maxItemsPerFeed: num(process.env.MAX_ITEMS_PER_FEED, 30),
  // News sites fetched at once, and article pages at once per site (so no
  // website gets more than this many requests from us at a time).
  siteConcurrency: num(process.env.FETCH_SITES, 6),
  concurrency: num(process.env.FETCH_CONCURRENCY, 4),
  // Worker threads for article extraction; 0: from the number of CPU cores (1–4).
  extractWorkers: num(process.env.EXTRACT_WORKERS, 0),
  // Podcast/video episodes downloaded at once, and ffmpeg encodes at once.
  mediaDownloads: num(process.env.MEDIA_DOWNLOADS, 2),
  encodes: num(process.env.ENCODE_CONCURRENCY, 2),
  requestTimeoutMs: num(process.env.REQUEST_TIMEOUT_MS, 20000),
  ytdlp: process.env.YTDLP || 'yt-dlp',
  maxImageBytes: num(process.env.MAX_IMAGE_BYTES, 4 * 1024 * 1024),
  userAgent: process.env.USER_AGENT ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 OfflinePress/0.1',
  // Sites that agreed to be read by a real browser when their pages block plain requests
  // (comma-separated hosts, e.g. www.example.com): for a limited-access article someone
  // opens, after the plain try. Same user agent, no disguise; one page at a time, at
  // most BROWSER_PER_HOUR a site, BROWSER_GAP_SECONDS apart. Needs CHROMIUM (the image has it).
  browserHosts: (process.env.BROWSER_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  browserPerHour: num(process.env.BROWSER_PER_HOUR, 30),
  browserGapMs: num(process.env.BROWSER_GAP_SECONDS, 20) * 1000,
  chromium: process.env.CHROMIUM || '/usr/bin/chromium',
  // The slow background crawl of those sites: their newest articles nobody opened yet,
  // CRAWL_PER_HOUR pages a site (its own budget; 0: off), of the last CRAWL_DAYS days.
  // Blocked: the site rests CRAWL_PAUSE_HOURS.
  crawlPerHour: num(process.env.CRAWL_PER_HOUR, 6),
  // Overnight (MEDIA_HOURS) faster, to catch up: as many as when people open articles.
  crawlNightPerHour: num(process.env.CRAWL_NIGHT_PER_HOUR, 30),
  crawlDays: num(process.env.CRAWL_DAYS, 3),
  crawlPauseHours: num(process.env.CRAWL_PAUSE_HOURS, 6),
  // Sites without an open feed that agreed to be read from their front page (frontpage.js):
  // so many pages an hour a site, the front page included, and seconds between two.
  frontPagePerHour: num(process.env.FRONTPAGE_PER_HOUR, 12),
  frontPageGapMs: num(process.env.FRONTPAGE_GAP_SECONDS, 20) * 1000,
  // Video and podcast downloads, per site (youtube.com, or the host of a show's audio),
  // as the crawl's: so many an hour for the scheduled runs and apart for what devices ask
  // for, a gap after each download, and a rest after the site refuses (403, 429).
  mediaPerHour: num(process.env.MEDIA_PER_HOUR, 6),
  mediaRequestPerHour: num(process.env.MEDIA_REQUEST_PER_HOUR, 30),
  mediaGapMs: num(process.env.MEDIA_GAP_SECONDS, 20) * 1000,
  mediaPauseHours: num(process.env.MEDIA_PAUSE_HOURS, 6),
  // The circuit breaker for both (breaker.js): so many refusals in a row make a site rest
  // (the first rest MEDIA_/CRAWL_PAUSE_HOURS, then twice as long each time up to this).
  breakerTrips: num(process.env.BREAKER_TRIPS, 2),
  breakerMaxHours: num(process.env.BREAKER_MAX_HOURS, 48),
  // SIGNIN_NO_CODE=1 (staging): signing in takes only the email address, no code,
  // the admin's too: anyone who can open it can sign in as anyone.
  signInNoCode: process.env.SIGNIN_NO_CODE === '1',
  // NO_EXTERNAL=1 (staging): never contact another server. No scheduled runs, no
  // yt-dlp, and fetch() refuses any address but this machine; it serves what it has.
  noExternal: process.env.NO_EXTERNAL === '1',
  // With NO_EXTERNAL: still go online to add a source someone pastes (finding its
  // feed, and its first fetch), nothing else. For trying that out on staging.
  ownSourcesOnline: process.env.OWN_SOURCES_ONLINE === '1',
  // Sign in by email: the mail server that sends the codes, as a URL
  // (smtps://user:password@smtp.example.org:465, or smtp://… for STARTTLS on 587),
  // and the sender ("OfflinePress <news@example.org>"). Unset: no signing in, everyone
  // reads anonymously. SMTP_URL=log writes the emails to the server log instead
  // (trying it out locally). Email is not fetch(): staging sends it too.
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || '',
  // Who may open the admin area (comma-separated addresses). They sign in like
  // anyone; the server compares the scrambled form, as it keeps no addresses.
  adminEmails: (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  // The hour (Greek time) of the daily email to them about sources that failed to
  // refresh, on days some did; -1: none.
  reportHour: num(process.env.REPORT_HOUR, 8),
  // The address people open the app at, without the sub-path (https://example.org),
  // for the links in the admin's emails. Unset: taken from the request (Host and
  // X-Forwarded-Proto/Host).
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
};

/**
 * fetch() reaches the internet only. People can add their own sources, so a feed
 * (or a link, picture or episode in it) must never lead to this machine or the
 * network it's on: every address, and every redirect, is checked before it's opened.
 */
const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]]) blocked.addSubnet(a, n, 'ipv6');
const isBlocked = (ip) => {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]; // IPv4 written as IPv6
  return v4 ? blocked.check(v4, 'ipv4') : blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
};
const check = async (url) => {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`not a web address: ${url.protocol}`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true })).map((r) => r.address);
  if (!ips.length || ips.some(isBlocked)) throw Object.assign(new Error(`not a public address: ${url.hostname}`), { code: 'PRIVATE_ADDRESS' });
};
const ownFetch = globalThis.fetch;
const publicFetch = async (input, init = {}) => {
  let url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const follow = (init.redirect || 'follow') === 'follow';
  for (let hop = 0; ; hop++) {
    await check(url);
    const res = await ownFetch(hop ? url : input, { ...init, redirect: 'manual' });
    const to = res.headers.get('location');
    if (!follow || res.status < 300 || res.status > 399 || !to) return res;
    res.body?.cancel().catch(() => {});
    if (hop >= 10) throw new Error('too many redirects');
    url = new URL(to, url);
  }
};

/** Work run inside online.run(true, …) may go out under NO_EXTERNAL (with OWN_SOURCES_ONLINE). */
export const online = new AsyncLocalStorage();
export const mayGoOnline = () => !config.noExternal || (config.ownSourcesOnline && online.getStore() === true);

if (config.noExternal) {
  config.fetchIntervalMin = 0;
  config.mediaHours = '0';
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
  globalThis.fetch = (input, init) => {
    let host = '';
    try { host = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname; } catch { /* not a URL */ }
    if (local.test(host)) return ownFetch(input, init);
    if (mayGoOnline()) return publicFetch(input, init);
    return Promise.reject(new Error(`no outside requests here (NO_EXTERNAL): ${host || input}`));
  };
} else {
  globalThis.fetch = publicFetch;
}
