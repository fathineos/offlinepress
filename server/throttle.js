// How often the server downloads videos and podcast episodes from one site, like the
// crawl's limits: so many an hour (scheduled runs and what devices ask for counted apart),
// a gap between one download's end and the next's start, and a circuit breaker (breaker.js)
// that rests a site refusing us.
import { config } from './config.js';
import { Breaker, isRefusal } from './breaker.js';

const recent = new Map(); // 'pool site' -> start times within the last hour
const lastEnd = new Map(); // site -> when its last download ended (both pools)
export const mediaBreaker = new Breaker('media', () => config.mediaPauseHours);
let held = false; // did the hourly limit hold back a download of the last scheduled run?
export const mediaHeld = () => held;
export const mediaRunStarts = () => { held = false; };
const LIMIT = { run: () => config.mediaPerHour, request: () => config.mediaRequestPerHour };

/** youtube.com for a video, the host of its files (by site: cdn.x.com → x.com) for a podcast. */
export const mediaSite = (url) => {
  try { return new URL(url).host.toLowerCase().split('.').slice(-2).join('.'); } catch { return ''; }
};
/** Which count a download goes in: what a device asked for, or the server's own runs (and imports). */
export const poolOf = (why) => (why === 'request' ? 'request' : 'run');

const hour = (key) => {
  const h = (recent.get(key) || []).filter((t) => t > Date.now() - 3600e3);
  recent.set(key, h);
  return h;
};

/** May a download from this url's site start now? null, or why not. */
export function mediaMay(url, pool, sourceId) {
  const site = mediaSite(url);
  const max = LIMIT[pool]();
  if (hour(`${pool} ${site}`).length >= max) return `rate limit (${max} an hour from ${site}${pool === 'run' ? ', scheduled' : ''})`;
  return mediaBreaker.may(site, sourceId); // last: it lets the one try after a rest through
}

/**
 * Take a turn to download from the url's site. A scheduled run that may not throws
 * (err.later: leave it for the next run); a device's request waits for a free slot
 * (throws only while the site rests). Waits out the gap since the last download, and
 * returns done(error?) to call when the download ends.
 */
export async function mediaTurn(url, pool, sourceId) {
  const site = mediaSite(url);
  for (;;) {
    const no = mediaMay(url, pool, sourceId);
    if (!no) break;
    if (pool === 'run' && /^rate limit/.test(no)) held = true; // tried again within the hour (night.js)
    if (pool !== 'request' || /^resting/.test(no)) throw Object.assign(new Error(no), { later: true });
    // A device's request waits: for the oldest of the hour to drop out, or the try after a rest.
    const free = /^testing/.test(no) ? 30e3 : hour(`${pool} ${site}`)[0] + 3600e3 - Date.now();
    await new Promise((ok) => setTimeout(ok, Math.max(1000, free)));
  }
  hour(`${pool} ${site}`).push(Date.now());
  const wait = (lastEnd.get(site) || 0) + config.mediaGapMs - Date.now();
  if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
  return (err) => {
    lastEnd.set(site, Date.now());
    if (!err) mediaBreaker.ok(site);
    else if (isRefusal(err.message)) mediaBreaker.refused(site, err.message);
    else mediaBreaker.neither(site); // a private video, a broken file: nothing about the site
  };
}
