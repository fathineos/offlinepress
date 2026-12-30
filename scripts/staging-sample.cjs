// Cut a copy of the live database down to a few sources, for staging. Runs in
// the app's image on the staging volume (see scripts/staging.sh):
//   node staging-sample.cjs /data/offlinepress.db [id,id,…]
// Without a list: of each kind (news, podcast, video) the default with the most articles.
// Prints, one per line, "media <file>" and "image <hash>" for the files those
// sources use, so they can be copied over from the live server.
const { DatabaseSync } = require('node:sqlite');

const [file, list = ''] = process.argv.slice(2);
const d = new DatabaseSync(file);
let keep = list.split(',').map((s) => s.trim()).filter(Boolean);
if (!keep.length) {
  const best = {};
  for (const r of d.prepare(`SELECT id, site, (SELECT count(*) FROM articles WHERE site_id = c.id) n
    FROM custom_sources c WHERE shared = 1 ORDER BY n DESC`).all()) best[JSON.parse(r.site).type || 'news'] ??= r.id;
  keep = Object.values(best);
}
const ids = JSON.stringify(keep);
const inKeep = (col) => `${col} IN (SELECT value FROM json_each('${ids.replace(/'/g, "''")}'))`;

d.exec('BEGIN');
const gone = {
  articles: d.prepare(`DELETE FROM articles WHERE NOT ${inKeep('site_id')}`).run().changes,
  episodes: d.prepare(`DELETE FROM episodes WHERE NOT ${inKeep('site_id')}`).run().changes,
  site_status: d.prepare(`DELETE FROM site_status WHERE NOT ${inKeep('site_id')}`).run().changes,
  // Stats start empty: phones that use staging register here on their own.
  devices: d.prepare('DELETE FROM devices').run().changes,
};
// Downloads and votes too (which tables there are depends on the version that ran on the live data).
for (const t of ['downloads', 'source_downloads', 'votes']) if (d.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(t)) d.exec(`DELETE FROM ${t}`);
// And accounts: live's people and their sign-ins don't carry over (beta signs in on its own).
for (const t of ['logins', 'sessions', 'users', 'user_sources', 'source_imports', 'source_requests']) if (d.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(t)) d.exec(`DELETE FROM ${t}`);
// Of the sources, only the kept defaults.
d.exec(`DELETE FROM custom_sources WHERE shared = 0 OR NOT ${inKeep('id')}`);

// Pictures the kept articles use (lead image and inline), by hash; drop the rest.
const hashes = new Set();
for (const r of d.prepare('SELECT image, content FROM articles').iterate()) {
  for (const m of `${r.image || ''} ${r.content || ''}`.matchAll(/img\/([a-f0-9]{24})/g)) hashes.add(m[1]);
}
const imgs = d.prepare('SELECT hash FROM images').all().map((r) => r.hash);
const del = d.prepare('DELETE FROM images WHERE hash = ?');
let imagesGone = 0;
for (const h of imgs) if (!hashes.has(h)) imagesGone += del.run(h).changes;
d.exec('COMMIT');
d.exec('VACUUM');

const media = d.prepare('SELECT media_url FROM articles WHERE media_url IS NOT NULL').all().map((r) => r.media_url.split('/').pop());
for (const m of media) console.log(`media ${m}`);
for (const h of hashes) console.log(`image ${h}`);
console.error(`kept ${keep.join(', ')}: removed ${gone.articles} articles, ${gone.episodes} listed episodes, ${imagesGone} pictures, ${gone.devices} devices; ${media.length} media files and ${hashes.size} pictures to copy`);
