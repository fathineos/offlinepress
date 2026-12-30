// How much the server is asked for, by day, and what limits per address would have
// refused. It only counts: nothing is refused. For the admin's Overview, to see whether
// limits are needed and how high they'd have to be to never touch normal use.
//
// Addresses stay in memory, for the minute going on (and which one is syncing); the
// database gets the day's totals only.
import { q } from './db.js';
import { clientIp } from './auth.js';
import { holdsTurn } from './turns.js';
import { dayStart, log, ymd } from './util.js';

/** The limits tried out: requests a minute from one address; for media, downloads at once. */
export const LIMITS = { general: 600, search: 60, work: 60, media: 4 };
const KEEP_DAYS = 90;
const DEVICE = /^[A-Za-z0-9-]{8,64}$/;
// Says it is a script or a bot (many don't say so).
const BOT = /bot\b|bots\b|crawl|spider|slurp|curl|wget|python|scrapy|httpx|aiohttp|go-http|java\/|okhttp|libwww|node-fetch|axios|undici|^node$|headless/i;

let minute = 0, today = ''; // the minute going on, and its day
let asked = new Map();     // this minute: 'address kind sync' -> requests
const open = new Map();    // 'address sync' -> media downloads going on
let syncing = null;        // { device, address } of the device whose turn it is
let totals = new Map();    // not in the database yet: 'day kind sync' -> { requests, over, bots, peak }

/** The address, an IPv6 one by its network (a home or phone has a whole /64). */
export function addressOf(ip) {
  if (!ip.includes(':')) return ip;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  const [a, b] = ip.split('::').map((x) => x.split(':').filter(Boolean));
  const all = b ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return all.slice(0, 4).join(':');
}

/** What a request asks of the server. */
export function kindOf(method, path) {
  if (path.startsWith('/media/')) return 'media';
  if (path === '/api/search') return 'search';
  // It makes the server fetch or download something from another site.
  if (method === 'POST' && ['/api/episodes/prepare', '/api/article/full', '/api/sources'].includes(path)) return 'work';
  return 'general';
}

/** Part of a sync? The device whose turn it is, or anything from its address (the service worker's
 *  requests for pictures don't carry the device's id). */
function ofSync(req, address) {
  const d = req.headers['x-op-device'];
  if (typeof d === 'string' && DEVICE.test(d) && holdsTurn(d)) { syncing = { device: d, address }; return true; }
  if (syncing && !holdsTurn(syncing.device)) syncing = null;
  return syncing?.address === address;
}

/** Count a request. `path`: without the sub-path the app is under. */
export function count(req, res, path) {
  const now = Date.now(), address = addressOf(clientIp(req)), kind = kindOf(req.method, path);
  const sync = ofSync(req, address) ? 1 : 0;
  const m = Math.floor(now / 60e3);
  if (m !== minute) { minute = m; today = ymd(now); asked = new Map(); }
  let n;
  if (kind === 'media') {
    if (req.method === 'HEAD') return;
    const key = `${address} ${sync}`;
    n = (open.get(key) || 0) + 1;
    open.set(key, n);
    res.on('close', () => { const left = open.get(key) - 1; if (left > 0) open.set(key, left); else open.delete(key); });
  } else {
    const key = `${address} ${kind} ${sync}`;
    n = (asked.get(key) || 0) + 1;
    asked.set(key, n);
  }
  const key = `${today} ${kind} ${sync}`;
  if (!totals.has(key)) totals.set(key, { requests: 0, over: 0, bots: 0, peak: 0 });
  const t = totals.get(key), agent = req.headers['user-agent'];
  t.requests++;
  if (n > LIMITS[kind]) t.over++;
  if (!agent || BOT.test(agent)) t.bots++;
  if (n > t.peak) t.peak = n;
}

/** Add what was counted to the database (each minute, and before it's read). */
export function saveTraffic() {
  if (!totals.size) return;
  const all = totals;
  totals = new Map();
  for (const [key, t] of all) {
    const [day, kind, sync] = key.split(' ');
    q.addTraffic.run(day, kind, Number(sync), t.requests, t.over, t.bots, t.peak);
  }
  q.pruneTraffic.run(ymd(dayStart(Date.now(), KEEP_DAYS)));
}
setInterval(() => { try { saveTraffic(); } catch (e) { log('traffic count', e); } }, 60e3).unref();

/** For the Overview. `days`: the first day of today, the last 7 and the last 30. */
export function trafficStats(days) {
  saveTraffic();
  const sum = q.trafficSums.get(...days);
  const by = (f) => ({ today: sum[`${f}_today`] || 0, week: sum[`${f}_week`] || 0, month: sum[`${f}_month`] || 0 });
  const kinds = new Map(q.trafficKinds.all(days[2]).map((r) => [r.kind, r]));
  return {
    all: by('all'), sync: by('sync'), bots: by('bots'), syncOver: by('sync_over'),
    limits: Object.entries(LIMITS).map(([kind, limit]) => ({ kind, limit, peak: kinds.get(kind)?.peak || 0, over: kinds.get(kind)?.over || 0 })),
  };
}
