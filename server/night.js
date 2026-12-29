// When podcasts and videos are fetched: overnight (MEDIA_HOURS, Greek time), so the big
// downloads are done by morning. One run a night; while the hourly limits (throttle.js)
// hold some downloads back, another each hour until they're in or the night is over.
// The background crawl of limited-access sites goes faster then too.
import { config } from './config.js';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "2-7" -> [2, 7]; null when off. */
export function parseHours(text) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(text).trim());
  if (!m) { if (String(text).trim() === '0') return null; throw new Error(`MEDIA_HOURS: "2-7" or 0, not "${text}"`); }
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a > 23 || b > 24 || a === b) throw new Error(`MEDIA_HOURS: hours of the day, not "${text}"`);
  return [a, b];
}

/** When the night going on now began (ms), or null outside it. */
export function nightStart([from, to], now = Date.now()) {
  const [h, m] = clock.format(now).split(':').map(Number);
  const since = (h - from + 24) % 24;
  return since < ((to - from + 24) % 24 || 24) ? now - since * 3600e3 - m * 60e3 - now % 60e3 : null;
}

/** Is a run due? `last`: when the last one started; `held`: did limits hold downloads back in it? */
export function mediaDue(hours, last, held, now = Date.now()) {
  const start = nightStart(hours, now);
  if (start === null) return false;
  return last < start || (held && now - last >= 3600e3);
}

/** The background crawl's pages an hour, now: more overnight, to catch up (CRAWL_PER_HOUR=0: off, always). */
export function crawlRate(now = Date.now()) {
  const hours = parseHours(config.mediaHours);
  const night = hours && nightStart(hours, now) !== null;
  return config.crawlPerHour > 0 && night ? Math.max(config.crawlPerHour, config.crawlNightPerHour) : config.crawlPerHour;
}
