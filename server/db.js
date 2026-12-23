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
`);

export const q = {
  hasArticle: db.prepare('SELECT 1 FROM articles WHERE id = ?'),
  insertArticle: db.prepare(`INSERT OR IGNORE INTO articles
    (id, site_id, url, title, byline, excerpt, content, image, lang, word_count, published_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  // `since` is compared to fetched_at so a client never misses an article that
  // was fetched late but carries an older publication date.
  articlesSince: db.prepare(`SELECT id, site_id, url, title, byline, excerpt, content, image, lang,
      word_count, published_at, fetched_at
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
  pruneFailures: db.prepare('DELETE FROM failures WHERE last_at < ?'),
  setStatus: db.prepare(`INSERT INTO site_status (site_id, last_run, last_ok, last_error, added)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET last_run = excluded.last_run,
    last_ok = COALESCE(excluded.last_ok, last_ok), last_error = excluded.last_error, added = excluded.added`),
  allStatus: db.prepare('SELECT * FROM site_status'),
};
