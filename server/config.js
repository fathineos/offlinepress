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
  // How often the built-in scheduler fetches feeds (minutes). 0 disables it.
  fetchIntervalMin: num(process.env.FETCH_INTERVAL_MIN, 30),
  // Articles older than this are dropped from the server.
  retentionDays: num(process.env.RETENTION_DAYS, 7),
  // Podcasts and video channels: the server keeps each show's newest N episodes
  // however old (phones choose how many of them to keep, up to this).
  episodesPerShow: num(process.env.EPISODES_PER_SHOW, 5),
  // Newest N feed items considered per site on each run.
  maxItemsPerFeed: num(process.env.MAX_ITEMS_PER_FEED, 30),
  concurrency: num(process.env.FETCH_CONCURRENCY, 4),
  requestTimeoutMs: num(process.env.REQUEST_TIMEOUT_MS, 20000),
  ytdlp: process.env.YTDLP || 'yt-dlp',
  maxImageBytes: num(process.env.MAX_IMAGE_BYTES, 4 * 1024 * 1024),
  userAgent: process.env.USER_AGENT ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 OfflinePress/0.1',
};
