import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { fold, slugify, ymd } from './util.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'offlinepress.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS articles (
    id           TEXT PRIMARY KEY,
    site_id      TEXT NOT NULL,
    url          TEXT NOT NULL,
    title        TEXT NOT NULL,
    byline       TEXT,
    excerpt      TEXT,
    content      TEXT NOT NULL,
    image        TEXT,
    lang         TEXT,
    word_count   INTEGER,
    published_at INTEGER NOT NULL,
    fetched_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_articles_site_fetched ON articles(site_id, fetched_at);
  CREATE TABLE IF NOT EXISTS images (
    hash    TEXT PRIMARY KEY,
    url     TEXT NOT NULL,
    seen_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS failures (
    url       TEXT PRIMARY KEY,
    attempts  INTEGER NOT NULL,
    last_at   INTEGER NOT NULL
  );
  -- What a feed's server last said about it, to ask "anything new since?" (HTTP 304).
  CREATE TABLE IF NOT EXISTS feed_cache (
    url           TEXT PRIMARY KEY,
    etag          TEXT,
    last_modified TEXT
  );
  CREATE TABLE IF NOT EXISTS site_status (
    site_id    TEXT PRIMARY KEY,
    last_run   INTEGER,
    last_ok    INTEGER,
    last_error TEXT,
    added      INTEGER
  );
  -- Usage stats. A device is a random id the app makes; nothing else about it is kept.
  CREATE TABLE IF NOT EXISTS devices (
    id         TEXT PRIMARY KEY,
    first_seen INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
  );
  -- One row per item a device saved, kept after the article itself is pruned.
  CREATE TABLE IF NOT EXISTS downloads (
    device     TEXT NOT NULL,
    article_id TEXT NOT NULL,
    site_id    TEXT NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (device, article_id)
  );
  CREATE INDEX IF NOT EXISTS idx_downloads_site_at ON downloads(site_id, at);
  -- Every episode a podcast feed lists, stored or not, so the app can offer
  -- older ones; item is the feed entry (JSON) needed to download it later.
  CREATE TABLE IF NOT EXISTS episodes (
    id           TEXT PRIMARY KEY,
    site_id      TEXT NOT NULL,
    title        TEXT,
    published_at INTEGER,
    duration     INTEGER,
    bytes        INTEGER,
    item         TEXT NOT NULL,
    seen_at      INTEGER NOT NULL,
    requested_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_episodes_site ON episodes(site_id, published_at);
`);

// Columns added after the first release (media for video/audio sources).
const have = new Set(db.prepare('PRAGMA table_info(articles)').all().map((c) => c.name));
for (const [col, type] of [['media_url', 'TEXT'], ['media_type', 'TEXT'], ['media_bytes', 'INTEGER'], ['duration', 'INTEGER'], ['slug', 'TEXT']]) {
  if (!have.has(col)) db.exec(`ALTER TABLE articles ADD COLUMN ${col} ${type}`);
}
// Title search: the folded title plus its Latin slug, so "λιμνες", "Λίμνες"
// and "limnes" all find "Λίμνες". Rows share the article's rowid.
const ftsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'articles_fts'").get();
db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(text, tokenize = 'unicode61');
  CREATE TRIGGER IF NOT EXISTS articles_fts_delete AFTER DELETE ON articles BEGIN
    DELETE FROM articles_fts WHERE rowid = old.rowid;
  END`);
// The share link's name: <site>-<date>-<title>, e.g. efsyn-2026-12-24-vrazilia-oi-limnes-…
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_slug ON articles(slug);
  CREATE INDEX IF NOT EXISTS idx_articles_noslug ON articles(id) WHERE slug IS NULL`);

export const q = {
  hasArticle: db.prepare('SELECT 1 FROM articles WHERE id = ?'),
  insertArticle: db.prepare(`INSERT OR IGNORE INTO articles
    (id, site_id, url, title, byline, excerpt, content, image, lang, word_count, published_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  // `since` is compared to fetched_at so a client never misses an article that
  // was fetched late but carries an older publication date.
  insertMediaArticle: db.prepare(`INSERT OR IGNORE INTO articles
    (id, site_id, url, title, byline, excerpt, content, image, lang, word_count, published_at, fetched_at,
     media_url, media_type, media_bytes, duration)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  articlesSince: db.prepare(`SELECT id, slug, site_id, url, title, byline, excerpt, content, image, lang,
      word_count, published_at, fetched_at, media_url, media_type, media_bytes, duration
    FROM articles WHERE site_id = ? AND fetched_at > ? ORDER BY fetched_at ASC LIMIT ?`),
  countBySite: db.prepare('SELECT site_id, COUNT(*) AS n, MAX(fetched_at) AS latest FROM articles GROUP BY site_id'),
  putImage: db.prepare(`INSERT INTO images (hash, url, seen_at) VALUES (?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET seen_at = excluded.seen_at`),
  pruneImages: db.prepare('DELETE FROM images WHERE seen_at < ?'),
  getImage: db.prepare('SELECT url FROM images WHERE hash = ?'),
  allImageHashes: db.prepare('SELECT hash FROM images ORDER BY seen_at DESC'),
  // What a sync would bring: sizes, without the articles themselves.
  planArticles: db.prepare(`SELECT image, content, published_at, length(content) + length(coalesce(excerpt, '')) AS len
    FROM articles WHERE site_id = ? AND fetched_at > ? LIMIT 5000`),
  newestEpisodes: db.prepare(`SELECT id, media_url, media_bytes FROM articles
    WHERE site_id = ? AND media_url IS NOT NULL ORDER BY published_at DESC LIMIT ?`),
  textArticles: db.prepare('SELECT id, image, content FROM articles WHERE media_url IS NULL'),
  // fetched_at moves to now so phones get the article again (and update their copy).
  setPictures: db.prepare('UPDATE articles SET image = ?, content = ?, fetched_at = ? WHERE id = ?'),
  getFailure: db.prepare('SELECT attempts, last_at FROM failures WHERE url = ?'),
  putFailure: db.prepare(`INSERT INTO failures (url, attempts, last_at) VALUES (?, 1, ?)
    ON CONFLICT(url) DO UPDATE SET attempts = attempts + 1, last_at = excluded.last_at`),
  pruneArticles: db.prepare('DELETE FROM articles WHERE fetched_at < ?'),
  pruneSite: db.prepare('DELETE FROM articles WHERE site_id = ? AND fetched_at < ?'),
  // Keeps the newest N, and older ones a device asked for since ?3.
  pruneEpisodes: db.prepare(`DELETE FROM articles WHERE site_id = ?1 AND id NOT IN
    (SELECT id FROM articles WHERE site_id = ?1 ORDER BY published_at DESC LIMIT ?2)
    AND id NOT IN (SELECT id FROM episodes WHERE requested_at > ?3)`),
  articleById: db.prepare('SELECT * FROM articles WHERE id = ?'),
  articleBySlug: db.prepare('SELECT * FROM articles WHERE slug = ?'),
  deleteArticle: db.prepare('DELETE FROM articles WHERE id = ?'),
  upsertEpisode: db.prepare(`INSERT INTO episodes (id, site_id, title, published_at, duration, bytes, item, seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title,
    published_at = excluded.published_at, duration = excluded.duration, bytes = excluded.bytes,
    item = excluded.item, seen_at = excluded.seen_at`),
  listEpisodes: db.prepare(`SELECT e.id, e.title, e.published_at, COALESCE(e.duration, a.duration) AS duration,
    COALESCE(e.bytes, a.media_bytes) AS bytes, a.id IS NOT NULL AS stored
    FROM episodes e LEFT JOIN articles a ON a.id = e.id WHERE e.site_id = ? ORDER BY e.published_at DESC`),
  getEpisode: db.prepare('SELECT * FROM episodes WHERE id = ?'),
  requestEpisode: db.prepare('UPDATE episodes SET requested_at = ? WHERE id = ?'),
  // Episodes gone from their feed (or from the catalog), unless stored.
  pruneEpisodeList: db.prepare(`DELETE FROM episodes WHERE (seen_at < ?1 OR site_id NOT IN (SELECT value FROM json_each(?2)))
    AND id NOT IN (SELECT id FROM articles)`),
  pruneRemovedSites: db.prepare('DELETE FROM articles WHERE site_id NOT IN (SELECT value FROM json_each(?))'),
  // Episode thumbnails live as long as their episode, which can be months.
  touchMediaImages: db.prepare(`UPDATE images SET seen_at = ?1 WHERE hash IN
    (SELECT substr(image, 5) FROM articles WHERE media_url IS NOT NULL AND image LIKE 'img/%')`),
  mediaFiles: db.prepare('SELECT media_url FROM articles WHERE media_url IS NOT NULL'),
  markDead: db.prepare(`INSERT INTO failures (url, attempts, last_at) VALUES (?, 99, ?)
    ON CONFLICT(url) DO UPDATE SET attempts = 99, last_at = excluded.last_at`),
  pruneFailures: db.prepare('DELETE FROM failures WHERE last_at < ?'),
  setStatus: db.prepare(`INSERT INTO site_status (site_id, last_run, last_ok, last_error, added)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET last_run = excluded.last_run,
    last_ok = COALESCE(excluded.last_ok, last_ok), last_error = excluded.last_error, added = excluded.added`),
  allStatus: db.prepare('SELECT * FROM site_status'),
  lastRun: db.prepare('SELECT MAX(last_run) AS at FROM site_status WHERE site_id IN (SELECT value FROM json_each(?))'),
  getFeedCache: db.prepare('SELECT etag, last_modified FROM feed_cache WHERE url = ?'),
  putFeedCache: db.prepare(`INSERT INTO feed_cache (url, etag, last_modified) VALUES (?1, ?2, ?3)
    ON CONFLICT(url) DO UPDATE SET etag = ?2, last_modified = ?3`),
  pruneFeedCache: db.prepare('DELETE FROM feed_cache WHERE url NOT IN (SELECT value FROM json_each(?))'),
  touchDevice: db.prepare(`INSERT INTO devices (id, first_seen, last_seen) VALUES (?1, ?2, ?2)
    ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen`),
  addDownload: db.prepare(`INSERT OR IGNORE INTO downloads (device, article_id, site_id, at)
    SELECT ?1, id, site_id, ?2 FROM articles WHERE id = ?3`),
  // Devices that downloaded something from each source (each device once).
  downloadStats: db.prepare(`SELECT site_id, COUNT(DISTINCT device) AS total,
    COUNT(DISTINCT CASE WHEN at >= ?1 THEN device END) AS today, COUNT(DISTINCT CASE WHEN at >= ?2 THEN device END) AS week,
    COUNT(DISTINCT CASE WHEN at >= ?3 THEN device END) AS month FROM downloads GROUP BY site_id`),
  // The same over a group of sources (News, Podcasts, Video): a device counts once for the group.
  groupDeviceStats: db.prepare(`SELECT COUNT(DISTINCT device) AS total,
    COUNT(DISTINCT CASE WHEN at >= ?1 THEN device END) AS today, COUNT(DISTINCT CASE WHEN at >= ?2 THEN device END) AS week,
    COUNT(DISTINCT CASE WHEN at >= ?3 THEN device END) AS month FROM downloads
    WHERE site_id IN (SELECT value FROM json_each(?4))`),
  deviceStats: db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(last_seen >= ?1), 0) AS today,
    COALESCE(SUM(last_seen >= ?2), 0) AS week, COALESCE(SUM(last_seen >= ?3), 0) AS month FROM devices`),
};

const noSlug = db.prepare('SELECT rowid, id, site_id, title, published_at FROM articles WHERE slug IS NULL');
const indexTitle = db.prepare('INSERT OR REPLACE INTO articles_fts (rowid, text) VALUES (?, ?)');
const slugTaken = db.prepare('SELECT 1 FROM articles WHERE slug = ?');
const setSlug = db.prepare('UPDATE articles SET slug = ? WHERE id = ?');

/** Give every article without one its slug (and put its title in the search index); a second article with the same name on the same day gets -2, -3, … */
export function fillSlugs() {
  let n = 0;
  const rows = noSlug.all();
  if (!rows.length) return 0;
  db.exec('BEGIN'); // one write for all of them, not one per article
  try {
  for (const r of rows) {
    const base = `${r.site_id}-${ymd(r.published_at)}-${slugify(r.title) || r.id.slice(0, 8)}`;
    let slug = base;
    for (let i = 2; slugTaken.get(slug); i++) slug = `${base}-${i}`;
    setSlug.run(slug, r.id);
    indexTitle.run(r.rowid, `${fold(r.title)} ${slug.slice(r.site_id.length + 12).replaceAll('-', ' ')}`);
    n++;
  }
  db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

// A database from before search: index the titles of the articles it has.
if (ftsNew) {
  const all = db.prepare('SELECT rowid, site_id, title, slug FROM articles WHERE slug IS NOT NULL').all();
  db.exec('BEGIN');
  for (const r of all) indexTitle.run(r.rowid, `${fold(r.title)} ${r.slug.slice(r.site_id.length + 12).replaceAll('-', ' ')}`);
  db.exec('COMMIT');
}

const searchTitles = db.prepare(`SELECT a.id, a.slug, a.site_id, a.title, a.excerpt, a.image, a.published_at, a.media_type, a.duration
  FROM articles_fts f JOIN articles a ON a.rowid = f.rowid
  WHERE articles_fts MATCH ? ORDER BY a.published_at DESC LIMIT ?`);

/** Articles whose title has every word of `text` (each word also as the start of a longer one), newest first. */
export function searchArticles(text, limit = 50) {
  const words = fold(text).match(/[\p{L}\p{N}]+/gu) || [];
  if (!words.length) return [];
  return searchTitles.all(words.slice(0, 8).map((w) => `"${w}"*`).join(' '), limit);
}
