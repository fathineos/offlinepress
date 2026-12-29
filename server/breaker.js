// A circuit breaker per site, for downloads (throttle.js) and the background crawl:
// BREAKER_TRIPS refusals in a row (403, 429, a challenge) make the site rest; when the
// rest is over, one try goes through: if it works the site is back to normal, if it's
// refused again the next rest is twice as long (from the first rest's hours up to
// BREAKER_MAX_HOURS). Errors that say nothing about the site (a private video) don't count.
// Kept in memory: a restart starts every site afresh.
import { config } from './config.js';
import { log } from './util.js';

export class Breaker {
  constructor(name, restHours) {
    this.name = name;
    this.restHours = restHours; // () => hours of the first rest
    this.sites = new Map(); // key -> { refusals, rests, until, trying, sources }
  }

  #get(key) {
    if (!this.sites.has(key)) this.sites.set(key, { refusals: 0, rests: 0, until: 0, trying: false, sources: new Set() });
    return this.sites.get(key);
  }

  /** May this site be tried now? null, or why not. `sourceId` notes which source asked (for the admin area). */
  may(key, sourceId) {
    const s = this.#get(key);
    if (sourceId) s.sources.add(sourceId);
    if (s.until > Date.now()) return `resting until ${new Date(s.until).toISOString().slice(11, 16)} UTC (refused ${s.rests > 1 ? `${s.rests} times` : 'it'})`;
    if (s.rests && s.trying) return 'testing whether the site is back';
    if (s.rests) s.trying = true; // the one try after a rest
    return null;
  }

  /** It worked: the site is back to normal. */
  ok(key) {
    const s = this.#get(key);
    if (s.rests) log(`${this.name}: ${key} works again after ${s.rests} rest${s.rests > 1 ? 's' : ''}`);
    Object.assign(s, { refusals: 0, rests: 0, until: 0, trying: false });
  }

  /** The site refused: count it, and rest when it's enough (at once after a rest's try). */
  refused(key, why = '') {
    const s = this.#get(key);
    s.refusals++;
    if (!s.trying && s.refusals < config.breakerTrips) { s.trying = false; return; }
    s.rests++;
    const hours = Math.min(config.breakerMaxHours, this.restHours() * 2 ** (s.rests - 1));
    Object.assign(s, { refusals: 0, until: Date.now() + hours * 3600e3, trying: false });
    log(`${this.name}: ${key} refused (${String(why).slice(0, 80)}), resting ${hours} h`);
  }

  /** A try that neither worked nor was refused (nothing to say about the site): let the next one through. */
  neither(key) { this.#get(key).trying = false; }

  /** Sites resting now, for one source: [{ key, until, rests }]. */
  restingFor(sourceId) {
    return [...this.sites].filter(([, s]) => s.until > Date.now() && s.sources.has(sourceId))
      .map(([key, s]) => ({ key, until: s.until, rests: s.rests }));
  }
}

/** Does this error say the site refused us (rather than that one item can't be had)? */
export const isRefusal = (message = '') => /\b(403|429)\b|Too Many Requests|not a bot|rate.?limit|challenge|checking your browser/i.test(message);
