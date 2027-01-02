// The admin area's tabs: Overview, Sources, Suggestions, Backup. Loaded by app.js the first
// time the admin opens one; what it uses of the app comes with drawTab (`app`).
const OPI18N = self.OPI18N;
const PENCIL = 'M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20zM14.5 6l3.5 3.5';
const PICTURE = 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01';
let app, h, t, svg, toast, showNote, waitNote, render, route, ago, mb, refreshCatalog, KINDS, CLOCK, PLUS, WARN, SOURCE_ERROR_LABEL, backupTrouble, faceOf, sourceError, turnOnAdded;
let statsTimer = null;

/** Another page or tab is opened: no more refreshing this one. */
export const stop = () => clearInterval(statsTimer);

const use = (from) => {
  app = from; // its catalog is read each time: it changes
  ({ h, t, svg, toast, showNote, waitNote, render, route, ago, mb, refreshCatalog, KINDS, CLOCK, PLUS, WARN, SOURCE_ERROR_LABEL, backupTrouble, faceOf, sourceError, turnOnAdded } = from);
};

/** Fill `box` with a tab: overview, sources, ideas or backup. */
export async function drawTab(tab, box, from) {
  use(from);
  const load = async (path) => {
    const r = await fetch(path, { cache: 'no-store' });
    if (r.status === 403 || r.status === 401) throw Object.assign(new Error('admin'), { admin: true });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  if (tab === 'overview') await statsTab(box);
  else if (tab === 'ideas') ideasTab(box, (await load('api/admin/ideas')).ideas);
  else if (tab === 'backup') box.replaceChildren(backupTab());
  else await adminSourcesTab(box, () => Promise.all([load('api/admin/sources'), load('api/admin/requests?all')]));
}

/** A section's title in the admin area, the same in every tab. */
const adminTitle = (label) => h('h2', { class: 'section-title stats-title' }, label);

/** "Done in about 4 min (12:41)" for the device syncing now, by the server's clock. */
function syncEnd(s) {
  if (!s.syncingNow || !s.syncEndsAt) return null;
  const left = Math.max(0, s.syncEndsAt - s.serverTime);
  const at = new Date(Date.now() + left).toLocaleTimeString(OPI18N.locale, { hour: '2-digit', minute: '2-digit' });
  const mins = Math.round(left / 60e3);
  const started = s.syncStartedAt ? Math.max(0, Math.round((s.serverTime - s.syncStartedAt) / 60e3)) : null;
  return h('small', { class: 'tile-note' }, [
    (mins < 1 ? t('Done in under a minute') : t('Done in about {n} min', { n: mins })) + ` (${at})`,
    started != null ? (started < 1 ? t('started just now') : t('started {n} min ago', { n: started })) : null,
    s.syncEndsFromDevice ? null : t('a typical sync'),
  ].filter(Boolean).join(' · '));
}

const when = (ts) => new Date(ts).toLocaleString(OPI18N.locale, { dateStyle: 'medium', timeStyle: 'short' });

/** What people suggested for the app: new ones first, then those done with. */
function ideasTab(box, list) {
  const act = async (x, options, btn) => {
    btn.disabled = true;
    try {
      const r = await fetch(`api/admin/ideas/${x.id}`, options);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      ideasTab(box, options.method === 'DELETE' ? list.filter((y) => y !== x) : list.map((y) => (y === x ? { ...x, done: x.done ? null : Date.now() } : y)));
    } catch { btn.disabled = false; toast(t('Could not do it. Please try again.')); }
  };
  const row = (x) => h('div', { class: 'row idea-row' }, h('p', {}, x.text), h('small', {}, [when(x.at), x.app].filter(Boolean).join(' · ')),
    h('div', { class: 'row-actions' },
      h('button', { class: 'linkbtn', type: 'button', onclick: (e) => act(x, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done: !x.done }) }, e.target) }, x.done ? t('Mark as new') : t('Mark as done')),
      h('button', { class: 'linkbtn', type: 'button', onclick: (e) => { if (confirm(t('Delete this suggestion?'))) act(x, { method: 'DELETE' }, e.target); } }, t('Delete'))));
  const part = (title, some) => (some.length ? [adminTitle(`${title} (${some.length})`), h('div', { class: 'panel' }, some.map(row))] : []);
  const fresh = list.filter((x) => !x.done);
  box.replaceChildren(...(fresh.length ? part(t('New suggestions'), fresh) : [adminTitle(t('New suggestions')), h('p', { class: 'hint' }, t('None right now. They come from Settings → About.'))]),
    ...part(t('Done'), list.filter((x) => x.done)));
}

/** What a source is about: a line with those chosen, and a list to tick up to three in. `all`: the server's topics, { id: { en, el } }. */
const TOPIC_MAX = 3;
const hashtag = (x) => '#' + (x[OPI18N.lang] || x.en);
function topicPicker(all, chosen = []) {
  let now = chosen.filter((id) => all[id]), list = null;
  const text = h('span', {}), name = h('small', { id: `topics-${++topicPicker.n}` }, t('Topics (up to {n})', { n: TOPIC_MAX }));
  const btn = h('button', { class: 'topic-btn', type: 'button', 'aria-expanded': 'false', 'aria-describedby': name.id, onclick: () => (list ? close() : open()) }, text, svg('M6 9l6 6 6-6'));
  const el = h('div', { class: 'topic-pick' }, name, btn);
  const paint = () => {
    text.textContent = now.length ? now.map((id) => hashtag(all[id])).join(', ') : t('Choose topics');
    btn.classList.toggle('none', !now.length);
    for (const i of list?.querySelectorAll('input') || []) { i.checked = now.includes(i.value); i.disabled = !i.checked && now.length >= TOPIC_MAX; }
  };
  const outside = (e) => { if (!el.contains(e.target)) close(); };
  function open() {
    const ids = Object.keys(all).sort((x, y) => now.includes(y) - now.includes(x) || hashtag(all[x]).localeCompare(hashtag(all[y]))); // those chosen first
    list = h('div', { class: 'topic-list', role: 'group', 'aria-labelledby': name.id, onkeydown: (e) => { if (e.key === 'Escape') { close(); btn.focus(); } } }, ids.map((id) =>
      h('label', {}, h('input', { type: 'checkbox', value: id, onchange: (e) => { now = e.target.checked ? [...now, id] : now.filter((x) => x !== id); paint(); } }), hashtag(all[id]))));
    el.append(list); btn.setAttribute('aria-expanded', 'true'); paint();
    document.addEventListener('pointerdown', outside);
  }
  function close() { list?.remove(); list = null; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside); }
  paint();
  return { el, get value() { return now; } };
}
topicPicker.n = 0;

/** Who gets the source: 'all', 'one' (`one`: who that is, on its button), or null when it's closed. */
function askWho(one) {
  return new Promise((resolve) => {
    const from = document.activeElement;
    const end = (who) => { back.remove(); removeEventListener('keydown', key, true); removeEventListener('hashchange', close); from?.focus?.(); resolve(who); };
    const close = () => end(null);
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key !== 'Tab') return;
      const all = [...back.querySelectorAll('button')], at = all.indexOf(document.activeElement); // stays in the sheet
      e.preventDefault(); all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    };
    const all = h('button', { class: 'btn', type: 'button', onclick: () => end('all') }, t('For everyone'));
    const back = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === back) close(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Who is it for?') },
        h('h3', {}, t('Who is it for?')),
        h('div', { class: 'sheet-choices' }, all,
          h('button', { class: 'btn', type: 'button', onclick: () => end('one') }, one),
          h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Cancel')))));
    document.body.append(back);
    addEventListener('keydown', key, true);
    addEventListener('hashchange', close);
    all.focus();
  });
}

/** Backup: when the last one was, Back up now, Restore, and Delete old backups. Looks again every 3 s while something runs, else every 30;
 *  how it goes is said in a pop-up bar. */
let backupLook = 0; // the tab drawn last: an older one stops looking
let following = null; // what is under way, as its pop-up bar says it: { text, closed }
/** The pop-up bar of what is under way; it stays on other pages, and once closed it's quiet until the end. */
function sayBackup(text) {
  if (following?.text === text) return;
  following = { text, closed: following?.closed };
  if (following.closed) return;
  showNote('backup', [h('span', { class: 'spin', 'aria-hidden': 'true' }), text], null, () => { if (following) following.closed = true; }).classList.add('waiting');
}
/** How it ended. */
function endBackup(text) { following = null; showNote('backup', text); }

