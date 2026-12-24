// Podcasts as sources: the feed's <enclosure> is the audio file, downloaded
// as is (no yt-dlp needed) so episodes can be played offline.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Parser from 'rss-parser';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { config } from './config.js';
import { q } from './db.js';
import { proxyImage } from './extract.js';
import { makeLow, mediaDir } from './youtube.js';
import { fetchWithTimeout, hash, log } from './util.js';

const DOMPurify = createDOMPurify(new JSDOM('').window);
const parser = new Parser({ customFields: { item: [['itunes:image', 'itunesImage'], ['itunes:duration', 'itunesDuration']] } });

const MAX_BYTES = 600 * 1048576; // ~10 hours of 128 kbps audio
const RETRY_LIMIT = 3;
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'm4a' };
const TYPE = { mp3: 'audio/mpeg', m4a: 'audio/mp4' };

/** "1:02:03", "62:03" or "3723" → seconds. */
function seconds(d) {
  if (!d) return 0;
  return String(d).split(':').reduce((s, p) => s * 60 + (Number(p) || 0), 0);
}

function extOf(enc) {
  const byType = EXT[(enc.type || '').toLowerCase()];
  if (byType) return byType;
  const m = /\.(mp3|m4a)(?:$|[?#])/i.exec(decodeURIComponent(enc.url));
  return m ? m[1].toLowerCase() : null;
}

/** Drop the empty paragraphs podcast hosts use as spacing; fix "www.x.gr" links. */
export const tidy = (html) => html
  .replace(/<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, '')
  .replace(/href="(www\.[^"]+)"/gi, 'href="https://$1"')
  .trim();

async function download(url, file) {
  const res = await fetch(url, { headers: { 'user-agent': config.userAgent }, redirect: 'follow', signal: AbortSignal.timeout(45 * 60e3) });
  if (!res.ok || !res.body) throw new Error(`audio HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('episode too big');
  let got = 0;
  const tmp = file + '.part';
  await pipeline(Readable.fromWeb(res.body), async function* (src) {
    for await (const chunk of src) {
      got += chunk.length;
      if (got > MAX_BYTES) throw new Error('episode too big');
      yield chunk;
    }
  }, fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return got;
}

export async function fetchPodcastSite(site) {
  const res = await fetchWithTimeout(site.feed);
  if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
  const feed = await parser.parseString(await res.text());
  const maxAge = (site.keepDays || config.retentionDays) * 86400e3;
  const cover = feed.itunes?.image || feed.image?.url;

  const items = feed.items
    .filter((it) => it.enclosure?.url && Date.now() - (Date.parse(it.isoDate || it.pubDate) || 0) < maxAge)
    .slice(0, site.maxItems || 2)
    .filter((it) => {
      if (q.hasArticle.get(hash(it.guid || it.enclosure.url))) return false;
      const f = q.getFailure.get(it.enclosure.url);
      return !f || f.attempts < RETRY_LIMIT;
    });

  let added = 0;
  for (const it of items) { // one at a time: big downloads
    const id = hash(it.guid || it.enclosure.url);
    try {
      const ext = extOf(it.enclosure);
      if (!ext) { q.markDead.run(it.enclosure.url, Date.now()); log(`  [${site.id}] skip ${it.title}: not mp3/m4a (${it.enclosure.type})`); continue; }
      const file = path.join(mediaDir, `${id}.${ext}`);
      const t0 = Date.now();
      const bytes = await download(it.enclosure.url, file);
      try { await makeLow(file); } catch (e) { log(`  [${site.id}] data saver version failed: ${e.message}`); }

      const html = tidy(DOMPurify.sanitize(it['content:encoded'] || it.content || '', {
        FORBID_TAGS: ['style', 'form', 'iframe', 'video', 'audio', 'svg', 'img'], ALLOW_DATA_ATTR: false,
      }));
      const text = (it.contentSnippet || '').replace(/\s+/g, ' ').trim();
      q.insertMediaArticle.run(id, site.id, it.link || it.enclosure.url, it.title, feed.title || site.name,
        text.slice(0, 300) || null, html, proxyImage(it.itunesImage?.$?.href || cover), site.lang || null,
        text.split(' ').filter(Boolean).length, Date.parse(it.isoDate || it.pubDate) || Date.now(), Date.now(),
        `media/${id}.${ext}`, TYPE[ext], bytes, seconds(it.itunesDuration || it.itunes?.duration));
      added++;
      log(`  [${site.id}] podcast ${(bytes / 1048576).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${it.title}`);
    } catch (e) {
      q.putFailure.run(it.enclosure.url, Date.now());
      for (const f of fs.readdirSync(mediaDir)) if (f.startsWith(id)) fs.rmSync(path.join(mediaDir, f), { force: true });
      log(`  [${site.id}] skip ${it.title}: ${e.message}`);
    }
  }
  return added;
}
