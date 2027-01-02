// Made-up sources, articles, pictures, an episode and a video, for the tests.
// Runs in the app's image, on an empty /data, before the server starts.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { db, q } from '/app/server/db.js';
import '/app/server/auth.js'; // makes the accounts' tables and key
import { dayStart, ymd } from '/app/server/util.js';

const sharp = createRequire('/app/package.json')('sharp');

const id = (n) => n.toString(16).padStart(24, '0'), now = Date.now(), HOUR = 3600e3;
const source = (s) => ({ lang: 'en', url: `https://${s.id}.example`, feed: `https://${s.id}.example/feed`, ...s });
fs.writeFileSync('/data/sources.json', JSON.stringify([
  source({ id: 'morning', name: 'Morning Paper', topics: ['news', 'long_reads'], description: 'A made-up newspaper' }),
  source({ id: 'evening', name: 'Εσπερινά Νέα', short: 'Εσπερινά', lang: 'el', topics: ['news'], description: 'Μια φανταστική εφημερίδα' }),
  source({ id: 'talks', name: 'Test Talks', type: 'podcast' }),
  source({ id: 'clips', name: 'Test Clips', type: 'youtube', media: 'video' }),
  source({ id: 'soon', name: 'Coming Soon', type: 'podcast', description: 'Lists episodes, has none stored' }),
]));

for (const d of ['images', 'media']) fs.mkdirSync('/data/' + d, { recursive: true });
const pictures = [];
for (const [i, background] of ['#b5482f', '#1f6f78', '#4a6b2a', '#7a4a86'].entries()) {
  const hash = id(0xf00 + i);
  for (const [quality, width] of [['high', 1200], ['medium', 800], ['low', 480]]) {
    await sharp({ create: { width, height: Math.round(width * 0.6), channels: 3, background } }).webp().toFile(`/data/images/${hash}.${quality}`);
    fs.writeFileSync(`/data/images/${hash}.${quality}.type`, 'image/webp');
  }
  q.putImage.run(hash, `https://pictures.example/${i}.jpg`, now);
  pictures.push('img/' + hash);
}

const EN = 'The quick brown fox reads the paper on the train, where there is no signal, and turns the page. ';
const EL = 'Η γρήγορη αλεπού διαβάζει την εφημερίδα στο τρένο, όπου δεν υπάρχει σήμα, και γυρίζει σελίδα. ';
let n = 0;
db.exec('BEGIN');
// One from before the days articles are kept: syncs leave it out, and so does "Synced 5 of 5".
q.insertArticle.run('f'.repeat(24), 'morning', 'https://morning.example/old', 'Lighthouse for sale', 'A. Writer', EN, `<p>${EN}</p>`, null, 'en', 300, now - 10 * 86400e3, now - 10 * 86400e3);
for (const [site, lang, titles] of [
  ['morning', 'en', ['Harbour bridge reopens', 'A quiet week for markets', 'Library stays open late', 'New tram line announced', 'The garden that feeds a street', 'A long headline that needs more than two lines on a small phone, to see how it wraps']],
  ['evening', 'el', ['Σεισμός χωρίς ζημιές', 'Οι λίμνες του βορρά', 'Νέο ωράριο στα μουσεία', 'Το τελευταίο καΐκι']],
]) for (const [i, title] of titles.entries()) {
  const p = `<p>${(lang === 'el' ? EL : EN).repeat(4)}</p>`, image = i % 3 === 2 ? null : pictures[i % 4];
  q.insertArticle.run(id(++n), site, `https://${site}.example/${n}`, title, 'A. Writer', (lang === 'el' ? EL : EN), p.repeat(5) + `<p><img src="${pictures[(i + 1) % 4]}" alt=""></p>` + p.repeat(3), image, lang, 600, now - i * 5 * HOUR, now - i * 1000);
}
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);
const store = (site, ext, type, title, args) => {
  const k = id(++n), file = `/data/media/${k}.${ext}`;
  ffmpeg(...args, file);
  for (const v of ['medium', 'low']) fs.copyFileSync(file, `/data/media/${k}.${v}.${ext}`);
  q.insertMediaArticle.run(k, site, `https://${site}.example/${n}`, title, 'Test', 'Notes', '<p>Notes of the episode.</p>', pictures[0], 'en', 5, now - n * HOUR, now, `media/${k}.${ext}`, type, fs.statSync(file).size, 120);
};
store('talks', 'm4a', 'audio/mp4', 'Episode one', ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=120', '-c:a', 'aac', '-b:a', '48k']);
store('clips', 'mp4', 'video/mp4', 'A test video', ['-f', 'lavfi', '-i', 'testsrc2=size=426x240:rate=10:duration=120', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=120', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart']);
for (let i = 0; i < 12; i++) for (const site of ['talks', 'soon']) {
  db.prepare('INSERT INTO episodes (id, site_id, title, published_at, duration, bytes, item, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id(0xa00 + i * 2 + (site === 'soon')), site, `Older episode ${i + 1}`, now - (i + 5) * 24 * HOUR, 1800, 14e6, JSON.stringify({ enclosure: { url: `https://${site}.example/${i}.mp3`, type: 'audio/mpeg' } }), now);
}
db.exec('COMMIT');

// Five phones that last saved something from "soon": today, on the first of the last 7 days,
// just before it, on the first of the last 30, and before that.
const MIN = 60e3;
for (const [i, at] of [now, dayStart(now, 6) + MIN, dayStart(now, 6) - MIN, dayStart(now, 29) + MIN, dayStart(now, 29) - MIN].entries()) {
  db.prepare('INSERT INTO source_downloads (site_id, device, day) VALUES (?, ?, ?)').run('soon', `phone-${i}`, ymd(at));
}
// The graphs: people by day, three weeks up to yesterday.
for (let back = 20; back > 0; back--) db.prepare('INSERT INTO people_days (day, users, anon) VALUES (?, ?, ?)').run(ymd(dayStart(now, back)), 2 + (back * 3) % 5, 4 + (back * 5) % 7);
for (let back = 20; back > 0; back--) for (const [i, site] of ['morning', 'evening', 'talks', 'clips'].entries()) {
  db.prepare('INSERT INTO download_days (day, site_id, people) VALUES (?, ?, ?)').run(ymd(dayStart(now, back)), site, (back * (i + 2)) % (9 - i));
}

// Someone who asked for a link the server couldn't add by itself (see requests.test.mjs).
const email_hash = crypto.createHmac('sha256', fs.readFileSync('/data/account-key')).update('reader@example.com').digest('hex');
db.prepare('INSERT INTO users (id, email_hash, created_at, last_seen) VALUES (?, ?, ?, ?)').run('reader', email_hash, now, now);
db.prepare("INSERT INTO source_requests (id, user_id, input, error, status, created_at) VALUES ('r00000000000a', 'reader', 'https://www.paper.example/podcasts/test-talks/', 'nofeed', 'pending', ?)").run(now);
db.prepare("INSERT INTO source_requests (id, user_id, input, error, status, created_at) VALUES ('r00000000000b', 'reader', 'https://www.paper.example/hills/', 'nofeed', 'pending', ?)").run(now - 1000);
db.prepare("INSERT INTO source_requests (id, user_id, input, error, status, note, created_at, resolved_at) VALUES ('r00000000000c', 'reader', 'https://lakes.example/', 'blocked', 'declined', 'The site asks not to be read by apps.', ?, ?)").run(now - 2000, now);
