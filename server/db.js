import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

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
`);

// Columns added after the first release (media for video/audio sources).
const have = new Set(db.prepare('PRAGMA table_info(articles)').all().map((c) => c.name));
for (const [col, type] of [['media_url', 'TEXT'], ['media_type', 'TEXT'], ['media_bytes', 'INTEGER'], ['duration', 'INTEGER']]) {
  if (!have.has(col)) db.exec(`ALTER TABLE articles ADD COLUMN ${col} ${type}`);
}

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
  articlesSince: db.prepare(`SELECT id, site_id, url, title, byline, excerpt, content, image, lang,
      word_count, published_at, fetched_at, media_url, media_type, media_bytes, duration
    FROM articles WHERE site_id = ? AND fetched_at > ? ORDER BY fetched_at ASC LIMIT ?`),
  countBySite: db.prepare('SELECT site_id, COUNT(*) AS n, MAX(fetched_at) AS latest FROM articles GROUP BY site_id'),
  putImage: db.prepare(`INSERT INTO images (hash, url, seen_at) VALUES (?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET seen_at = excluded.seen_at`),
  pruneImages: db.prepare('DELETE FROM images WHERE seen_at < ?'),
  getImage: db.prepare('SELECT url FROM images WHERE hash = ?'),
  getFailure: db.prepare('SELECT attempts, last_at FROM failures WHERE url = ?'),
  putFailure: db.prepare(`INSERT INTO failures (url, attempts, last_at) VALUES (?, 1, ?)
    ON CONFLICT(url) DO UPDATE SET attempts = attempts + 1, last_at = excluded.last_at`),
  pruneArticles: db.prepare('DELETE FROM articles WHERE fetched_at < ?'),
  pruneSite: db.prepare('DELETE FROM articles WHERE site_id = ? AND fetched_at < ?'),
  pruneEpisodes: db.prepare(`DELETE FROM articles WHERE site_id = ?1 AND id NOT IN
    (SELECT id FROM articles WHERE site_id = ?1 ORDER BY published_at DESC LIMIT ?2)`),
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
  touchDevice: db.prepare(`INSERT INTO devices (id, first_seen, last_seen) VALUES (?1, ?2, ?2)
    ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen`),
  addDownload: db.prepare(`INSERT OR IGNORE INTO downloads (device, article_id, site_id, at)
    SELECT ?1, id, site_id, ?2 FROM articles WHERE id = ?3`),
  downloadStats: db.prepare(`SELECT site_id, COUNT(*) AS total, SUM(at >= ?1) AS today, SUM(at >= ?2) AS week,
    SUM(at >= ?3) AS month FROM downloads GROUP BY site_id`),
  deviceStats: db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(last_seen >= ?1), 0) AS today,
    COALESCE(SUM(last_seen >= ?2), 0) AS week, COALESCE(SUM(last_seen >= ?3), 0) AS month FROM devices`),
};
