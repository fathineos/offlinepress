import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  root,
  port: num(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'data')),
  sitesFile: path.resolve(process.env.SITES_FILE || path.join(root, 'server', 'sites.json')),
  publicDir: path.join(root, 'public'),
  // Optional sub-path the app is also served under, e.g. /news behind a proxy
  // that keeps the prefix. The app keeps working at / too.
  basePath: (process.env.BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/'),
  // How often the built-in scheduler fetches news (minutes). 0 disables it.
  fetchIntervalMin: num(process.env.FETCH_INTERVAL_MIN, 30),
  // Podcasts and video channels: checked separately, every this many hours
  // (big downloads never hold up news). 0 disables it.
  mediaIntervalHours: num(process.env.MEDIA_INTERVAL_HOURS, 12),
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
  // NO_EXTERNAL=1 (staging): never contact another server. No scheduled runs, no
  // yt-dlp, and fetch() refuses any address but this machine; it serves what it has.
  noExternal: process.env.NO_EXTERNAL === '1',
  // Sign in by email: the mail server that sends the codes, as a URL
  // (smtps://user:password@smtp.example.org:465, or smtp://… for STARTTLS on 587),
  // and the sender ("OfflinePress <news@example.org>"). Unset: no signing in, everyone
  // reads anonymously. SMTP_URL=log writes the emails to the server log instead
  // (trying it out locally). Email is not fetch(): staging sends it too.
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || '',
  // The address people open the app at, without the sub-path (https://example.org),
  // for the link in sign-in emails. Unset: taken from the request (Host and
  // X-Forwarded-Proto/Host).
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
};

if (config.noExternal) {
  config.fetchIntervalMin = 0;
  config.mediaIntervalHours = 0;
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
  const ownFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    let host = '';
    try { host = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname; } catch { /* not a URL */ }
    if (!local.test(host)) return Promise.reject(new Error(`no outside requests here (NO_EXTERNAL): ${host || input}`));
    return ownFetch(input, init);
  };
}
