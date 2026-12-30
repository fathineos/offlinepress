import crypto from 'node:crypto';
import { config } from './config.js';

/**
 * A key that is the same for one picture at different sizes, as sites name
 * them: photo.jpg, photo-980x642.jpg, photo-scaled.jpg, photo-ogimage.jpg,
 * photo-1.jpg, …/standard/240/… and …/standard/1024/….
 */
export function samePictureKey(src) {
  try {
    const u = new URL(src);
    let p = decodeURIComponent(u.pathname).toLowerCase().replace(/\/standard\/\d+\//, '/standard/n/');
    p = p.replace(/\.(jpe?g|png|webp|gif|avif)$/, '');
    for (let i = 0; i < 3; i++) p = p.replace(/[-_](\d{2,4}x\d{2,4}|scaled|ogimage|og-branded|branded|thumb|\d{3,4}|\d)$/, '');
    return u.hostname.replace(/^www\./, '') + p;
  } catch { return src; }
}

/** Theme files (buttons, logos) that some sites put inside the article body. */
export const isThemeImage = (src) => /\/wp-content\/themes\//.test(src);

// Greek to Latin letters for slugs (close to ELOT 743, without the accents).
const GREEK = { α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x',
  ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o' };

/** "Βραζιλία: Οι λίμνες…" → "vrazilia-oi-limnes…", at most `max` characters, cut between words. */
export function slugify(text, max = 80) {
  let s = String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/ου/g, 'ou').replace(/([αεη])υ/g, (_, v) => GREEK[v] + 'v').replace(/[α-ως]/g, (c) => GREEK[c] || '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > max) s = s.slice(0, max + 1).replace(/-[^-]*$/, '') || s.slice(0, max);
  return s;
}

/** Text for searching: lower case, no accents, ς as σ ("Λίμνες" and "λιμνες" match). */
export const fold = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

/** A day as YYYY-MM-DD in Greek time. */
export const ymd = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Athens' });

/** When the day of `ms` began in Greek time, or the day `back` days before it (whole calendar days, whatever the clocks did). */
export function dayStart(ms, back = 0) {
  const utc = Date.parse(ymd(ms)) - back * 86400e3; // that date's midnight in UTC: Greece is 2 or 3 hours ahead
  const summer = utc - 3 * 3600e3;
  return ymd(summer) === new Date(utc).toISOString().slice(0, 10) ? summer : utc - 2 * 3600e3;
}

export const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);

/** fetch() that gives up after REQUEST_TIMEOUT_MS: the whole answer, its body too (a site may stop in the middle). */
export async function fetchWithTimeout(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), config.requestTimeoutMs);
  t.unref(); // nothing waits for it once the answer is read
  try {
    return await fetch(url, {
      redirect: 'follow',
      ...opts,
      signal: ctrl.signal,
      headers: {
        'user-agent': config.userAgent,
        'accept-language': 'el,en;q=0.8',
        ...(opts.headers || {}),
      },
    });
  } catch (e) {
    clearTimeout(t);
    throw e;
  }
}

/** Run `fn` over `items` with at most `n` in flight. */
export async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = e; }
    }
  });
  await Promise.all(workers);
  return out;
}

export const log = (...a) => console.log(new Date().toISOString(), ...a);

// Zone names JavaScript's Date can't read; feeds (Greek ones especially) use them.
const ZONES = { EET: '+0200', EEST: '+0300', CET: '+0100', CEST: '+0200', WET: '+0000', WEST: '+0100', BST: '+0100', IST: '+0530' };

/** A feed item's date in ms, or NaN. Understands "… 15:30:00 EET". */
export function itemDate(it) {
  const s = it.isoDate || it.pubDate;
  if (!s) return NaN;
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return t;
  return Date.parse(String(s).replace(/\b([A-Z]{3,4})\s*$/, (m, z) => ZONES[z] || m));
}