function backupTab() {
  const mine = ++backupLook;
  const STEPS = { deleting: t('Deleting old backups…'), saving: t('Backing up…'), fetching: t('Bringing the backup…'), pictures: t('Bringing its pictures…'), checking: t('Checking the copy…'), idle: t('Waiting for syncs to finish, then the server restarts…') };
  const when = (ms) => new Date(ms).toLocaleString(OPI18N.locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const size = (b) => (b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : mb(b));
  const last = h('p', { class: 'hint' }, t('Loading…')), past = h('p', { class: 'hint small' }), trouble = h('p', { class: 'backup-trouble', role: 'alert', hidden: true });
  const now = h('button', { class: 'btn', type: 'button', disabled: true, onclick: () => ask({ kind: 'backup' }) }, t('Back up now'));
  const back = h('button', { class: 'btn danger', type: 'button', disabled: true, onclick: async () => { const id = await chooseBackup(s.list.snapshots, when, size); if (id) ask({ kind: 'restore', snapshot: id }); } }, t('Restore…'));
  const drop = h('button', { class: 'btn secondary', type: 'button', disabled: true, onclick: async () => { const days = await chooseOld(s.list.snapshots); if (days) ask({ kind: 'delete', days }); } }, t('Delete old backups…'));
  const box = h('section', { class: 'backup' }, adminTitle(t('Backup')), trouble, last, h('div', { class: 'actions' }, now, back, drop), past);
  let s = null, timer = null;
  const failed = (kind, error) => (kind === 'backup' ? t('The backup failed: {error}', { error }) : kind === 'delete' ? t('The old backups could not be deleted: {error}', { error }) : t('Nothing was restored: {error}', { error }));
  const show = () => {
    const job = s.job, busy = job && ['waiting', 'running'].includes(job.state), all = s.list?.snapshots, r = s.restored;
    const soon = !s.helper && r && Date.now() - r.at < 60e3; // just restarted: the helper comes back in seconds
    last.textContent = soon ? t('Loading…') : !s.helper ? t('The backup helper isn’t running on the server’s computer.')
      : !all ? t('Loading…') : all.length ? [t('Last backup: {time}', { time: when(all[0].at) }), all[0].bytes ? size(all[0].bytes) : null, t.n(all.length, '{n} backup kept', '{n} backups kept')].filter(Boolean).join(' · ') : t('No backup yet.');
    trouble.hidden = !s.warning;
    if (s.warning) trouble.replaceChildren(h('span', { class: 'warn-icon' }, svg(WARN)), h('span', {}, backupTrouble(s.warning)));
    now.disabled = !s.helper || !!busy;
    back.disabled = !s.helper || !!busy || !all?.length;
    drop.disabled = !s.helper || !!busy || !all?.length || !olderThan(all, 7);
    const undone = r?.failed ? t('The backup of {time} didn’t work with this version, so everything is as it was before.', { time: when(r.of) }) : '';
    past.textContent = undone || (s.helper && all?.length && !olderThan(all, 7) ? t('No backup is older than a week, so there are none to delete.') : '');
    if (busy) sayBackup(STEPS[job.step] || t('Starting…'));
    else if (following) {
      const error = job?.error === 'helper' ? t('the helper stopped') : job?.error;
      endBackup(job?.state === 'failed' ? failed(job.kind, error) : job?.state === 'done' ? (job.kind === 'delete' ? t.n(job.count, 'Deleted {n} old backup.', 'Deleted {n} old backups.') : t('Backed up.')) : undone || t('Restored.'));
    }
    return busy || soon;
  };
  const again = (ms) => { clearTimeout(timer); timer = setTimeout(look, ms); };
  async function look() {
    const here = route().name === 'admin' && route().tab === 'backup';
    if (mine !== backupLook || (!here && !following)) return; // the page was left, and nothing is under way
    let busy = true;
    try {
      const r = await fetch('api/admin/backup', { cache: 'no-store' });
      if (r.status === 403) { // the restored accounts are from before this sign-in
        now.disabled = back.disabled = drop.disabled = true;
        if (following) endBackup(t('Sign in again to see how it went.'));
        return;
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      s = await r.json(); busy = show() || (s.helper && !s.list);
    } catch { if (following && s?.job?.kind === 'restore') sayBackup(t('The server is restarting…')); }
    again(busy ? 3000 : 30e3);
  }
  async function ask(body) {
    now.disabled = back.disabled = drop.disabled = true;
    following = null; sayBackup(t('Starting…'));
    try {
      const r = await fetch('api/admin/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      s = await r.json(); show();
    } catch (e) { endBackup(failed(body.kind, e.message)); }
    again(1500);
  }
  look();
  return box;
}

/** Which backup to go back to, and what that means. Its id, or null. */
const chooseBackup = (snapshots, when, size) => choose(t('Restore a backup'),
  t('The server goes back to how it was then, for everyone: accounts, votes, sources and articles. Later changes are lost, but a backup of now is made first. The server restarts, and you may have to sign in again.'),
  h('select', { 'aria-label': t('Backup') }, snapshots.map((x) => h('option', { value: x.id }, [when(x.at), size(x.bytes), x.before ? t('before a restore') : null].filter(Boolean).join(' · ')))),
  t('Restore this backup'));

/** How many are older than that, counted back from the newest (as scripts/backup.sh does). */
const olderThan = (snapshots, days) => snapshots.filter((x) => x.at < snapshots[0].at - days * 86400e3).length;
/** From what age on backups are deleted: days, or null. */
async function chooseOld(snapshots) {
  const ages = [[7, t('Older than a week')], [30, t('Older than a month')], [90, t('Older than 3 months')]].map(([days, label]) => [days, label, olderThan(snapshots, days)]).filter(([, , n]) => n);
  return Number(await choose(t('Delete old backups'), t('They can’t be brought back. The backups of the last week always stay.'),
    h('select', { 'aria-label': t('Which ones') }, ages.map(([days, label, n]) => h('option', { value: days }, label + ' · ' + t.n(n, '{n} backup', '{n} backups')))),
    t('Delete'))) || null;
}

/** A sheet with a list to choose from and what that does; the value chosen, or null. */
function choose(title, text, pick, go) {
  return new Promise((resolve) => {
    const from = document.activeElement;
    const end = (value) => { back.remove(); removeEventListener('keydown', key, true); removeEventListener('hashchange', close); from?.focus?.(); resolve(value); };
    const close = () => end(null);
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key !== 'Tab') return;
      const all = [...back.querySelectorAll('select, button')], at = all.indexOf(document.activeElement); // stays in the sheet
      e.preventDefault(); all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    };
    const back = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === back) close(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h3', {}, title),
        h('p', { class: 'hint' }, text),
        h('div', { class: 'sheet-choices' }, pick,
          h('button', { class: 'btn danger', type: 'button', onclick: () => end(pick.value) }, go),
          h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Cancel')))));
    document.body.append(back);
    addEventListener('keydown', key, true);
    addEventListener('hashchange', close);
    pick.focus();
  });
}

/**
 * Links people asked for, each only its address until it's opened: the reason it failed, their last tries,
 * and add (that link or another) or decline. {waiting, past}: the parts for the top and the end of Sources.
 */
function requestParts({ requests: list, failures = [], helper, topics = {} }) {
  const pending = list.filter((r) => r.status === 'pending'), done = list.filter((r) => r.status !== 'pending');
  const STATUS = { added: t('Added'), declined: t('Declined'), dismissed: t('Declined'), cancelled: t('Cancelled by them') };
  const card = (r) => {
    const msg = h('p', { class: 'err', role: 'alert' });
    const link = h('input', { type: 'text', inputmode: 'url', value: r.input, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': t('Link or feed to add') });
    const note = h('input', { type: 'text', maxlength: 500 });
    const talk = helper ? chatBox(r.id) : null;
    if (talk) talk.use = (feed, has) => { have.value = has || ''; have.dispatchEvent(new Event('change')); if (!has) link.value = feed; icon.check(); const at = has ? have : link; at.focus(); at.scrollIntoView({ block: 'center' }); };
    // One added already (perhaps from another link than theirs), or a link to add now.
    const offered = app.catalog.filter((s) => !s.custom).sort((x, y) => x.name.localeCompare(y.name));
    const have = h('select', { onchange: () => { link.disabled = about.el.inert = !!have.value; icon.check(); } }, h('option', { value: '' }, t('None: add the link below')),
      offered.map((s) => h('option', { value: s.id }, s.name)));
    const about = topicPicker(topics);
    const icon = iconPicker(() => (have.value ? { source: have.value } : /\S+\.\S+/.test(link.value.trim()) ? { url: link.value.trim() } : null));
    icon.check();
    link.addEventListener('input', icon.check);
    const act = async (body, btn) => {
      btn.disabled = true; msg.className = 'hint'; msg.textContent = body.action === 'add' ? t('Looking for its feed…') : '';
      let out;
      try { out = await (await fetch(`api/admin/requests/${r.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); }
      catch { out = { error: 'failed' }; }
      btn.disabled = false;
      if (out.status === 'added' || out.status === 'declined') {
        const drawn = out.status === 'added' && icon.picked();
        const kept = !drawn || await saveIcon(out.source, drawn);
        toast(!kept ? t('{name} was added, but its icon could not be saved. Add its link again with the icon.', { name: out.name })
          : out.status === 'added' ? t('Added {name}', { name: out.name }) : t('Declined'));
        if (body.everyone || drawn) await refreshCatalog(); // it's in everyone's list now
        render(); return;
      }
      talk?.reload(); // it has the reason now
      msg.className = 'err';
      msg.textContent = `${t('Not added')}: ${out.error === 'limit' ? t('You can add up to {n} sources. Remove one to add another.', { n: out.max }) : t(SOURCE_ERROR_LABEL[out.error] || SOURCE_ERROR_LABEL.failed)}`;
    };
    const add = h('button', { class: 'btn', type: 'button', onclick: async () => {
      if (have.value) return act({ action: 'add', source: have.value, note: note.value }, add); // everyone has it already
      const who = await askWho(t('For the requester'));
      if (who) act({ action: 'add', everyone: who === 'all', url: link.value.trim(), ...(about.value.length ? { topics: about.value } : {}), note: note.value }, add);
    } }, t('Add'));
    const decline = h('button', { class: 'btn secondary', type: 'button', onclick: () => act({ action: 'decline', note: note.value }, decline) }, t('Decline'));
    // A suggested feed, from Apple's directory. It only fills in the form, as Claude's does.
    const fill = (feed, has) => {
      if (has && !have.value) { have.value = has; have.dispatchEvent(new Event('change')); }
      else if (!has && link.value === r.input) { link.value = feed; icon.check(); }
    };
    const s = r.suggestion;
    const tip = s?.feed ? h('div', { class: 'tip' }, h('p', {}, h('strong', {}, t('Found in Apple Podcasts')), s.name ? ` · ${s.name}` : null),
      s.why ? h('p', { class: 'hint small' }, s.why) : null, h('p', { class: 'hint small detail' }, s.feed)) : null;
    if (tip) fill(s.feed, s.have);
    if (talk) { talk.link = () => r.input; talk.found = fill; }
    return folded('panel request', r.input,
      h('p', {}, pageLink(r.input)),
      h('p', { class: 'hint small' }, `${when(r.created_at)} · ${t(SOURCE_ERROR_LABEL[r.error] || r.error)} · ${t.n(r.has, '{n} source of their own', '{n} sources of their own')}`),
      r.detail ? h('p', { class: 'hint small detail' }, r.detail) : null,
      r.tries?.length ? h('details', {}, h('summary', {}, t('Their last tries')), h('ul', { class: 'tries' }, r.tries.map((x) =>
        h('li', {}, `${when(x.at)} · ${x.input} · ${x.error || t('added')}${x.detail ? ` · ${x.detail}` : ''}`)))) : null,
      tip,
      talk?.el, // only where its helper runs (scripts/claude-helper.mjs)
      h('label', { class: 'field' }, h('span', {}, t('A source already here')), have),
      h('label', { class: 'field' }, h('span', {}, t('Link or feed to add')), link),
      about.el, icon.el,
      h('label', { class: 'field' }, h('span', {}, t('Message to them (optional)')), note),
      h('div', { class: 'actions' }, add, decline), msg);
  };
  const past = (title, hint, rows) => (rows.length ? [adminTitle(title), hint && h('p', { class: 'hint small' }, hint), h('div', { class: 'panel' }, rows)] : []);
  return {
    waiting: pending.length ? [adminTitle(t('Requested sources')),
      h('p', { class: 'hint' }, t.n(pending.length, '{n} link waits for you.', '{n} links wait for you.')), ...pending.map(card)] : [],
    past: [
      ...past(t('Answered requests'), null, done.map((r) => folded('row', r.input, h('p', {}, pageLink(r.input)),
        h('small', {}, [STATUS[r.status] || r.status, r.status === 'added' ? app.catalog.find((s) => s.id === r.source_id)?.name : null, when(r.resolved_at || r.created_at), r.note].filter(Boolean).join(' · '))))),
      ...past(t('Other failed tries'), t('Links the server refused (robots.txt, limits, typos) and that didn’t become requests, in the last 30 days.'),
        failures.map((f) => folded('row', f.input, h('small', {}, `${when(f.at)} · ${t(SOURCE_ERROR_LABEL[f.error] || f.error)}`), f.detail ? h('small', { class: 'wrap detail' }, f.detail) : null))),
    ].filter(Boolean),
  };
}
/** A link's address; the rest when it's pressed. */
const folded = (cls, title, ...rest) => h('details', { class: cls + ' folded' }, h('summary', {}, title), h('div', { class: 'folded-body' }, ...rest));
const pageLink = (input) => h('a', { href: /^https?:\/\//i.test(input) ? input : 'https://' + input, target: '_blank', rel: 'noopener noreferrer nofollow' }, t('Open the page'));

/** The links that wait, a default to add, and every source: last sync and failure, what the server holds, who uses it. */
async function adminSourcesTab(box, load) {
  const [data, asked] = await load(), links = requestParts(asked);
  const talk = data.helper ? chatBox('main') : null; // only where its helper runs (scripts/claude-helper.mjs)
  const num = (n) => (n ? n.toLocaleString(OPI18N.locale) : '–');
  const work = data.activity || { now: [], importing: [], waiting: [] };
  const busy = (s) => {
    const w = work.now.find((x) => x.siteId === s.id);
    if (w) return h('small', { class: 'importing' }, h('span', { class: 'pending-icon' }, svg(CLOCK)), `${w.title} · ${workStep(w)}`);
    return work.importing.some((i) => i.id === s.id) ? h('small', { class: 'importing' }, h('span', { class: 'pending-icon' }, svg(CLOCK)), t('First import: reading its feed…')) : null;
  };
  const KIND_LABEL = { news: t('Articles'), podcast: t('Podcasts'), video: t('Video') };
  const order = (x, y) => (y.lastError ? 1 : 0) - (x.lastError ? 1 : 0) || y.devices.month - x.devices.month || x.name.localeCompare(y.name);
  const failing = data.sources.filter((s) => s.lastError).length;
  // One people added: the admin may make it a default (offered to everyone, in nobody's own list).
  const makeDefault = (s) => {
    const btn = h('button', { class: 'linkbtn', type: 'button' }, t('Make default'));
    btn.onclick = async () => {
      if (!confirm(t('Make {name} a default source, offered to everyone? It leaves the own lists of those who added it, and stops counting towards their limit; they keep what they have.', { name: s.name }))) return;
      btn.disabled = true;
      try {
        const r = await fetch(`api/admin/sources/${encodeURIComponent(s.id)}/default`, { method: 'POST' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        toast(t('{name} is a default source now', { name: s.name }));
        render();
      } catch { btn.disabled = false; toast(t('Could not do it. Please try again.')); }
    };
    return btn;
  };
  // Limited access: the admin notes the site's permission to read it with a real browser.
  const permit = (s) => {
    const btn = h('button', { class: 'linkbtn', type: 'button' }, s.browser ? t('Withdraw permit') : t('Permit crawling'));
    btn.onclick = async () => {
      if (!s.browser && !confirm(t('Has {name} agreed to be read with a real browser? Its articles are then loaded that way when someone opens one (at most 30 an hour), and slowly in the background, those nobody opened yet (6 an hour). One page at a time, with no disguise: if the site still blocks it, it stays a teaser.', { name: s.name }))) return;
      btn.disabled = true;
      try {
        const r = await fetch(`api/admin/sources/${encodeURIComponent(s.id)}/browser`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: !s.browser }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        toast(s.browser ? t('{name}: no browser from now on', { name: s.name }) : t('{name}: articles load with a browser from now on', { name: s.name }));
        render();
      } catch { btn.disabled = false; toast(t('Could not do it. Please try again.')); }
    };
    return btn;
  };
  const row = (s) => {
    const edit = h('button', { class: 'icon-btn edit', type: 'button', 'aria-label': t('Edit {name}', { name: s.name }), title: t('Edit {name}', { name: s.name }), 'aria-expanded': 'false' }, svg(PENCIL));
    const el = h('div', { class: 'row source-row' + (s.lastError ? ' failing' : '') }, faceOf(s.id, s.short || s.name, s.logo), info(s), edit);
    edit.onclick = () => {
      const open = el.querySelector('.source-edit');
      edit.setAttribute('aria-expanded', String(!open));
      if (open) open.remove();
      else { el.append(editSource(s, data.topics, () => edit.click())); el.querySelector('.source-edit input').focus({ preventScroll: true }); }
    };
    return el;
  };
  const info = (s) => h('span', { class: 'label' },
      h('span', {}, s.name, s.custom ? h('small', { class: 'tag' }, t.n(s.accounts, '{n} account', '{n} accounts')) : null,
        s.limited ? h('small', { class: 'tag limited' }, s.browser ? t('Browser permitted') : t('Limited access')) : null,
        ...(s.resting || []).map((r) => h('small', { class: 'tag limited', title: r.key },
          t('{site} resting until {time}', { site: r.key, time: new Date(r.until).toLocaleString(OPI18N.locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })))),
      h('small', { class: 'topics-of' + (s.topics.length ? '' : ' none') }, s.topics.length ? s.topics.map((id) => hashtag(data.topics[id])).join(' ') : t('No topic')),
      busy(s),
      s.lastError ? h('small', { class: 'err' }, `${t('Failed')} ${ago(s.lastRun)}: ${s.lastError}${s.lastOk ? ` · ${t('last worked {when}', { when: ago(s.lastOk) })}` : ''}`) : null,
      h('small', {}, [`${t('Last sync')}: ${s.lastOk ? ago(s.lastOk) : '–'}`,
        `${t('Stored')}: ${num(s.stored)}${s.kind === 'podcast' && s.listed ? ` / ${num(s.listed)}` : ''}`,
        `${t('Ever added')}: ${num(s.addedTotal)}`].join(' · ')),
      h('small', {}, `${t('People')}: ${t('{n} in 7 days', { n: s.devices.week })} · ${t('{n} in 30 days', { n: s.devices.month })}`),
      ...((log) => [h('div', { class: 'row-actions' }, log.btn, s.custom ? makeDefault(s) : null, s.limited ? permit(s) : null), log.list])(sourceLogBox(s)));
  box.replaceChildren(...[
    ...links.waiting,
    adminTitle(t('Add a source')),
    addDefaultSource(talk, data.topics),
    talk?.el,
    adminTitle(t('Sync status')),
    h('p', { class: 'hint' }, [
      failing ? t.n(failing, '{n} source failed its last sync.', '{n} sources failed their last sync.') : t('Every source synced fine last time.'),
      data.fetching ? null : t('This server does not sync on its own (staging).'),
    ].filter(Boolean).join(' ')),
    ...((n) => (n ? [h('p', { class: 'hint' }, t.n(n, '{n} source has no topic.', '{n} sources have no topic.'))] : []))(data.sources.filter((s) => !s.topics.length).length),
    ...['news', 'podcast', 'video'].flatMap((k) => {
      const list = data.sources.filter((s) => s.kind === k).sort(order);
      return list.length ? [h('h3', { class: 'section-title stats-sub' }, KIND_LABEL[k]),
        h('div', { class: 'panel' }, list.map(row))] : [];
    }), ...links.past].filter(Boolean));
  // While the server works on something, follow it (every 10 seconds, as Overview does).
  if (work.now.length || work.importing.length) {
    // Not while something is open or written there.
    const inUse = () => box.querySelector('.source-edit, details[open], .topic-list, .chat-panel:not([hidden])') || box.querySelector('input[name=default-source]').value;
    clearInterval(statsTimer);
    statsTimer = setInterval(async () => {
      const r = route();
      if (r.name !== 'admin' || r.tab !== 'sources') { clearInterval(statsTimer); return; }
      if (document.visibilityState !== 'visible' || inUse()) return;
      try {
        const next = await load();
        if (box.isConnected && !inUse()) { clearInterval(statsTimer); await adminSourcesTab(box, async () => next); }
      } catch { /* next time */ }
    }, 10e3);
  }
}

/**
 * "Add with Claude": a conversation about adding a source (server/chat.js). The button opens it, and has
 * Claude check `link()`, unless it came up already; after that Claude runs only when they send something. A feed it found
 * goes in the form with `use(feed, have)`, and `found` hears of the last one, unless it failed;
 * a link that then fails comes back in the conversation with the reason.
 */
function chatBox(id) {
  const at = `api/admin/chat/${id}`, waiting = waitNote('chat-' + id);
  const list = h('div', { class: 'chat-list', role: 'log', 'aria-label': t('Conversation with Claude') });
  const input = h('textarea', { rows: '2', maxlength: '2000', placeholder: t('Write to Claude…'), 'aria-label': t('Write to Claude…') });
  const send = h('button', { class: 'icon-btn send', type: 'submit', title: t('Send'), 'aria-label': t('Send') }, svg('M4 12l16-8-6 16-3-7-7-1z'));
  const clear = h('button', { class: 'linkbtn', type: 'button', hidden: true }, t('New conversation'));
  const err = h('p', { class: 'err', role: 'alert' });
  let busy = false, following = false;
  const check = () => { send.disabled = busy || !input.value.trim(); };
  const me = { use: () => {}, link: () => null, found: () => {} };
  let all = [];
  // One request after another: an answer from before a new conversation must not come after it.
  let asked = Promise.resolve();
  const ask = (o) => {
    const mine = asked.then(async () => {
      const r = await fetch(at, { cache: 'no-store', signal: AbortSignal.timeout(20e3), ...o });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || 'HTTP ' + r.status);
      return body;
    });
    asked = mine.catch(() => {});
    return mine;
  };
  const line = (m) => {
    if (m.who === 'server') { const [link, ...why] = m.text.split('\n'); return h('div', { class: 'chat-try' }, h('strong', {}, t('Not added')), ` · ${link}`, h('small', {}, why.join(' '))); }
    if (m.who === 'failed') return h('div', { class: 'chat-try' }, t('Claude didn’t answer. Send it again.'), m.text ? h('small', {}, m.text) : null);
    return h('div', { class: `chat-msg ${m.who}` }, h('p', { dir: 'auto' }, m.text),
      m.feed ? h('div', { class: 'chat-feed' }, h('small', {}, [m.have ? t('A source already here') : null, m.name, m.feed].filter(Boolean).join(' · ')),
        h('button', { class: 'btn secondary', type: 'button', onclick: () => me.use(m.feed, m.have) }, t('Put it in the form'))) : null);
  };
  const show = (c) => {
    if (c.busy && !busy) waiting.show(t('Claude is looking…'));
    if (!c.busy) waiting.done();
    busy = c.busy; clear.hidden = busy || !c.messages.length;
    all = c.messages;
    list.replaceChildren(...all.map(line));
    list.scrollTop = list.scrollHeight;
    const last = all.findLast((m) => m.feed || m.who === 'server');
    if (last?.feed) me.found(last.feed, last.have);
    if (all.at(-1)?.who === 'failed' && !input.value) input.value = all.findLast((m) => m.who === 'admin')?.text || ''; // to send again
    check();
    if (busy) follow();
  };
  const follow = async () => { // until Claude has answered, or the page is left
    if (following) return;
    following = true;
    while (busy) {
      await new Promise((done) => setTimeout(done, 2000));
      if (!el.isConnected) break;
      try { show(await ask()); } catch { /* offline for a moment: ask again */ }
    }
    following = false;
    if (!el.isConnected) waiting.done();
  };
  const said = async (first) => {
    const words = first || input.value.trim();
    if (!words || busy) return;
    err.textContent = ''; send.disabled = true;
    try {
      const c = await ask({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: words, lang: OPI18N.lang }) });
      if (!first) input.value = '';
      show(c);
    } catch (e) { if (first && !input.value) input.value = first; err.textContent = e.message === 'helper' ? t('Claude’s helper isn’t running.') : t('Could not do it. Please try again.'); check(); } // what was written stays
  };
  input.addEventListener('input', check);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); said(); } });
  clear.onclick = async () => { err.textContent = ''; try { show(await ask({ method: 'DELETE' })); input.focus(); } catch { err.textContent = t('Could not do it. Please try again.'); } };
  me.reload = async () => { if (!panel.hidden) try { show(await ask()); } catch { /* it stays as it was */ } };
  const fresh = () => { const l = me.link(); return l && !all.some((m) => m.feed === l || m.text.includes(l)) ? l : null; };
  const btn = h('button', { class: 'btn secondary check', type: 'button', 'aria-expanded': 'false', onclick: async () => {
    if (!panel.hidden && (busy || !fresh())) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); me.ready(); return; }
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); btn.disabled = true;
    try { show(await ask()); const l = fresh(); if (l && !busy) await said(t('Can this be added? {link}', { link: l })); else input.focus({ preventScroll: true }); }
    catch { err.textContent = t('Could not load it from the server.'); }
    me.ready();
  } }, t('Add with Claude'));
  me.ready = () => { btn.disabled = panel.hidden && !me.link(); }; // it takes a link; open, it can always be closed
  const panel = h('div', { class: 'chat-panel', hidden: true }, list, h('form', { class: 'signin', onsubmit: (e) => { e.preventDefault(); said(); } }, h('span', { class: 'inline-send' }, input, send)), err, clear);
  const el = h('div', { class: 'chat' }, btn, panel);
  check();
  return Object.assign(me, { el });
}

/** A source's name, description and icon, changed by the admin. Phones have them with their next look at the list. */
function editSource(s, topics, close) {
  const themes = topicPicker(topics, s.topics);
  const icon = iconPicker(() => ({ source: s.id }), s.logo);
  icon.check();
  const input = (label, value, max, more = {}) => { const i = h('input', { type: 'text', value: value || '', maxlength: String(max), autocomplete: 'off', ...more }); return { i, el: h('label', {}, h('small', {}, label), i) }; };
  const name = input(t('Name'), s.name, 80), short = input(t('Short name (optional)'), s.short, 24), about = input(t('Description (optional)'), s.description, 160);
  const msg = h('p', { class: 'err', role: 'alert' });
  name.i.addEventListener('input', () => { msg.textContent = ''; });
  const save = h('button', { class: 'btn', type: 'submit' }, t('Save'));
  const at = `api/admin/sources/${encodeURIComponent(s.id)}`;
  const send = async () => {
    if (!name.i.value.trim()) { msg.textContent = t('It needs a name.'); name.i.focus(); return; }
    save.disabled = true; msg.textContent = '';
    try {
      const r = await fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.i.value, short: short.i.value, description: about.i.value, topics: themes.value }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (icon.picked() ? !await saveIcon(s.id, icon.picked()) : icon.removed() && !(await fetch(`${at}/logo`, { method: 'DELETE' })).ok) throw new Error('icon');
    } catch (e) { save.disabled = false; msg.textContent = e.message === 'icon' ? t('Its icon could not be saved. Please try again.') : t('Could not do it. Please try again.'); return; }
    await refreshCatalog(); // home's circles show it at once
    toast(t('{name} was saved', { name: name.i.value.trim() }));
    const y = scrollY;
    await render();
    scrollTo(0, y);
  };
  return h('form', { class: 'signin source-edit', onsubmit: (e) => { e.preventDefault(); send(); } }, name.el, short.el, about.el, themes.el, icon.el, msg,
    h('div', { class: 'actions' }, save, h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Cancel'))));
}

/**
 * The admin adds a source, any link people may add: for everyone (a default: not in anyone's
 * own list, no limits; one people added already becomes the default) or as one of their own.
 */
function addDefaultSource(talk, topics) {
  const themes = topicPicker(topics);
  if (talk) talk.use = (feed) => { link.value = feed; link.dispatchEvent(new Event('input')); link.focus(); link.scrollIntoView({ block: 'center' }); };
  const icon = iconPicker(() => (ok() ? { url: link.value.trim() } : null));
  const msg = h('p', { class: 'err', role: 'alert' });
  const link = h('input', { type: 'text', name: 'default-source', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: t('Paste a link'), 'aria-label': t('Link of the source') });
  const go = h('button', { class: 'icon-btn send', type: 'submit', disabled: true, title: t('Add source'), 'aria-label': t('Add source') }, svg(PLUS));
  const ok = () => /\S+\.\S+/.test(link.value.trim()) && !/\s/.test(link.value.trim());
  if (talk) { talk.link = () => (ok() ? link.value.trim() : null); talk.ready(); link.addEventListener('input', talk.ready); }
  icon.check();
  link.addEventListener('input', () => { go.disabled = !ok(); icon.check(); if (msg.classList.contains('warn')) msg.replaceChildren(); });
  const send = async (who, ignoreRobots = false) => {
    if (!ok()) return;
    who ||= await askWho(t('For me'));
    if (!who) return;
    go.disabled = link.disabled = true;
    msg.className = 'hint'; msg.textContent = t('Looking for its feed…');
    let r;
    try {
      const res = await fetch('api/admin/sources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: link.value.trim(), ...(themes.value.length ? { topics: themes.value } : {}), ...(who === 'one' ? { mine: true } : {}), ...(ignoreRobots ? { ignoreRobots } : {}) }) });
      r = await res.json();
    } catch { r = { error: navigator.onLine ? 'failed' : 'offline' }; }
    link.disabled = false; go.disabled = !ok();
    msg.className = 'err';
    if (r.error) talk?.reload(); // the conversation has the reason now
    if (r.error === 'robots') {
      msg.className = 'hint warn';
      msg.replaceChildren(h('span', { class: 'warn-icon' }, svg(WARN)), h('span', {}, `${t(SOURCE_ERROR_LABEL.robots)} `,
        h('button', { class: 'linkbtn', type: 'button', onclick: () => send(who, true) }, t('Add anyway'))));
      return;
    }
    if (!r.source) { msg.textContent = sourceError(r); return; }
    let iconFailed = false;
    if (icon.picked()) {
      iconFailed = !await saveIcon(r.source, icon.picked());
      if (!iconFailed) await refreshCatalog(); // home's circles show it at once
    }
    msg.textContent = '';
    if (who === 'one') await turnOnAdded(r);
    if (who === 'all' || iconFailed) toast(iconFailed ? t('{name} was added, but its icon could not be saved. Add its link again with the icon.', { name: r.name })
      : r.builtin && icon.picked() ? t('{name} has a new icon', { name: r.name })
      : r.builtin ? t('{name} is a default source already', { name: r.name })
      : r.madeDefault ? t('{name} is a default source now', { name: r.name })
      : t('Added {name} as a default source: its first articles are on their way', { name: r.name }));
    await render();
  };
  return h('form', { class: 'signin admin-add', onsubmit: (e) => { e.preventDefault(); send(); } },
    h('span', { class: 'inline-send' }, link, go),
    themes.el, icon.el, msg);
}

/** Send a picked icon to the server, for a default source. */
async function saveIcon(source, picture) {
  try { return (await fetch(`api/admin/sources/${encodeURIComponent(source)}/logo`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: picture })).ok; } catch { return false; }
}

/**
 * A source's icon, chosen from this device or made from the publisher's own picture: shown
 * round, as it will be. picked() is the picture to send, or null. `target()`: what to make it
 * for ({url} or {source}), or null when there's no link yet. `now`: the address of the icon it
 * has; removed() then says it was taken away.
 */
function iconPicker(target, now = null) {
  let blob = null, had = !!now;
  const face = h('span', { class: 'icon-face', 'aria-hidden': 'true' }, svg(PICTURE));
  const err = h('small', { class: 'err', role: 'alert' });
  const label = h('span', {}, t('Choose an icon'));
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, tabindex: '-1' });
  const remove = h('button', { class: 'linkbtn', type: 'button', hidden: true }, t('Remove'));
  const or = h('span', { class: 'icon-or' }, t('or'));
  const choose = h('button', { class: 'icon-choose', type: 'button', onclick: () => file.click() }, face, label);
  const show = (canvas) => {
    face.replaceChildren(canvas || svg(PICTURE)); face.classList.toggle('chosen', !!canvas);
    // Picked: only the picture and Remove; removed, another can be chosen.
    make.hidden = label.hidden = or.hidden = choose.disabled = !!canvas; remove.hidden = !canvas;
  };
  remove.onclick = () => { blob = null; had = false; err.textContent = ''; show(null); };
  const use = async (f) => {
    const canvas = await roundIcon(f);
    blob = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('no picture'))), 'image/png'));
    show(canvas);
  };
  // The publisher's pictures for it, one at a time: removed and pressed again, the next.
  let made = { for: null, images: [], next: 0 };
  const make = h('button', { class: 'btn secondary', type: 'button' }, t('Generate icon'));
  const check = () => { // on only with a link to make it for
    make.disabled = !target();
    make.textContent = t('Generate icon');
  };
  make.onclick = async () => {
    const what = target(), key = JSON.stringify(what);
    err.textContent = '';
    if (!what) return;
    make.disabled = true;
    try {
      if (made.for !== key) {
        make.textContent = t('Looking for a picture…');
        const r = await fetch('api/admin/icon', { method: 'POST', headers: { 'content-type': 'application/json' }, body: key });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
        made = { for: key, images: (await r.json()).images, next: 0 };
      }
      const bytes = Uint8Array.from(atob(made.images[made.next++ % made.images.length]), (c) => c.charCodeAt(0));
      await use(new Blob([bytes], { type: 'image/png' }));
    } catch (e) {
      err.textContent = e.message === 'blocked' ? t('This site doesn’t let the server read its page. Choose a picture yourself.')
        : t('No picture found for it. Choose one yourself.');
    }
    check();
  };
  file.onchange = async () => {
    const f = file.files[0];
    file.value = ''; // the same file can be chosen again
    if (!f) return;
    err.textContent = '';
    try { await use(f); } catch { err.textContent = t('That file can’t be read as a picture. Try a PNG or JPG.'); }
  };
  const el = h('div', { class: 'icon-pick' }, make, or, choose, remove, file, err);
  if (now) show(h('img', { src: now, alt: '' }));
  return { el, check, picked: () => blob, removed: () => !!now && !had && !blob };
}

/**
 * A picture made ready for a circle: a square one fills it; a wide or tall one fits
 * inside, on its own background; a see-through logo goes on white (a white one on dark).
 */
async function roundIcon(file) {
  if (file.size > 20e6) throw new Error('too big');
  const src = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(file); });
  const img = new Image();
  img.src = src;
  await img.decode();
  const S = 384, w = img.naturalWidth || S, hh = img.naturalHeight || S;
  const canvas = h('canvas', { width: S, height: S }), c = canvas.getContext('2d', { willReadFrequently: true });
  const draw = (size) => { const k = size / Math.max(w, hh); c.drawImage(img, (S - w * k) / 2, (S - hh * k) / 2, w * k, hh * k); };
  // A small copy, stretched to a square, to look at its colours.
  const N = 64, probe = h('canvas', { width: N, height: N }).getContext('2d', { willReadFrequently: true });
  probe.drawImage(img, 0, 0, N, N);
  const px = probe.getImageData(0, 0, N, N).data, at = (x, y) => px.subarray((y * N + x) * 4, (y * N + x) * 4 + 4);
  const E = N - 1, H = N / 2, seeThrough = [[0, 0], [E, 0], [0, E], [E, E]].some(([x, y]) => at(x, y)[3] < 200);
  const square = w / hh > 0.8 && w / hh < 1.25;
  if (seeThrough) {
    let light = 0, n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128) { light += (px[i] + px[i + 1] + px[i + 2]) / 3; n++; }
    c.fillStyle = n && light / n > 225 ? '#1f2a37' : '#ffffff';
    c.fillRect(0, 0, S, S);
    const round = square && [[H, 1], [H, E - 1], [1, H], [E - 1, H]].every(([x, y]) => at(x, y)[3] > 200); // a round badge already
    draw(S * (round ? 1.02 : square ? 0.7 : 0.84));
  } else if (square) {
    draw(S * Math.max(w, hh) / Math.min(w, hh));
  } else {
    const [r, g, b] = at(1, 1);
    c.fillStyle = `rgb(${r},${g},${b})`; c.fillRect(0, 0, S, S);
    draw(S * 0.86);
  }
  return canvas;
}

/** The admin's Overview: usage, live (every 10 seconds). */
async function statsTab(box) {
  const num = (n) => (n ? n.toLocaleString(OPI18N.locale) : '–');
  const here = () => { const r = route(); return r.name === 'admin' && r.tab === 'overview'; };

  const draw = async () => {
    let s;
    try {
      const [r, w] = await Promise.all([fetch('api/stats', { cache: 'no-store' }),
        fetch('api/admin/activity', { cache: 'no-store' }).catch(() => null)]);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      s = await r.json();
      s.activity = w?.ok ? await w.json() : null;
    } catch {
      box.replaceChildren(h('p', { class: 'hint' }, navigator.onLine ? t('Could not load stats from the server.') : t('Stats need a connection to the server.')));
      return;
    }
    if (!here() || !box.isConnected) return;
    box.replaceChildren(
      h('div', { class: 'tiles' },
        h('div', { class: 'tile now' + (s.syncingNow ? ' live' : '') }, h('b', {}, String(s.syncingNow)),
          h('span', {}, s.syncingNow === 1 ? t('device syncing now') : t('devices syncing now')), syncEnd(s)),
        h('div', { class: 'tile now' }, h('b', {}, String(s.waiting ?? 0)), h('span', {}, [t('waiting in line'), s.typicalSyncSeconds ? t('a sync takes about {n} min', { n: Math.max(1, Math.round(s.typicalSyncSeconds / 60)) }) : null].filter(Boolean).join(' · ')))),
      ...activitySection(s.activity),
      ...peopleSection(s, box.clientWidth),
      ...votesSection(s.votes),
      ...readsSection(s, box.clientWidth),
      ...trafficSection(s.traffic, num),
      ...downloadsSection(s, box.clientWidth),
      h('p', { class: 'hint small' }, t('Updated {time} · refreshes every 10 seconds. Devices are counted by a random id the app makes; what each downloaded and read is kept under it.', { time: new Date(s.serverTime).toLocaleTimeString(OPI18N.locale) })));
  };
  await draw();
  statsTimer = setInterval(() => { if (document.visibilityState === 'visible') draw(); }, 10e3);
}

// Each graph's choices, kept while the page refreshes: days shown, the line picked, the day pointed at.
const graphs = { people: { period: 'month', line: null, day: null }, downloads: { period: 'month', line: null, day: null }, reads: { period: 'month', line: null, day: null } };
const LINES = 6; // sources with a colour of their own (.line-1 to .line-6 in styles.css); the others are grey
/** An SVG element. */
const sv = (tag, attrs, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};

/**
 * Lines by day, all in one graph; the list under it names them, with the period's number, and picks one out.
 * lines: [{ id, name, lang, cls, values (one a day), week, month }], in the order of their colours.
 */
function lineGraph(which, { title, head, hint, about, empty, none, days: all, lines, note }, width) {
  const graph = graphs[which], show = (v) => v.toLocaleString(OPI18N.locale);
  const sum = (x) => x.values.reduce((n, v) => n + v, 0);
  const PERIODS = [['week', t('7 days')], ['month', t('30 days')]];
  const box = h('div', { class: 'panel graph' }), list = h('ul', { class: 'graph-list' });
  const chips = PERIODS.map(([p, name]) => h('button', { class: 'chip', type: 'button', onclick: () => { graph.period = p; graph.day = null; draw(); } }, name));

  function draw() {
    chips.forEach((c, i) => c.setAttribute('aria-pressed', String(PERIODS[i][0] === graph.period)));
    const days = graph.period === 'week' ? all.slice(-7) : all, from = all.length - days.length;
    const n = (x) => x[graph.period] || 0;
    const some = lines.filter((x) => x.values.slice(from).some(Boolean));
    if (graph.line && !some.some((x) => x.id === graph.line)) graph.line = null;
    list.replaceChildren(...[...some].sort((x, y) => n(y) - n(x) || sum(y) - sum(x) || x.name.localeCompare(y.name)).map((x) => h('li', {},
      h('button', { type: 'button', class: x.cls, 'aria-pressed': String(graph.line === x.id), 'data-line': x.id,
        onclick: () => { graph.line = graph.line === x.id ? null : x.id; draw(); list.querySelector(`[data-line="${x.id}"]`)?.focus(); } },
        h('span', { class: 'key', 'aria-hidden': 'true' }), h('span', { class: 'name', lang: x.lang }, x.name), h('b', {}, show(n(x)))))));
    if (!some.length) { box.replaceChildren(h('p', { class: 'hint' }, empty)); return; }

    const W = Math.max(280, width - 26), H = 230, L = 26, R = 10, T = 12, B = 24;
    const top = Math.max(...some.flatMap((x) => x.values.slice(from)));
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((v) => top / v <= 5) || Math.ceil(top / 5), max = Math.ceil(top / step) * step;
    const X = (i) => (days.length > 1 ? L + (i * (W - L - R)) / (days.length - 1) : (L + W - R) / 2), Y = (v) => T + (1 - v / max) * (H - T - B);
    const date = (d, o) => new Date(d + 'T12:00:00').toLocaleDateString(OPI18N.locale, o);
    const g = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': about });
    for (let v = 0; v <= max; v += step) g.append(sv('line', { class: 'grid', x1: L, x2: W - R, y1: Y(v), y2: Y(v) }), sv('text', { x: L - 6, y: Y(v) + 4, 'text-anchor': 'end' }, show(v)));
    const every = Math.ceil(days.length / Math.max(2, Math.floor((W - L) / 58)));
    days.forEach((d, i) => { if ((days.length - 1 - i) % every === 0) g.append(sv('text', { x: X(i), y: H - 6, 'text-anchor': days.length > 1 && i === days.length - 1 ? 'end' : 'middle' }, date(d, { day: 'numeric', month: 'short' }))); });
    const at = sv('line', { class: 'cross', y1: T, y2: H - B });
    g.append(at);
    // The grey ones first, the strongest over them, the picked one on top.
    const order = [...some].reverse().sort((x, y) => (x.id === graph.line) - (y.id === graph.line));
    for (const x of order) {
      const v = x.values.slice(from), cls = `${x.cls}${graph.line ? (graph.line === x.id ? ' picked' : ' dim') : ''}`;
      const line = sv('g', { class: cls, 'data-line': x.id }, sv('polyline', { points: v.map((p, i) => `${X(i)},${Y(p)}`).join(' ') }));
      if (days.length <= 14) v.forEach((p, i) => line.append(sv('circle', { cx: X(i), cy: Y(p), r: 3 })));
      g.append(line);
    }
    // Point at a day (or tap it): who had how many.
    const tip = h('div', { class: 'graph-tip', role: 'status' });
    const point = (i) => {
      graph.day = i == null ? null : days[i];
      at.style.display = tip.style.display = i == null ? 'none' : '';
      if (i == null) return;
      at.setAttribute('x1', X(i)); at.setAttribute('x2', X(i));
      const rows = some.map((x) => [x, x.values[from + i]]).filter(([x, v]) => v || x.id === graph.line)
        .sort((a, b) => (b[0].id === graph.line) - (a[0].id === graph.line) || b[1] - a[1]);
      tip.replaceChildren(h('strong', {}, date(days[i], { weekday: 'short', day: 'numeric', month: 'short' })),
        ...rows.slice(0, 6).map(([x, v]) => h('span', { class: x.cls }, h('span', { class: 'key' }), h('span', { class: 'name' }, x.name), h('b', {}, show(v)))),
        rows.length > 6 ? h('span', {}, t('and {n} more', { n: rows.length - 6 })) : rows.length ? '' : h('span', {}, none || t('Nobody')));
      tip.classList.toggle('left', X(i) > W / 2);
    };
    const near = (e) => { const r = g.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W; return Math.max(0, Math.min(days.length - 1, Math.round(((px - L) / (W - L - R)) * (days.length - 1)))); };
    // The lines under a press, the ones drawn on top first; a finger's width of room.
    const under = (e) => {
      const r = g.getBoundingClientRect(), k = W / r.width, px = (e.clientX - r.left) * k, py = (e.clientY - r.top) * k;
      const far = (x) => {
        const p = x.values.slice(from).map((v, i) => [X(i), Y(v)]);
        if (p.length === 1) return Math.hypot(px - p[0][0], py - p[0][1]);
        return Math.min(...p.slice(1).map(([bx, by_], i) => {
          const [ax, ay] = p[i], dx = bx - ax, dy = by_ - ay, along = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
          return Math.hypot(px - ax - along * dx, py - ay - along * dy);
        }));
      };
      const all = some.map((x) => [x.id, far(x)]), least = Math.min(...all.map(([, d]) => d));
      return least > 16 ? [] : all.filter(([, d]) => d < least + 2).map(([id]) => id);
    };
    // Pressing a line picks its source; pressed again, the next one lying there, and after the last none.
    g.addEventListener('click', (e) => {
      const ids = under(e);
      if (!ids.length) return;
      graph.line = ids[ids.indexOf(graph.line) + 1] || null;
      draw();
    });
    g.addEventListener('pointermove', (e) => { point(near(e)); g.style.cursor = under(e).length ? 'pointer' : ''; });
    g.addEventListener('pointerdown', (e) => point(near(e)));
    g.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') point(null); });
    box.replaceChildren(h('div', { class: 'graph-area' }, g, tip));
    point(days.includes(graph.day) ? days.indexOf(graph.day) : null);
  }
  draw();
  return [h('section', { 'data-graph': which },
    adminTitle(title), head || null,
    hint ? h('p', { class: 'hint' }, hint) : null,
    h('div', { class: 'graph-periods', role: 'group', 'aria-label': title }, chips),
    box, list,
    note && lines.length ? h('p', { class: 'hint small' }, note) : null)];
}

/** The sources in the downloads graph, the most used first: the first ones have a colour of their own. */
function byDownloads(s) {
  const { sites } = s.downloads, by = Object.fromEntries(s.sites.map((x) => [x.id, x]));
  const sum = (id) => (sites[id] || []).reduce((n, v) => n + v, 0), month = (id) => by[id]?.month || 0;
  // Colours go by people in the whole 30 days, as the list does, so they stay when the period changes.
  return app.catalog.filter((x) => sum(x.id)).sort((x, y) => month(y.id) - month(x.id) || sum(y.id) - sum(x.id) || x.name.localeCompare(y.name));
}
/** People who downloaded, a line per source. */
function downloadsSection(s, width) {
  const { days, sites } = s.downloads, by = Object.fromEntries(s.sites.map((x) => [x.id, x]));
  const lines = byDownloads(s).map((x, i) => ({ id: x.id, name: x.short || x.name, lang: x.lang, cls: i < LINES ? `line-${i + 1}` : 'line-rest', values: sites[x.id], week: by[x.id]?.week, month: by[x.id]?.month || 0 }));
  return lineGraph('downloads', { title: t('Downloads'), hint: t('People who downloaded from each source, by day.'), about: t('People who downloaded from each source, by day.'),
    empty: t('Nobody downloaded in this time.'), days, lines, note: t('The number is people in the whole period, each once. Tap a source or a line to pick it out.') }, width);
}

/** People who synced, an account once however many devices it's on: all, signed in and not. */
function peopleSection(s, width) {
  const { days, users, anon } = s.peopleDays, { week, month } = s.people;
  const line = (id, name, n, values, of) => ({ id, name, cls: `line-${n}`, values, week: of(week), month: of(month) });
  return lineGraph('people', { title: t('People who synced'), about: t('People who synced, by day.'), empty: t('Nobody synced in this time.'), days, lines: [
    line('all', t('Total'), 1, users.map((n, i) => n + anon[i]), (p) => p.users + p.anon),
    line('users', t('With an account'), 2, users, (p) => p.users),
    line('anon', t('Without an account'), 3, anon, (p) => p.anon),
  ] }, width);
}

/** Requests to the server, and what limits per address would have refused (they only count, for now). */
function trafficSection(s, num) {
  if (!s) return [];
  const row = (label, x) => h('tr', {}, h('td', {}, label), ['today', 'week', 'month'].map((f) => h('td', {}, num(x[f]))));
  const LIMIT = { general: t('Pages, articles and pictures, a minute'), search: t('Searches, a minute'), work: t('Episodes and whole articles asked for, a minute'), media: t('Audio and video downloads at once') };
  return [
    adminTitle(t('Requests')),
    h('div', { class: 'panel' }, h('table', { class: 'stats traffic' },
      h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, t('Today')), h('th', {}, t('7 days')), h('th', {}, t('30 days')))),
      h('tbody', {}, row(t('All'), s.all), row(t('From syncs'), s.sync), row(t('From bots and scripts that say so'), s.bots)))),
    h('h3', { class: 'stats-sub' }, t('Limits on trial')),
    h('p', { class: 'hint' }, t('Nothing is refused: this counts what limits per address would refuse outside syncs, in 30 days.')),
    h('div', { class: 'panel' }, h('table', { class: 'stats limits' },
      h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, t('Limit')), h('th', {}, t('Highest')), h('th', {}, t('Over it')))),
      h('tbody', {}, s.limits.map((l) => h('tr', {}, h('td', {}, LIMIT[l.kind] || l.kind), h('td', {}, num(l.limit)), h('td', {}, num(l.peak)), h('td', {}, num(l.over))))))),
    h('p', { class: 'hint small' }, t('Syncs would have no limits. With them, {n} of their requests would have been over.', { n: s.syncOver.month.toLocaleString(OPI18N.locale) })),
  ];
}

/** A log line in words: "Downloaded: <title>", "Run: 3 new articles", "Download failed: <title>". */
function logText(s, l) {
  const n = Number(l.detail) || 0;
  const [feedWhy, listed] = l.event === 'feed-failed' ? String(l.detail || '').split('; ') : [];
  const label = {
    run: (s.kind || 'news') === 'news' ? t.n(n, 'Run: {n} new article', 'Run: {n} new articles') : t.n(n, 'Run: {n} new episode', 'Run: {n} new episodes'),
    'run-failed': t('Run failed'), downloaded: t('Downloaded'), 'download-failed': t('Download failed'),
    skipped: t('Article left out'), 'smaller-failed': t('Smaller versions failed'), short: t('Too short (Shorts), left out'),
    later: t('Live or upcoming: later'), 'not-audio': t('Not mp3 or m4a, left out'), 'list-failed': t('Could not list its videos'),
    'feed-failed': t('Feed failed: used the list of {n} videos', { n: listed || '?' }), whole: t('Whole article got'), 'whole-blocked': t('Whole article blocked'),
  }[l.event] || l.event;
  const why = l.event === 'feed-failed' ? feedWhy : l.event === 'run' ? null : l.detail;
  return [label, l.title ? `: ${l.title}` : '', why ? ` (${why})` : ''].join('');
}

/** A source's log in the admin area: its runs, downloads and failures, newest first (opened on demand). */
function sourceLogBox(s) {
  const list = h('div', { class: 'source-log', hidden: true });
  const btn = h('button', { class: 'linkbtn', type: 'button' }, t('Logs'));
  btn.onclick = async () => {
    if (!list.hidden) { list.hidden = true; btn.textContent = t('Logs'); return; }
    list.hidden = false; btn.textContent = t('Hide logs');
    list.replaceChildren(h('small', {}, t('Loading…')));
    let lines;
    try {
      const r = await fetch(`api/admin/sources/${encodeURIComponent(s.id)}/log`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      lines = (await r.json()).lines;
    } catch { list.replaceChildren(h('small', { class: 'err' }, t('Could not load it from the server.'))); return; }
    if (!lines.length) { list.replaceChildren(h('small', {}, t('Nothing logged yet.'))); return; }
    list.replaceChildren(h('ul', {}, lines.map((l) => h('li', { class: l.ok === false ? 'bad' : l.ok ? 'good' : '' },
      h('span', { class: 'log-when' }, when(l.at)),
      h('span', { class: 'log-text' }, logText(s, l)),
      h('span', { class: 'log-meta' }, [l.why ? t(WHY_LABEL[l.why] || l.why) : null, l.bytes ? mb(l.bytes) : null,
        l.seconds ? t('{n} s', { n: l.seconds }) : null].filter(Boolean).join(' · '))))));
  };
  return { btn, list }; // the link goes with the row's other links, the lines under them
}

const WHY_LABEL = { run: 'Scheduled run', import: 'First import', request: 'Asked for by a device', crawl: 'Background crawl' };
/** One download's step: "Downloading 40 of 139 MB", "Making smaller versions (1 of 2)". */
function workStep(w) {
  if (w.phase === 'converting') return t('Making smaller versions ({n} of {total})', { n: (w.step ?? 0) + 1, total: w.steps || 2 });
  if (w.phase === 'downloading') return w.total ? t('Downloading {got} of {size}', { got: mb(w.bytes), size: mb(w.total) })
    : w.bytes ? t('Downloading {got}', { got: mb(w.bytes) }) : t('Downloading…');
  return t('Starting…');
}

/** Admin Overview: what the server is downloading or converting now, and what waits. */
function activitySection(a) {
  if (!a) return [];
  const runs = [a.runs?.news ? t('News run') : null, a.runs?.media ? t('Media run (podcasts and videos)') : null].filter(Boolean);
  const imports = a.importing.filter((i) => !a.now.some((w) => w.siteId === i.id));
  const items = [
    ...a.now.map((w) => h('div', { class: 'row work' },
      h('span', { class: 'label' },
        h('span', {}, h('span', { class: 'pending-icon' }, svg(CLOCK)), w.title || w.id),
        h('small', {}, [w.site, t(WHY_LABEL[w.why] || w.why), w.startedAt ? t('started {when}', { when: ago(w.startedAt) }) : null].filter(Boolean).join(' · ')),
        h('small', { class: 'work-step' }, workStep(w))))),
    ...imports.map((i) => h('div', { class: 'row work' }, h('span', { class: 'label' }, h('span', {}, i.site), h('small', {}, t('First import: reading its feed…'))))),
    ...a.waiting.map((e, n) => h('div', { class: 'row work waiting' }, h('span', { class: 'label' }, h('span', {}, e.title),
      h('small', {}, [e.site, t('{pos} in line', { pos: OPI18N.ordinal(n + 1) })].join(' · '))))),
  ];
  return [
    adminTitle(t('Server is working on')),
    items.length || runs.length ? h('div', { class: 'panel' }, ...items,
      runs.length ? h('div', { class: 'row' }, h('span', { class: 'label' }, h('small', {}, runs.join(' · ')))) : null)
      : h('p', { class: 'hint' }, t('Nothing: no downloads or runs right now.')),
  ].filter(Boolean);
}

/** Stats: articles and episodes read per period, by how many people, and of which sources by day. The server keeps them for 30 days. */
function readsSection({ reads: s, readDays, ...rest }, width) {
  if (!s?.month.read) return [];
  const tile = (p, label) => h('div', { class: 'tile' }, h('b', {}, p.read.toLocaleString(OPI18N.locale)), h('span', {}, label), h('span', { class: 'tile-note' }, t.n(p.people, '{n} person', '{n} people')));
  const head = h('div', { class: 'tiles reads' }, tile(s.today, t('today')), tile(s.week, t('7 days')), tile(s.month, t('30 days')));
  const sum = (v) => v.reduce((n, x) => n + x, 0), { days, sites } = readDays, known = new Map(app.catalog.map((x) => [x.id, x])), others = days.map(() => 0);
  const lines = [];
  for (const [id, values] of Object.entries(sites)) {
    const x = known.get(id);
    if (x) lines.push({ id, name: x.short || x.name, lang: x.lang, values });
    else values.forEach((v, i) => { others[i] += v; });
  }
  lines.sort((x, y) => sum(y.values) - sum(x.values) || x.name.localeCompare(y.name));
  // The most read have a colour: the one they have among the downloads, or one that is free.
  const top = lines.slice(0, LINES), theirs = byDownloads(rest).slice(0, LINES).map((x) => x.id), n = new Map(top.map((x) => [x, theirs.indexOf(x.id) + 1]));
  const free = Array.from({ length: LINES }, (_, i) => i + 1).filter((i) => ![...n.values()].includes(i));
  for (const x of lines) x.cls = n.has(x) ? `line-${n.get(x) || free.shift()}` : 'line-rest';
  if (sum(others)) lines.push({ id: 'others', name: t('Sources of other people'), cls: 'line-rest', values: others });
  for (const x of lines) { x.week = sum(x.values.slice(-7)); x.month = sum(x.values); }
  const about = t('Articles and episodes read of each source, by day.');
  return lineGraph('reads', { title: t('Read'), head, hint: about, about, empty: t('Nothing was read in this time.'), none: t('Nothing'), days, lines, note: t('The number is for the whole period. Tap a source or a line to pick it out.') }, width);
}

/** Stats: "Should more people read this?" reactions per period, 👍 and 👎. */
function votesSection(v) {
  if (!v?.total) return [];
  const tile = (p, label) => h('div', { class: 'tile' }, h('b', {}, String(p.up + p.down)), h('span', {}, label),
    h('span', { class: 'tile-note' }, `👍 ${p.up} · 👎 ${p.down}`));
  return [
    adminTitle(t('Reactions')),
    h('div', { class: 'tiles pairs' }, tile(v.today, t('today')), tile(v.week, t('7 days')), tile(v.month, t('30 days')), tile(v.total, t('ever'))),
  ];
}
