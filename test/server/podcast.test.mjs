// A podcast: the newest episodes are downloaded, the older listed, and got when asked for.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ownData, site, sleep } from './lib.mjs';

ownData({ MEDIA_GAP_SECONDS: '0', MEDIA_PER_HOUR: '1000', MEDIA_REQUEST_PER_HOUR: '1000', EPISODES_PER_SHOW: '2' });
const { db, searchEpisodes } = await import('../../server/db.js');
const { fetchMedia } = await import('../../server/fetcher.js');
const { prepare } = await import('../../server/episodes.js');
const { hash } = await import('../../server/util.js');

const media = path.join(process.env.DATA_DIR, 'media'), sound = path.join(process.env.DATA_DIR, 'tone.mp3');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', '-b:a', '64k', sound]);
const mp3 = fs.readFileSync(sound);

let web, episodes, broken;
const DAY = 86400e3;
before(async () => {
  web = await site((req, res, url) => {
    if (url.pathname === '/feed') {
      res.writeHead(200, { 'content-type': 'application/rss+xml' });
      return res.end(`<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Show</title>${episodes.map((n) => `
        <item><title>Episode ${n}</title><guid>ep-${n}</guid><pubDate>${new Date(Date.now() - (100 - n) * DAY).toUTCString()}</pubDate><itunes:duration>1:02</itunes:duration>
        <description>&lt;p&gt;Notes ${n}&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;</description>
        <enclosure url="${web.url}/${n}.mp3" type="audio/mpeg" length="${mp3.length}"/></item>`).join('')}</channel></rss>`);
    }
    if (broken.has(url.pathname)) { res.writeHead(200, { 'content-length': mp3.length }); res.write(mp3.subarray(0, 2000)); return setTimeout(() => res.destroy(), 50); } // cut midway
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': mp3.length });
    res.end(mp3);
  });
});
after(() => web.close());
beforeEach(() => {
  web.hits.length = 0;
  db.exec('DELETE FROM custom_sources; DELETE FROM articles; DELETE FROM episodes; DELETE FROM failures; DELETE FROM site_status');
  for (const f of fs.readdirSync(media)) fs.rmSync(path.join(media, f));
  episodes = [1, 2, 3, 4]; broken = new Set();
  const s = { id: 'show', name: 'Show', url: web.url, feed: web.url + '/feed', lang: 'en', type: 'podcast' };
  db.prepare('INSERT INTO custom_sources (id, feed, site, created_at, shared) VALUES (?, ?, ?, 1, 1)').run(s.id, s.feed, JSON.stringify(s));
});
const stored = () => db.prepare('SELECT * FROM articles ORDER BY published_at').all();
const ep = (n) => hash(`ep-${n}`);

test('the newest two are downloaded, with smaller versions; the rest only listed', async () => {
  await fetchMedia();
  assert.deepEqual(stored().map((r) => r.title), ['Episode 3', 'Episode 4']);
  const [a] = stored();
  assert.deepEqual([a.media_type, a.media_bytes, a.duration, a.media_url], ['audio/mpeg', mp3.length, 62, `media/${ep(3)}.mp3`]);
  assert.equal(a.content, '<p>Notes 3</p>', 'and no script');
  assert.ok(fs.existsSync(path.join(media, `${ep(3)}.mp3`)));
  assert.ok(fs.readdirSync(media).filter((f) => f.startsWith(ep(3))).length > 1, 'smaller versions');
  assert.deepEqual(searchEpisodes('episode').map((e) => e.title), ['Episode 2', 'Episode 1'], 'the ones not here');
});

test('a new episode takes the oldest one\'s place', async () => {
  await fetchMedia();
  episodes.push(5);
  await fetchMedia();
  assert.deepEqual(stored().map((r) => r.title), ['Episode 4', 'Episode 5']);
  assert.equal(web.hits.filter((h) => h === '/4.mp3').length, 1, 'not downloaded again');
});

test('a download cut midway leaves nothing behind, and the next run gets it', async () => {
  broken.add('/4.mp3');
  await fetchMedia();
  assert.deepEqual(stored().map((r) => r.title), ['Episode 3']);
  assert.deepEqual(fs.readdirSync(media).filter((f) => f.startsWith(ep(4))), []);
  broken.clear();
  await fetchMedia();
  assert.deepEqual(stored().map((r) => r.title), ['Episode 3', 'Episode 4']);
});

test('an older episode is got when a device asks, and the next run keeps it', async () => {
  await fetchMedia();
  assert.notEqual(prepare(ep(1)).state, 'ready');
  for (let i = 0; i < 100 && prepare(ep(1)).state !== 'ready'; i++) await sleep(100);
  assert.equal(prepare(ep(1)).state, 'ready');
  await fetchMedia();
  assert.deepEqual(stored().map((r) => r.title), ['Episode 1', 'Episode 3', 'Episode 4']);
});

test('an episode nobody lists cannot be asked for', () => {
  assert.ok(!['ready', 'queued', 'working'].includes(prepare('f'.repeat(24)).state));
});
