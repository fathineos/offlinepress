import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import zlib from 'node:zlib';
import { fold, slugify, ymd } from './util.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'offlinepress.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL; -- safe with WAL: a power cut loses at most the last writes, never the database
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
    added      INTEGER,
    added_total INTEGER NOT NULL DEFAULT 0
  );
  -- Usage stats. A device is a random id the app makes; nothing else about it is kept.
  CREATE TABLE IF NOT EXISTS devices (
    id         TEXT PRIMARY KEY,
    first_seen INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
  );
  -- Who downloads from each source: the last day each device saved something of it
  -- (in Greek time, 2026-12-28).
  CREATE TABLE IF NOT EXISTS source_downloads (
    site_id TEXT NOT NULL,
    device  TEXT NOT NULL,
    day     TEXT NOT NULL,
    PRIMARY KEY (site_id, device)
  ) WITHOUT ROWID;
  -- How many people downloaded from each source, by day (Greek time), for the admin's graph:
  -- only the number, 90 days.
  CREATE TABLE IF NOT EXISTS download_days (
    day     TEXT NOT NULL,
    site_id TEXT NOT NULL,
    people  INTEGER NOT NULL,
    PRIMARY KEY (day, site_id)
  ) WITHOUT ROWID;
  -- How many people synced, by day (Greek time): accounts, and devices not signed in. 90 days.
  CREATE TABLE IF NOT EXISTS people_days (
    day   TEXT PRIMARY KEY,
    users INTEGER NOT NULL,
    anon  INTEGER NOT NULL
  ) WITHOUT ROWID;
  -- Requests by day (Greek time) and kind, in a sync or not (traffic.js): how many, how many a
  -- limit would have refused, how many from bots and scripts, and the most from one address.
  CREATE TABLE IF NOT EXISTS traffic (
    day      TEXT NOT NULL,
    kind     TEXT NOT NULL,
    sync     INTEGER NOT NULL,
    requests INTEGER NOT NULL,
    over     INTEGER NOT NULL,
    bots     INTEGER NOT NULL,
    peak     INTEGER NOT NULL,
    PRIMARY KEY (day, kind, sync)
  ) WITHOUT ROWID;
  -- "Should more people read this?": one vote per voter and article, 1 or -1. The voter
  -- (in device) is 'user:<account>', shared by all its devices, or a device not signed in.
  -- 0: an account's vote taken back, kept so its other devices hear of it.
  CREATE TABLE IF NOT EXISTS votes (
    device     TEXT NOT NULL,
    article_id TEXT NOT NULL,
    site_id    TEXT NOT NULL,
    vote       INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (device, article_id)
  );
  CREATE INDEX IF NOT EXISTS idx_votes_article ON votes(article_id);
  -- What was read: by an account, for its other devices too, or by a device not signed in
  -- (user_id 'device:<id>'), its account's once it signs in. Counted in the admin area. read 0: marked unread again, kept so they
  -- hear of it. at: when they did it (the latest wins); changed: when the server heard, which
  -- is what a device asks from. Gone after the longest time an app keeps articles (pruneReads).
  CREATE TABLE IF NOT EXISTS reads (
    user_id    TEXT NOT NULL,
    article_id TEXT NOT NULL,
    read       INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    changed    INTEGER NOT NULL,
    site_id    TEXT, -- kept here: old episodes are deleted before their reads are
    PRIMARY KEY (user_id, article_id)
  ) WITHOUT ROWID;
  -- What an account starred, for its other devices and to restore; the columns as in reads. Kept until unstarred.
  CREATE TABLE IF NOT EXISTS stars (
    user_id    TEXT NOT NULL,
    article_id TEXT NOT NULL,
    starred    INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    changed    INTEGER NOT NULL,
    site_id    TEXT NOT NULL,
    PRIMARY KEY (user_id, article_id)
  ) WITHOUT ROWID;
  -- The sources each signed-in device has on, to restore on another. sites: JSON; at: when they last changed;
  -- seen: when the device last said so (gone a year after). kind: 'web' or 'android'.
  CREATE TABLE IF NOT EXISTS device_sources (
    user_id TEXT NOT NULL,
    device  TEXT NOT NULL,
    kind    TEXT NOT NULL,
    sites   TEXT NOT NULL,
    at      INTEGER NOT NULL,
    seen    INTEGER NOT NULL,
    PRIMARY KEY (user_id, device)
  ) WITHOUT ROWID;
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
  -- The sources: the defaults (shared), and those people added (signed in), one per
  -- feed however many people added it, offered only to those who did.
  CREATE TABLE IF NOT EXISTS custom_sources (
    id         TEXT PRIMARY KEY,
    feed       TEXT NOT NULL UNIQUE,
    site       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_sources (
    user_id   TEXT NOT NULL,
    source_id TEXT NOT NULL,
    added_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, source_id)
  );
  -- Links the server couldn't add by itself, waiting for the admin: they find the
  -- feed (by hand, or with their Claude) and add it for that person, or decline.
  -- status: pending, added (source_id), declined (note), dismissed (declined, and off the person's list), cancelled (by the person).
  CREATE TABLE IF NOT EXISTS source_requests (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    input       TEXT NOT NULL,
    error       TEXT NOT NULL,
    detail      TEXT,
    status      TEXT NOT NULL DEFAULT 'pending',
    source_id   TEXT,
    note        TEXT,
    created_at  INTEGER NOT NULL,
    resolved_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_source_requests ON source_requests(status, created_at);
  -- Limited-access articles (the site blocks its pages): the one plain try at the
  -- whole article, made when someone opens it. ok 1: it's in articles now.
  -- What the server did for each source, for the admin area: runs, downloads
  -- (size, time), failures. ok: 1 done, 0 failed, NULL just noted. why: run,
  -- import (its first fetch) or request (a device asked for an older one). LOG_DAYS.
  CREATE TABLE IF NOT EXISTS source_log (
    site_id TEXT NOT NULL,
    at      INTEGER NOT NULL,
    ok      INTEGER,
    why     TEXT,
    event   TEXT NOT NULL,  -- run, run-failed, downloaded, download-failed, skipped, … (the app words them)
    title   TEXT,           -- the article, episode or video
    detail  TEXT,           -- why it failed, or a number (articles a run brought)
    bytes   INTEGER,
    seconds INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_source_log ON source_log(site_id, at);
  CREATE TABLE IF NOT EXISTS full_tries (
    id     TEXT PRIMARY KEY,
    at     INTEGER NOT NULL,
    ok     INTEGER NOT NULL,
    detail TEXT
  );
  -- Every try at adding one, and why it failed (for the admin area).
  CREATE TABLE IF NOT EXISTS source_imports (
    at        INTEGER NOT NULL,
    user_id   TEXT,
    input     TEXT NOT NULL,
    source_id TEXT,
    error     TEXT,
    detail    TEXT
  );
`);

// Columns added after the first release (media for video/audio sources).
const have = new Set(db.prepare('PRAGMA table_info(articles)').all().map((c) => c.name));
for (const [col, type] of [['media_url', 'TEXT'], ['media_type', 'TEXT'], ['media_bytes', 'INTEGER'], ['duration', 'INTEGER'], ['slug', 'TEXT'],
  // Archived (past retention): the text is brotli in content_z, content is ''.
  ['archived', 'INTEGER NOT NULL DEFAULT 0'], ['content_z', 'BLOB']]) {
  if (!have.has(col)) db.exec(`ALTER TABLE articles ADD COLUMN ${col} ${type}`);
}
if (!db.prepare('PRAGMA table_info(reads)').all().some((c) => c.name === 'site_id')) {
  db.exec('ALTER TABLE reads ADD COLUMN site_id TEXT; UPDATE reads SET site_id = (SELECT site_id FROM articles WHERE id = article_id)');
}
// Pictures of archived articles: kept in low quality until keep_low_until;
// demoted once the high and medium versions are deleted.
const haveImg = new Set(db.prepare('PRAGMA table_info(images)').all().map((c) => c.name));
for (const [col, type] of [['keep_low_until', 'INTEGER'], ['demoted', 'INTEGER']]) {
  if (!haveImg.has(col)) db.exec(`ALTER TABLE images ADD COLUMN ${col} ${type}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_articles_archive ON articles(archived, fetched_at)');
// Counts by source (the list of sources), and the media files in use.
db.exec('CREATE INDEX IF NOT EXISTS idx_articles_count ON articles(archived, site_id, fetched_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_articles_media ON articles(media_url) WHERE media_url IS NOT NULL');
// Articles a source ever brought (the admin's Sources tab): old ones are deleted,
// so it's counted as they come. Started from what's on record: those stored, and
// the ones phones downloaded since (kept after the article goes).
const haveStatus = new Set(db.prepare('PRAGMA table_info(site_status)').all().map((c) => c.name));
if (!haveStatus.has('added_total')) {
  db.exec(`ALTER TABLE site_status ADD COLUMN added_total INTEGER NOT NULL DEFAULT 0;
    UPDATE site_status SET added_total = (SELECT count(*) FROM
      (SELECT id FROM articles WHERE site_id = site_status.site_id UNION SELECT article_id FROM downloads WHERE site_id = site_status.site_id))`);
}
// Once: from when every downloaded item had a row of its own (after the count above, which reads them).
if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'downloads'").get()) {
  db.exec('BEGIN');
  try {
    const put = db.prepare(`INSERT INTO source_downloads (site_id, device, day) VALUES (?, ?, ?)
      ON CONFLICT(site_id, device) DO UPDATE SET day = max(day, excluded.day)`);
    for (const r of db.prepare('SELECT site_id, device, max(at) AS at FROM downloads GROUP BY site_id, device').all()) put.run(r.site_id, r.device, ymd(r.at));
    db.exec('DROP TABLE downloads; COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// The defaults (offered to everyone, in nobody's own list: from sources.json, or made
// one by the admin), and sources folded into a default with the same feed
// (old id -> new, so phones switch their choice over).
if (!new Set(db.prepare('PRAGMA table_info(custom_sources)').all().map((c) => c.name)).has('shared')) {
  db.exec('ALTER TABLE custom_sources ADD COLUMN shared INTEGER NOT NULL DEFAULT 0');
}
// Sites whose permission the admin noted to read them with a real browser (server/browser.js).
db.exec(`CREATE TABLE IF NOT EXISTS browser_permits (
  host TEXT PRIMARY KEY,
  at   INTEGER NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS source_moves (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL,
  at     INTEGER NOT NULL
)`);
// The account a device was signed in to when last seen (NULL: not signed in), so
// stats count a person once however many devices they use.
if (!new Set(db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name)).has('user_id')) {
  db.exec('ALTER TABLE devices ADD COLUMN user_id TEXT');
}
// Once: votes of signed-in devices from before accounts had their own: the latest per account.
if (db.prepare('PRAGMA user_version').get().user_version < 1) db.exec(`BEGIN;
  INSERT INTO votes (device, article_id, site_id, vote, at)
    SELECT 'user:' || v.user_id, d.article_id, d.site_id, d.vote, d.at FROM votes d JOIN devices v ON v.id = d.device
    WHERE v.user_id IS NOT NULL ORDER BY d.at
    ON CONFLICT(device, article_id) DO UPDATE SET vote = excluded.vote, at = excluded.at WHERE excluded.at > votes.at;
  DELETE FROM votes WHERE device IN (SELECT id FROM devices WHERE user_id IS NOT NULL);
  PRAGMA user_version = 1;
COMMIT`);
/**
 * A search index: only the index (content=''), as a match gives the row and the rest is
 * read from its own table. One from before that kept the text too: copied over without it.
 */
function searchIndex(name, table) {
  const old = db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name);
  const create = (as) => `CREATE VIRTUAL TABLE ${as} USING fts5(text, tokenize = 'unicode61', content = '', contentless_delete = 1)`;
  if (!old) db.exec(create(name));
  else if (!old.sql.includes('contentless_delete')) {
    db.exec('BEGIN');
    try {
      db.exec(`DROP TRIGGER IF EXISTS ${name}_delete;
        ${create(`${name}_new`)};
        INSERT INTO ${name}_new (rowid, text) SELECT rowid, text FROM ${name};
        DROP TABLE ${name};
        ALTER TABLE ${name}_new RENAME TO ${name};
        COMMIT`);
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${name}_delete AFTER DELETE ON ${table} BEGIN
    DELETE FROM ${name} WHERE rowid = old.rowid;
  END`);
  return !old; // new: to be filled
}
// Title search: the folded title plus its Latin slug, so "λιμνες", "Λίμνες"
// and "limnes" all find "Λίμνες". Rows share the article's rowid.
const ftsNew = searchIndex('articles_fts', 'articles');
// The share link's name: <site>-<date>-<title>, e.g. mysite-2026-12-24-the-title-…
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_slug ON articles(slug);
  CREATE INDEX IF NOT EXISTS idx_articles_noslug ON articles(id) WHERE slug IS NULL`);

// Who a download counts for: the account its device is signed in to, once however many
// devices it's on, or the device itself when it isn't signed in.
const PERSON = "COALESCE('user:' || v.user_id, d.device)";
const PEOPLE_COUNTS = `COUNT(DISTINCT ${PERSON}) AS total, COUNT(DISTINCT ${PERSON}) FILTER (WHERE d.day >= ?1) AS today,
    COUNT(DISTINCT ${PERSON}) FILTER (WHERE d.day >= ?2) AS week, COUNT(DISTINCT ${PERSON}) FILTER (WHERE d.day >= ?3) AS month
    FROM source_downloads d LEFT JOIN devices v ON v.id = d.device`;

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
    FROM articles WHERE site_id = ? AND fetched_at > ? AND archived = 0 ORDER BY fetched_at ASC LIMIT ?`),
  countBySite: db.prepare('SELECT site_id, COUNT(*) AS n, MAX(fetched_at) AS latest FROM articles WHERE archived = 0 GROUP BY site_id'),
  // Episodes a podcast's feed lists (downloadable on request), per show.
  listedBySite: db.prepare('SELECT site_id, COUNT(*) AS n FROM episodes GROUP BY site_id'),
  // A picture used again by a new article is whole again (demoted ones are made anew).
  putImage: db.prepare(`INSERT INTO images (hash, url, seen_at) VALUES (?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET seen_at = excluded.seen_at, demoted = NULL`),
  // ?1: no live article uses it since; ?2: now (archived ones keep theirs until keep_low_until).
  imagesToDrop: db.prepare('SELECT hash FROM images WHERE seen_at < ?1 AND coalesce(keep_low_until, 0) < ?2'),
  pruneImages: db.prepare('DELETE FROM images WHERE seen_at < ?1 AND coalesce(keep_low_until, 0) < ?2'),
  imagesToDemote: db.prepare('SELECT hash FROM images WHERE seen_at < ?1 AND keep_low_until >= ?2 AND demoted IS NULL'),
  setDemoted: db.prepare('UPDATE images SET demoted = 1 WHERE hash = ?'),
  keepLow: db.prepare('UPDATE images SET keep_low_until = max(coalesce(keep_low_until, 0), ?) WHERE hash = ?'),
  getImage: db.prepare('SELECT url, demoted FROM images WHERE hash = ?'),
  allImageHashes: db.prepare('SELECT hash FROM images WHERE demoted IS NULL ORDER BY seen_at DESC'),
  // What a sync would bring: sizes, without the articles themselves.
  planArticles: db.prepare(`SELECT image, content, published_at, length(content) + length(coalesce(excerpt, '')) AS len
    FROM articles WHERE site_id = ? AND fetched_at > ? AND archived = 0 LIMIT 5000`),
  newestEpisodes: db.prepare(`SELECT id, media_url, media_bytes FROM articles
    WHERE site_id = ? AND media_url IS NOT NULL ORDER BY published_at DESC LIMIT ?`),
  textArticles: db.prepare('SELECT id, image, content FROM articles WHERE media_url IS NULL AND archived = 0'),
  toArchive: db.prepare(`SELECT id, image, content, fetched_at FROM articles
    WHERE site_id = ? AND archived = 0 AND media_url IS NULL AND fetched_at < ?`),
  archiveOne: db.prepare("UPDATE articles SET archived = 1, content_z = ?, content = '' WHERE id = ?"),
  pruneArchive: db.prepare('DELETE FROM articles WHERE archived = 1 AND fetched_at < ? AND id NOT IN (SELECT article_id FROM stars WHERE starred = 1)'),
  // fetched_at moves to now so phones get the article again (and update their copy).
  setPictures: db.prepare('UPDATE articles SET image = ?, content = ?, fetched_at = ? WHERE id = ?'),
  getFailure: db.prepare('SELECT attempts, last_at FROM failures WHERE url = ?'),
  putFailure: db.prepare(`INSERT INTO failures (url, attempts, last_at) VALUES (?, 1, ?)
    ON CONFLICT(url) DO UPDATE SET attempts = attempts + 1, last_at = excluded.last_at`),
  pruneArticles: db.prepare('DELETE FROM articles WHERE fetched_at < ?'),
  // Keeps the newest N, and older ones a device asked for since ?3.
  pruneEpisodes: db.prepare(`DELETE FROM articles WHERE site_id = ?1 AND id NOT IN
    (SELECT id FROM articles WHERE site_id = ?1 ORDER BY published_at DESC LIMIT ?2)
    AND id NOT IN (SELECT id FROM episodes WHERE requested_at > ?3)`),
  articleById: db.prepare('SELECT * FROM articles WHERE id = ?'),
  fullTry: db.prepare('SELECT * FROM full_tries WHERE id = ?'),
  putFullTry: db.prepare('INSERT OR REPLACE INTO full_tries (id, at, ok, detail) VALUES (?, ?, ?, ?)'),
  // A site's blocked tries, forgotten (permitted a browser now: they may be tried again).
  dropBlockedTries: db.prepare('DELETE FROM full_tries WHERE ok = 0 AND id IN (SELECT id FROM articles WHERE site_id = ?)'),
  setFull: db.prepare('UPDATE articles SET content = ?, excerpt = ?, byline = coalesce(byline, ?), image = coalesce(image, ?), word_count = ? WHERE id = ? AND archived = 0'),
  articleBySlug: db.prepare('SELECT * FROM articles WHERE slug = ?'),
  deleteArticle: db.prepare('DELETE FROM articles WHERE id = ?'),
  // A source nobody has any more (one people added), and everything kept for it.
  siteArticles: db.prepare('SELECT id, image, content, content_z, archived, media_url FROM articles WHERE site_id = ?'),
  siteEpisodeIds: db.prepare('SELECT id FROM episodes WHERE site_id = ?'),
  otherLiveArticles: db.prepare('SELECT image, content FROM articles WHERE archived = 0 AND site_id <> ?'),
  putLog: db.prepare('INSERT INTO source_log (site_id, at, ok, why, event, title, detail, bytes, seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  siteLog: db.prepare('SELECT at, ok, why, event, title, detail, bytes, seconds FROM source_log WHERE site_id = ? ORDER BY at DESC, rowid DESC LIMIT ?'),
  pruneLog: db.prepare('DELETE FROM source_log WHERE at < ?'),
  dropSiteLog: db.prepare('DELETE FROM source_log WHERE site_id = ?'),
  dropSiteFullTries: db.prepare('DELETE FROM full_tries WHERE id IN (SELECT id FROM articles WHERE site_id = ?)'),
  dropSiteReads: db.prepare('DELETE FROM reads WHERE site_id = ?'),
  dropSiteStars: db.prepare('DELETE FROM stars WHERE site_id = ?'),
  dropSiteArticles: db.prepare('DELETE FROM articles WHERE site_id = ?'),
  dropSiteEpisodes: db.prepare('DELETE FROM episodes WHERE site_id = ?'),
  dropSiteStatus: db.prepare('DELETE FROM site_status WHERE site_id = ?'),
  dropSiteDownloads: db.prepare('DELETE FROM source_downloads WHERE site_id = ?'),
  dropSiteDownloadDays: db.prepare('DELETE FROM download_days WHERE site_id = ?'),
  dropSiteVotes: db.prepare('DELETE FROM votes WHERE site_id = ?'),
  dropFeedCache: db.prepare('DELETE FROM feed_cache WHERE url = ?'),
  deleteImage: db.prepare('DELETE FROM images WHERE hash = ?'),
  upsertEpisode: db.prepare(`INSERT INTO episodes (id, site_id, title, published_at, duration, bytes, item, seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title,
    published_at = excluded.published_at, duration = excluded.duration, bytes = excluded.bytes,
    item = excluded.item, seen_at = excluded.seen_at`),
  // Undated ones (a playlist's older videos) last, in the order the playlist gives them.
  listEpisodes: db.prepare(`SELECT e.id, e.title, COALESCE(e.published_at, a.published_at) AS published_at,
    COALESCE(e.duration, a.duration) AS duration, COALESCE(e.bytes, a.media_bytes) AS bytes, a.id IS NOT NULL AS stored
    FROM episodes e LEFT JOIN articles a ON a.id = e.id WHERE e.site_id = ?
    ORDER BY COALESCE(e.published_at, a.published_at) IS NULL, COALESCE(e.published_at, a.published_at) DESC, e.rowid`),
  getEpisode: db.prepare('SELECT * FROM episodes WHERE id = ?'),
  requestEpisode: db.prepare('UPDATE episodes SET requested_at = ? WHERE id = ?'),
  // Episodes gone from their feed (or from the catalog), unless stored.
  pruneEpisodeList: db.prepare(`DELETE FROM episodes WHERE (seen_at < ?1 OR site_id NOT IN (SELECT value FROM json_each(?2)))
    AND id NOT IN (SELECT id FROM articles)`),
  pruneRemovedSites: db.prepare('DELETE FROM articles WHERE site_id NOT IN (SELECT value FROM json_each(?))'),
  // Pictures of every article still syncing (news and shows) are in use: pruning goes by this, not by age.
  // A part at a time, after row ?.
  liveArticles: db.prepare('SELECT rowid AS n, image, content FROM articles WHERE rowid > ? AND archived = 0 ORDER BY rowid LIMIT 200'),
  touchImage: db.prepare('UPDATE images SET seen_at = ? WHERE hash = ?'),
  mediaFiles: db.prepare('SELECT media_url FROM articles WHERE media_url IS NOT NULL'),
  markDead: db.prepare(`INSERT INTO failures (url, attempts, last_at) VALUES (?, 99, ?)
    ON CONFLICT(url) DO UPDATE SET attempts = 99, last_at = excluded.last_at`),
  pruneFailures: db.prepare('DELETE FROM failures WHERE last_at < ?'),
  setStatus: db.prepare(`INSERT INTO site_status (site_id, last_run, last_ok, last_error, added)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET last_run = excluded.last_run,
    last_ok = COALESCE(excluded.last_ok, last_ok), last_error = excluded.last_error, added = excluded.added`),
  allStatus: db.prepare('SELECT * FROM site_status'),
  countAdded: db.prepare('UPDATE site_status SET added_total = added_total + ? WHERE site_id = ?'),
  lastRun: db.prepare('SELECT MIN(last_run) AS at FROM site_status WHERE site_id IN (SELECT value FROM json_each(?))'),
  getFeedCache: db.prepare('SELECT etag, last_modified FROM feed_cache WHERE url = ?'),
  putFeedCache: db.prepare(`INSERT INTO feed_cache (url, etag, last_modified) VALUES (?1, ?2, ?3)
    ON CONFLICT(url) DO UPDATE SET etag = ?2, last_modified = ?3`),
  pruneFeedCache: db.prepare('DELETE FROM feed_cache WHERE url NOT IN (SELECT value FROM json_each(?))'),
  touchDevice: db.prepare(`INSERT INTO devices (id, first_seen, last_seen, user_id) VALUES (?1, ?2, ?2, ?3)
    ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, user_id = excluded.user_id`),
  addDownload: db.prepare(`INSERT INTO source_downloads (site_id, device, day)
    SELECT site_id, ?1, ?2 FROM articles WHERE id = ?3
    ON CONFLICT(site_id, device) DO UPDATE SET day = excluded.day WHERE excluded.day > day`), // one write a day
  // Today's people per source, from the table above (it has everyone whose last day is today).
  // Never lowered: two devices may turn out to be one person's.
  countDownloadDay: db.prepare(`INSERT INTO download_days (day, site_id, people)
    SELECT d.day, d.site_id, COUNT(DISTINCT ${PERSON}) FROM source_downloads d LEFT JOIN devices v ON v.id = d.device
    WHERE d.day = ? GROUP BY d.site_id
    ON CONFLICT(day, site_id) DO UPDATE SET people = max(people, excluded.people)`),
  // ?1: today, ?2: when it began. Counted anew each time: a device may sign in during the day.
  countPeopleDay: db.prepare(`INSERT INTO people_days (day, users, anon)
    SELECT ?1, COUNT(DISTINCT user_id), COUNT(*) FILTER (WHERE user_id IS NULL) FROM devices WHERE last_seen >= ?2
    ON CONFLICT(day) DO UPDATE SET users = excluded.users, anon = excluded.anon`),
  prunePeopleDays: db.prepare('DELETE FROM people_days WHERE day < ?'),
  peopleDays: db.prepare('SELECT day, users, anon FROM people_days WHERE day >= ? ORDER BY day'),
  pruneDownloadDays: db.prepare('DELETE FROM download_days WHERE day < ?'),
  downloadDays: db.prepare('SELECT day, site_id, people FROM download_days WHERE day >= ? ORDER BY day'),
  addTraffic: db.prepare(`INSERT INTO traffic (day, kind, sync, requests, over, bots, peak) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, kind, sync) DO UPDATE SET requests = requests + excluded.requests, over = over + excluded.over,
    bots = bots + excluded.bots, peak = max(peak, excluded.peak)`),
  pruneTraffic: db.prepare('DELETE FROM traffic WHERE day < ?'),
  trafficSums: db.prepare(`SELECT
    SUM(requests) FILTER (WHERE day >= ?1) AS all_today, SUM(requests) FILTER (WHERE day >= ?2) AS all_week, SUM(requests) FILTER (WHERE day >= ?3) AS all_month,
    SUM(bots) FILTER (WHERE day >= ?1) AS bots_today, SUM(bots) FILTER (WHERE day >= ?2) AS bots_week, SUM(bots) FILTER (WHERE day >= ?3) AS bots_month,
    SUM(requests) FILTER (WHERE day >= ?1 AND sync = 1) AS sync_today, SUM(requests) FILTER (WHERE day >= ?2 AND sync = 1) AS sync_week, SUM(requests) FILTER (WHERE day >= ?3 AND sync = 1) AS sync_month,
    SUM(over) FILTER (WHERE day >= ?1 AND sync = 1) AS sync_over_today, SUM(over) FILTER (WHERE day >= ?2 AND sync = 1) AS sync_over_week, SUM(over) FILTER (WHERE day >= ?3 AND sync = 1) AS sync_over_month FROM traffic`),
  // Outside syncs, by kind, since a day.
  trafficKinds: db.prepare('SELECT kind, max(peak) AS peak, sum(over) AS over FROM traffic WHERE sync = 0 AND day >= ? GROUP BY kind'),
  setVote: db.prepare(`INSERT INTO votes (device, article_id, site_id, vote, at)
    SELECT ?1, id, site_id, ?3, ?4 FROM articles WHERE id = ?2
    ON CONFLICT(device, article_id) DO UPDATE SET vote = excluded.vote, at = excluded.at
    WHERE excluded.at >= votes.at AND excluded.vote <> votes.vote`), // an older one, sent late, doesn't win
  // ?1 account, ?2 article, ?3 read, ?4 when, ?5 now. An older one, sent late, doesn't win.
  setRead: db.prepare(`INSERT INTO reads (user_id, article_id, read, at, changed, site_id) SELECT ?1, id, ?3, ?4, ?5, site_id FROM articles WHERE id = ?2
    ON CONFLICT(user_id, article_id) DO UPDATE SET changed = CASE WHEN read <> excluded.read THEN excluded.changed ELSE changed END,
      read = excluded.read, at = excluded.at WHERE excluded.at >= reads.at`),
  // Signed in: what the device read before is the account's now (?1 the device's, ?2 the account's, ?3 now); the latest wins.
  claimReads: db.prepare(`INSERT INTO reads (user_id, article_id, read, at, changed, site_id) SELECT ?2, article_id, read, at, ?3, site_id FROM reads WHERE user_id = ?1
    ON CONFLICT(user_id, article_id) DO UPDATE SET changed = CASE WHEN read <> excluded.read THEN excluded.changed ELSE changed END,
      read = excluded.read, at = excluded.at WHERE excluded.at >= reads.at`),
  // Where the account's is the later one and says otherwise: the device hears.
  claimLost: db.prepare('SELECT a.article_id AS id, a.read FROM reads d JOIN reads a ON a.user_id = ?2 AND a.article_id = d.article_id WHERE d.user_id = ?1 AND a.at > d.at AND a.read <> d.read'),
  dropReader: db.prepare('DELETE FROM reads WHERE user_id = ?'),
  // How many were read, and by how many people, since today, 7 and 30 days ago. They are kept no longer.
  readStats: db.prepare(`SELECT ${['today', 'week', 'month'].map((p, i) => `COUNT(*) FILTER (WHERE at >= ?${i + 1}) AS ${p}, COUNT(DISTINCT user_id) FILTER (WHERE at >= ?${i + 1}) AS ${p}_people`).join(', ')} FROM reads WHERE read = 1`),
  // The same by source and by the hour: a day in Greece starts on a whole one.
  readHours: db.prepare('SELECT site_id, at / 3600000 AS hour, COUNT(*) AS n FROM reads WHERE read = 1 AND at >= ? GROUP BY site_id, hour'),
  readOf: db.prepare('SELECT read FROM reads WHERE user_id = ? AND article_id = ?'),
  readsSince: db.prepare('SELECT article_id AS id, read FROM reads WHERE user_id = ?1 AND changed >= ?2 AND (?2 > 0 OR read = 1)'),
  // As setRead; an episode the server only lists can be starred too.
  setStar: db.prepare(`INSERT INTO stars (user_id, article_id, starred, at, changed, site_id)
    SELECT ?1, id, ?3, ?4, ?5, site_id FROM (SELECT id, site_id FROM articles WHERE id = ?2 UNION SELECT id, site_id FROM episodes WHERE id = ?2) WHERE true LIMIT 1
    ON CONFLICT(user_id, article_id) DO UPDATE SET changed = CASE WHEN starred <> excluded.starred THEN excluded.changed ELSE changed END,
      starred = excluded.starred, at = excluded.at WHERE excluded.at >= stars.at`),
  setSources: db.prepare(`INSERT INTO device_sources (user_id, device, kind, sites, at, seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
    ON CONFLICT(user_id, device) DO UPDATE SET at = CASE WHEN sites <> excluded.sites THEN excluded.at ELSE at END,
      kind = excluded.kind, sites = excluded.sites, seen = excluded.seen`),
  sourcesOf: db.prepare('SELECT kind, sites, at FROM device_sources WHERE user_id = ? AND device <> ? ORDER BY at DESC LIMIT 20'),
  pruneSources: db.prepare('DELETE FROM device_sources WHERE seen < ?'),
  starOf: db.prepare('SELECT starred FROM stars WHERE user_id = ? AND article_id = ?'),
  starsSince: db.prepare('SELECT article_id AS id, starred FROM stars WHERE user_id = ?1 AND changed >= ?2 AND (?2 > 0 OR starred = 1)'),
  pruneReads: db.prepare('DELETE FROM reads WHERE at < ?'),
  clearVote: db.prepare('DELETE FROM votes WHERE device = ? AND article_id = ?'),
  // Signed in: what the device voted before is the account's now (?1 device, ?2 account's voter).
  claimVotes: db.prepare(`INSERT INTO votes (device, article_id, site_id, vote, at)
    SELECT ?2, article_id, site_id, vote, at FROM votes WHERE device = ?1
    ON CONFLICT(device, article_id) DO UPDATE SET vote = excluded.vote, at = excluded.at WHERE excluded.at > votes.at`),
  dropVoter: db.prepare('DELETE FROM votes WHERE device = ?'),
  votesOf: db.prepare('SELECT article_id AS id, vote FROM votes WHERE device = ? ORDER BY at DESC LIMIT 5000'),
  // Recommended: articles whose latest 👍 is since ?1 and whose first 👍 is since ?2
  // (so none stays longer than that), most 👍 first.
  recommended: db.prepare(`SELECT article_id AS id, SUM(vote > 0) AS up, SUM(vote < 0) AS down,
    MAX(CASE WHEN vote > 0 THEN at END) AS last_up, MIN(CASE WHEN vote > 0 THEN at END) AS first_up
    FROM votes GROUP BY article_id HAVING up > 0 AND last_up >= ?1 AND first_up >= ?2
    ORDER BY up DESC, last_up DESC LIMIT 300`),
  // Reactions (votes) since today, 7 and 30 days ago, and ever: 👍 and 👎 each.
  voteStats: db.prepare(`SELECT
    COALESCE(SUM(vote > 0 AND at >= ?1), 0) AS today_up, COALESCE(SUM(vote < 0 AND at >= ?1), 0) AS today_down,
    COALESCE(SUM(vote > 0 AND at >= ?2), 0) AS week_up, COALESCE(SUM(vote < 0 AND at >= ?2), 0) AS week_down,
    COALESCE(SUM(vote > 0 AND at >= ?3), 0) AS month_up, COALESCE(SUM(vote < 0 AND at >= ?3), 0) AS month_down,
    COALESCE(SUM(vote > 0), 0) AS total_up, COALESCE(SUM(vote < 0), 0) AS total_down FROM votes`),
  // People who downloaded something from each source (each once: see PERSON).
  downloadStats: db.prepare(`SELECT site_id, ${PEOPLE_COUNTS} GROUP BY site_id`),
  // The same over a group of sources (Articles, Podcasts, Video): a person counts once for the group.
  groupStats: db.prepare(`SELECT ${PEOPLE_COUNTS} WHERE site_id IN (SELECT value FROM json_each(?4))`),
  deviceStats: db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(last_seen >= ?1), 0) AS today,
    COALESCE(SUM(last_seen >= ?2), 0) AS week, COALESCE(SUM(last_seen >= ?3), 0) AS month FROM devices`),
  // People: an account once however many devices it's on, and each device not signed in.
  peopleStats: db.prepare(`SELECT
    COUNT(DISTINCT user_id) AS users_total, COUNT(*) FILTER (WHERE user_id IS NULL) AS anon_total,
    COUNT(DISTINCT user_id) FILTER (WHERE last_seen >= ?1) AS users_today, COUNT(*) FILTER (WHERE user_id IS NULL AND last_seen >= ?1) AS anon_today,
    COUNT(DISTINCT user_id) FILTER (WHERE last_seen >= ?2) AS users_week, COUNT(*) FILTER (WHERE user_id IS NULL AND last_seen >= ?2) AS anon_week,
    COUNT(DISTINCT user_id) FILTER (WHERE last_seen >= ?3) AS users_month, COUNT(*) FILTER (WHERE user_id IS NULL AND last_seen >= ?3) AS anon_month
    FROM devices`),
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

// The newest matches straight from the index (rowids follow the order articles were
// stored, close to their dates), then those few by date: never a sort of every match,
// which grows with the archive (a common word matches tens of thousands of titles).
const searchTitles = db.prepare(`SELECT a.id, a.slug, a.site_id, a.title, a.excerpt, a.image, a.published_at, a.media_type, a.duration
  FROM (SELECT rowid FROM articles_fts WHERE articles_fts MATCH ?1 ORDER BY rowid DESC LIMIT ?2) m
  JOIN articles a ON a.rowid = m.rowid ORDER BY a.published_at DESC`);

/** At least this many letters before searching (the app waits for them too). */
export const SEARCH_MIN = 3;
/**
 * Search words for FTS: each also as the start of a longer word, except single
 * letters (as a start they match almost everything), or null under SEARCH_MIN letters.
 */
export function ftsQuery(text) {
  const words = (fold(text).match(/[\p{L}\p{N}]+/gu) || []).slice(0, 8);
  if (words.join('').length < SEARCH_MIN) return null;
  return words.map((w) => (w.length > 1 ? `"${w}"*` : `"${w}"`)).join(' ');
}

/** Articles whose title has every word of `text` (each word also as the start of a longer one), newest first. */
export function searchArticles(text, limit = 50) {
  const q = ftsQuery(text);
  return q ? searchTitles.all(q, limit) : [];
}

/** An article's text, unpacked if it is archived. */
export const contentOf = (r) => r.archived && r.content_z ? zlib.brotliDecompressSync(r.content_z).toString() : r.content;

// Every episode podcasts list (stored on the server or not), by title, the same way.
const epFtsNew = searchIndex('episodes_fts', 'episodes');
const indexEpisode = db.prepare(`INSERT OR REPLACE INTO episodes_fts (rowid, text)
  SELECT rowid, ? FROM episodes WHERE id = ?`);
const episodeText = (title) => `${fold(title)} ${slugify(title, 200).replaceAll('-', ' ')}`;

/** Put a listed episode's title in the search index (after it is recorded). */
export const indexEpisodeTitle = (id, title) => indexEpisode.run(episodeText(title), id);

if (epFtsNew) {
  const all = db.prepare('SELECT id, title FROM episodes').all();
  db.exec('BEGIN');
  for (const r of all) indexEpisode.run(episodeText(r.title), r.id);
  db.exec('COMMIT');
}

const searchEpisodeTitles = db.prepare(`SELECT e.id, e.site_id, e.title, e.published_at, e.duration, e.bytes
  FROM episodes_fts f JOIN episodes e ON e.rowid = f.rowid
  WHERE episodes_fts MATCH ? AND e.id NOT IN (SELECT id FROM articles) ORDER BY e.published_at DESC LIMIT ?`);

/** Listed podcast episodes not stored on the server whose title has every word of `text`, newest first. */
export function searchEpisodes(text, limit = 30) {
  const q = ftsQuery(text);
  return q ? searchEpisodeTitles.all(q, limit) : [];
}

const LOG_DAYS = 60;
let logPruned = 0;
/**
 * One line in a source's log (the admin area's Sources › Log): ok true/false/null, an event code,
 * why 'run' | 'import' | 'request', and for a download its size and seconds.
 */
export function sourceLog(siteId, ok, event, { title = null, detail = null, why = null, bytes = null, seconds = null } = {}) {
  try {
    const now = Date.now();
    q.putLog.run(siteId, now, ok == null ? null : ok ? 1 : 0, why, event, title == null ? null : String(title).slice(0, 300),
      detail == null ? null : String(detail).slice(0, 500), bytes, seconds);
    if (now - logPruned > 3600e3) { logPruned = now; q.pruneLog.run(now - LOG_DAYS * 86400e3); }
  } catch { /* a log line is never worth failing over */ }
}
