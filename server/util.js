import crypto from 'node:crypto';
import { config } from './config.js';

export const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);

export async function fetchWithTimeout(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), config.requestTimeoutMs);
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
  } finally {
    clearTimeout(t);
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
