// Emails to the admin (ADMIN_EMAILS), in Greek: once a day, the sources that failed to refresh
// (REPORT_HOUR, Greek time; none when all went well), and the links people asked for that the
// server couldn't add by itself, and the features they suggest. Who asked isn't said: the server
// doesn't keep addresses.
// What was sent is kept in the database, so a restart neither repeats nor forgets one.
import { config } from './config.js';
import { db } from './db.js';
import { mailAdmins, mailsAdmins } from './auth.js';
import './ideas.js'; // its table
import { log } from './util.js';

const DAY = 86400e3, GAP = 10 * 60e3; // between two emails about requests, or about suggestions: more of them meanwhile come as one
db.exec('CREATE TABLE IF NOT EXISTS notices (kind TEXT PRIMARY KEY, at INTEGER NOT NULL)');
const q = {
  at: db.prepare('SELECT at FROM notices WHERE kind = ?'),
  set: db.prepare('INSERT OR REPLACE INTO notices (kind, at) VALUES (?, ?)'),
  failed: db.prepare(`SELECT c.id, c.site, s.last_error, s.last_ok, count(l.at) AS times,
      (SELECT detail FROM source_log WHERE site_id = c.id AND event = 'run-failed' AND at > ?1 ORDER BY at DESC, rowid DESC LIMIT 1) AS detail
    FROM custom_sources c LEFT JOIN site_status s ON s.site_id = c.id
      LEFT JOIN source_log l ON l.site_id = c.id AND l.event = 'run-failed' AND l.at > ?1
    GROUP BY c.id HAVING times > 0 OR s.last_error IS NOT NULL ORDER BY s.last_error IS NULL, times DESC`),
  requests: db.prepare("SELECT input, error, detail, created_at FROM source_requests WHERE status = 'pending' AND created_at > ? ORDER BY created_at LIMIT 50"),
  ideas: db.prepare('SELECT text, app, at AS created_at FROM ideas WHERE at > ? ORDER BY at LIMIT 50'),
};
const greek = (o) => new Intl.DateTimeFormat('el-GR', { timeZone: 'Europe/Athens', ...o });
const day = greek({ year: 'numeric', month: '2-digit', day: '2-digit' }), when = greek({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const hourOf = (t) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', hour: '2-digit', hourCycle: 'h23' }).format(t));
const line = (s, max = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const admin = (tab) => (config.publicUrl ? `\n\n${config.publicUrl}${config.basePath}/#/admin/${tab}` : '\n\nΔείτε τα στην εφαρμογή: Ρυθμίσεις → Περιοχή διαχείρισης.');

/** The day's report, or null when every source was refreshed. */
export function report(now = Date.now()) {
  const rows = q.failed.all(now - DAY);
  if (!rows.length) return null;
  const still = rows.filter((r) => r.last_error).length;
  const text = rows.map((r) => [
    `${r.last_error ? '✗' : '✓'} ${line(JSON.parse(r.site).name, 80)}: ${r.last_error ? 'δεν ανανεώνεται' : 'δουλεύει ξανά'}`,
    `   Αποτυχίες το τελευταίο 24ωρο: ${r.times}${r.last_error ? ` · τελευταία ανανέωση: ${r.last_ok ? when.format(r.last_ok) : 'ποτέ'}` : ''}`,
    `   ${line(r.last_error || r.detail)}`,
  ].join('\n')).join('\n\n');
  return {
    subject: still ? (still === 1 ? 'OfflinePress: 1 πηγή δεν ανανεώνεται' : `OfflinePress: ${still} πηγές δεν ανανεώνονται`)
      : 'OfflinePress: πηγές που απέτυχαν και δουλεύουν ξανά',
    text: text + admin('sources'),
  };
}

/** Send the report when it's its time and today's hasn't been. */
export async function reportIfDue(now = Date.now()) {
  if (!mailsAdmins() || config.reportHour < 0 || hourOf(now) < config.reportHour) return;
  const last = q.at.get('report')?.at;
  if (last && day.format(last) === day.format(now)) return;
  const r = report(now);
  if (r) await mailAdmins(r); // a failure: tried again at the next check
  q.set.run('report', now);
}

const WHY = {
  nofeed: 'δεν βρέθηκε feed', notfound: 'η σελίδα δεν υπάρχει', unreachable: 'ο ιστότοπος δεν απάντησε', empty: 'το feed είναι άδειο',
  unreadable: 'τα άρθρα δεν διαβάζονται', spotify: 'το Spotify δεν έχει feed', blocked: 'ο ιστότοπος μπλοκάρει αυτόματους αναγνώστες',
};
/** Emails what came since the last such email: now, or once GAP has passed since it. */
function mailer(kind, mail) {
  let sending = null, later = null, lastSent = 0;
  return function go() {
    if (!mailsAdmins()) return Promise.resolve();
    if (sending) return sending;
    const wait = lastSent + GAP - Date.now();
    if (wait > 0) { later ||= setTimeout(() => { later = null; go(); }, wait).unref(); return Promise.resolve(); }
    return (sending = (async () => {
      const list = q[kind].all(q.at.get(kind)?.at ?? Date.now());
      if (!list.length) return;
      lastSent = Date.now();
      await mailAdmins(mail(list));
      q.set.run(kind, list.at(-1).created_at);
    })().catch((e) => log(`${kind} email failed:`, e.message)).finally(() => { sending = null; }));
  };
}
export const mailRequests = mailer('requests', (list) => ({
  subject: list.length === 1 ? 'OfflinePress: ζητήθηκε μια πηγή' : `OfflinePress: ζητήθηκαν ${list.length} πηγές`,
  text: list.map((r) => `${line(r.input, 500)}\n   ${WHY[r.error] || 'κάτι πήγε στραβά'} (${when.format(r.created_at)})\n   ${line(r.detail)}`).join('\n\n') + admin('sources'),
}));
export const mailIdeas = mailer('ideas', (list) => ({
  subject: list.length === 1 ? 'OfflinePress: μια πρόταση για την εφαρμογή' : `OfflinePress: ${list.length} προτάσεις για την εφαρμογή`,
  text: list.map((r) => `${r.text}\n   (${[when.format(r.created_at), r.app].filter(Boolean).join(' · ')})`).join('\n\n') + admin('ideas'),
}));

/** From the server's start: what came before this existed isn't sent. */
export function startNotices() {
  for (const kind of ['requests', 'ideas']) if (!q.at.get(kind)) q.set.run(kind, Date.now());
  if (!mailsAdmins()) return;
  const check = () => { mailRequests(); mailIdeas(); reportIfDue().catch((e) => log('report email failed:', e.message)); };
  setTimeout(check, 60e3).unref();
  setInterval(check, GAP).unref();
}
