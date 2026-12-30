// The admin area's tabs: Overview, Requested sources, Sources. Loaded by app.js the first
// time the admin opens one; what it uses of the app comes with drawTab (`app`).
const OPI18N = self.OPI18N;
const PICTURE = 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01';
let app, h, t, svg, toast, render, route, ago, mb, refreshCatalog, KINDS, CLOCK, PLUS, WARN, SOURCE_ERROR_LABEL;
let statsTimer = null;

/** Another page or tab is opened: no more refreshing this one. */
export const stop = () => clearInterval(statsTimer);

/** Fill `box` with a tab: overview, requests or sources. */
export async function drawTab(tab, box, from) {
  app = from; // its catalog is read each time: it changes
  ({ h, t, svg, toast, render, route, ago, mb, refreshCatalog, KINDS, CLOCK, PLUS, WARN, SOURCE_ERROR_LABEL } = from);
  const load = async (path) => {
    const r = await fetch(path, { cache: 'no-store' });
    if (r.status === 403 || r.status === 401) throw Object.assign(new Error('admin'), { admin: true });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  if (tab === 'overview') await statsTab(box);
  else if (tab === 'sources') await adminSourcesTab(box, await load('api/admin/sources'));
  else { const d = await load('api/admin/requests?all'); await adminRequestsTab(box, d.requests, d.failures || [], d.helper); }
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

/** Who gets the link: 'user', 'all', or null when it's closed. */
function askWho() {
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
    const user = h('button', { class: 'btn', type: 'button', onclick: () => end('user') }, t('For this user'));
    const back = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === back) close(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Who is it for?') },
        h('h3', {}, t('Who is it for?')),
        h('div', { class: 'sheet-choices' }, user,
          h('button', { class: 'btn', type: 'button', onclick: () => end('all') }, t('For everyone')),
          h('button', { class: 'btn secondary', type: 'button', onclick: close }, t('Cancel')))));
    document.body.append(back);
    addEventListener('keydown', key, true);
    addEventListener('hashchange', close);
    user.focus();
  });
}

/** Links people asked for: the reason it failed, their last tries, and add (that link or another) or decline. */
async function adminRequestsTab(box, list, failures, helper) {
  const pending = list.filter((r) => r.status === 'pending'), done = list.filter((r) => r.status !== 'pending');
  const STATUS = { added: t('Added'), declined: t('Declined'), cancelled: t('Cancelled by them') };
  const card = (r) => {
    const msg = h('p', { class: 'err', role: 'alert' });
    const link = h('input', { type: 'text', inputmode: 'url', value: r.input, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': t('Link or feed to add') });
    const note = h('input', { type: 'text', maxlength: 500 });
    // One added already (perhaps from another link than theirs), or a link to add now.
    const offered = app.catalog.filter((s) => !s.custom).sort((x, y) => x.name.localeCompare(y.name));
    const have = h('select', { onchange: () => { link.disabled = !!have.value; icon.check(); } }, h('option', { value: '' }, t('None: add the link below')),
      offered.map((s) => h('option', { value: s.id }, s.name)));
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
      msg.className = 'err';
      msg.textContent = `${t('Not added')}: ${out.error === 'limit' ? t('You can add up to {n} sources. Remove one to add another.', { n: out.max }) : t(SOURCE_ERROR_LABEL[out.error] || SOURCE_ERROR_LABEL.failed)}`;
    };
    const add = h('button', { class: 'btn', type: 'button', onclick: async () => {
      if (have.value) return act({ action: 'add', source: have.value, note: note.value }, add); // everyone has it already
      const who = await askWho();
      if (who) act({ action: 'add', everyone: who === 'all', url: link.value.trim(), note: note.value }, add);
    } }, t('Add'));
    const decline = h('button', { class: 'btn secondary', type: 'button', onclick: () => act({ action: 'decline', note: note.value }, decline) }, t('Decline'));
    // A suggested feed: from Apple's directory by itself, or from Claude when asked. It only fills in the form.
    const tip = h('div', { class: 'tip', role: 'status' });
    const ask = h('button', { class: 'linkbtn', type: 'button', disabled: !helper, onclick: () => askClaude() }, t('Check with Claude'));
    const showTip = (s) => {
      const busy = s && ['waiting', 'running'].includes(s.state);
      ask.disabled = busy || !helper;
      tip.replaceChildren(...(!s ? [] : busy ? [h('p', {}, h('span', { class: 'spin', 'aria-hidden': 'true' }), t('Claude is checking…'))]
        : s.state === 'failed' ? [h('p', {}, t('Claude couldn’t check it. Try again.')), s.why ? h('p', { class: 'hint small' }, s.why) : null]
          : [h('p', {}, h('strong', {}, s.by === 'apple' ? t('Found in Apple Podcasts') : { can_add: t('Claude: it can be added'), cannot_add: t('Claude: it can’t be added') }[s.verdict] || t('Claude: not sure')),
            s.name ? ` · ${s.name}` : null),
          s.why ? h('p', { class: 'hint small' }, s.why) : null,
          s.feed ? h('p', { class: 'hint small detail' }, s.feed) : null]).filter(Boolean));
      if (busy || !s?.feed || s.verdict !== 'can_add') return;
      if (s.have && !have.value) { have.value = s.have; have.dispatchEvent(new Event('change')); }
      else if (!s.have && link.value === r.input) { link.value = s.feed; icon.check(); }
    };
    const wait = async () => { // until Claude has answered, or the page is left
      for (;;) {
        await new Promise((done) => setTimeout(done, 2000));
        if (!tip.isConnected) return;
        try {
          const { suggestion: s } = await (await fetch(`api/admin/requests/${r.id}/check`, { cache: 'no-store' })).json();
          showTip(s);
          if (!['waiting', 'running'].includes(s?.state)) return;
        } catch { /* offline for a moment: ask again */ }
      }
    };
    const askClaude = async () => {
      showTip({ state: 'waiting' });
      let s;
      try { s = await (await fetch(`api/admin/requests/${r.id}/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: OPI18N.lang }) })).json(); } catch { s = { error: 'failed' }; }
      showTip(s.error ? { state: 'failed', why: s.error === 'helper' ? t('Its helper isn’t running on the computer.') : null } : s);
      if (!s.error) wait();
    };
    showTip(r.suggestion);
    if (['waiting', 'running'].includes(r.suggestion?.state)) wait();
    return h('div', { class: 'panel request' },
      h('p', {}, h('a', { href: /^https?:\/\//i.test(r.input) ? r.input : 'https://' + r.input, target: '_blank', rel: 'noopener noreferrer nofollow' }, r.input)),
      h('p', { class: 'hint small' }, `${when(r.created_at)} · ${t(SOURCE_ERROR_LABEL[r.error] || r.error)} · ${t.n(r.has, '{n} source of their own', '{n} sources of their own')}`),
      r.detail ? h('p', { class: 'hint small detail' }, r.detail) : null,
      r.tries?.length ? h('details', {}, h('summary', {}, t('Their last tries')), h('ul', { class: 'tries' }, r.tries.map((x) =>
        h('li', {}, `${when(x.at)} · ${x.input} · ${x.error || t('added')}${x.detail ? ` · ${x.detail}` : ''}`)))) : null,
      tip,
      h('p', { class: 'hint small' }, ask, helper ? null : ` · ${t('Its helper isn’t running on the computer.')}`),
      h('label', { class: 'field' }, h('span', {}, t('A source already here')), have),
      h('label', { class: 'field' }, h('span', {}, t('Link or feed to add')), link),
      icon.el,
      h('label', { class: 'field' }, h('span', {}, t('Message to them (optional)')), note),
      h('div', { class: 'actions' }, add, decline), msg);
  };
  box.replaceChildren(...[
    adminTitle(t('Waiting for you')),
    h('p', { class: 'hint' }, pending.length ? t.n(pending.length, '{n} link waits for you.', '{n} links wait for you.') : t('No links wait for you.')),
    ...pending.map(card),
    done.length ? adminTitle(t('Answered')) : null,
    done.length ? h('div', { class: 'panel' }, done.map((r) => h('div', { class: 'row' },
      h('span', { class: 'label' }, h('span', { class: 'wrap' }, r.input),
        h('small', {}, [STATUS[r.status] || r.status, r.status === 'added' ? app.catalog.find((s) => s.id === r.source_id)?.name : null, when(r.resolved_at || r.created_at), r.note].filter(Boolean).join(' · ')))))) : null,
    failures.length ? adminTitle(t('Other failed tries')) : null,
    failures.length ? h('p', { class: 'hint small' }, t('Links the server refused (robots.txt, limits, typos) and that didn’t become requests, in the last 30 days.')) : null,
    failures.length ? h('div', { class: 'panel' }, failures.map((f) => h('div', { class: 'row' },
      h('span', { class: 'label' }, h('span', { class: 'wrap' }, f.input),
        h('small', {}, `${when(f.at)} · ${t(SOURCE_ERROR_LABEL[f.error] || f.error)}`),
        f.detail ? h('small', { class: 'wrap detail' }, f.detail) : null)))) : null,
  ].filter(Boolean));
}

/** Every source: last sync and failure, what the server holds, who uses it. */
async function adminSourcesTab(box, data) {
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
  const row = (s) => h('div', { class: 'row' + (s.lastError ? ' failing' : '') },
    h('span', { class: 'label' },
      h('span', {}, s.name, s.custom ? h('small', { class: 'tag' }, t.n(s.accounts, '{n} account', '{n} accounts')) : null,
        s.limited ? h('small', { class: 'tag limited' }, s.browser ? t('Browser permitted') : t('Limited access')) : null,
        ...(s.resting || []).map((r) => h('small', { class: 'tag limited', title: r.key },
          t('{site} resting until {time}', { site: r.key, time: new Date(r.until).toLocaleString(OPI18N.locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })))),
      busy(s),
      s.lastError ? h('small', { class: 'err' }, `${t('Failed')} ${ago(s.lastRun)}: ${s.lastError}${s.lastOk ? ` · ${t('last worked {when}', { when: ago(s.lastOk) })}` : ''}`) : null,
      h('small', {}, [`${t('Last sync')}: ${s.lastOk ? ago(s.lastOk) : '–'}`,
        `${t('Stored')}: ${num(s.stored)}${s.kind === 'podcast' && s.listed ? ` / ${num(s.listed)}` : ''}`,
        `${t('Ever added')}: ${num(s.addedTotal)}`].join(' · ')),
      h('small', {}, `${t('People')}: ${t('{n} in 7 days', { n: s.devices.week })} · ${t('{n} in 30 days', { n: s.devices.month })}`),
      ...((log) => [h('div', { class: 'row-actions' }, log.btn, s.custom ? makeDefault(s) : null, s.limited ? permit(s) : null), log.list])(sourceLogBox(s))));
  box.replaceChildren(
    adminTitle(t('Add a default source')),
    addDefaultSource(),
    adminTitle(t('Sync status')),
    h('p', { class: 'hint' }, [
      failing ? t.n(failing, '{n} source failed its last sync.', '{n} sources failed their last sync.') : t('Every source synced fine last time.'),
      data.fetching ? null : t('This server does not sync on its own (staging).'),
    ].filter(Boolean).join(' ')),
    ...['news', 'podcast', 'video'].flatMap((k) => {
      const list = data.sources.filter((s) => s.kind === k).sort(order);
      return list.length ? [h('h3', { class: 'section-title stats-sub' }, KIND_LABEL[k]),
        h('div', { class: 'panel' }, list.map(row))] : [];
    }));
  // While the server works on something, follow it (every 10 seconds, as Overview does).
  if (work.now.length || work.importing.length) {
    clearInterval(statsTimer);
    statsTimer = setInterval(async () => {
      const r = route();
      if (r.name !== 'admin' || r.tab !== 'sources') { clearInterval(statsTimer); return; }
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('api/admin/sources', { cache: 'no-store' });
        if (res.ok && box.isConnected) { clearInterval(statsTimer); await adminSourcesTab(box, await res.json()); }
      } catch { /* next time */ }
    }, 10e3);
  }
}

/**
 * The admin adds a default source: any link people may add, offered to everyone
 * (not in anyone's own list, no limits). One people added already becomes the default.
 */
function addDefaultSource() {
  const icon = iconPicker(() => (ok() ? { url: link.value.trim() } : null));
  const msg = h('p', { class: 'err', role: 'alert' });
  const link = h('input', { type: 'text', name: 'default-source', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: t('Paste a link'), 'aria-label': t('Link of the source') });
  const go = h('button', { class: 'icon-btn send', type: 'submit', disabled: true, title: t('Add source'), 'aria-label': t('Add source') }, svg(PLUS));
  const ok = () => /\S+\.\S+/.test(link.value.trim()) && !/\s/.test(link.value.trim());
  icon.check();
  link.addEventListener('input', () => { go.disabled = !ok(); icon.check(); if (msg.classList.contains('warn')) msg.replaceChildren(); });
  const send = async (ignoreRobots = false) => {
    if (!ok()) return;
    go.disabled = link.disabled = true;
    msg.className = 'hint'; msg.textContent = t('Looking for its feed…');
    let r;
    try {
      const res = await fetch('api/admin/sources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: link.value.trim(), ...(ignoreRobots ? { ignoreRobots } : {}) }) });
      r = await res.json();
    } catch { r = { error: navigator.onLine ? 'failed' : 'offline' }; }
    link.disabled = false; go.disabled = !ok();
    msg.className = 'err';
    if (r.error === 'robots') {
      msg.className = 'hint warn';
      msg.replaceChildren(h('span', { class: 'warn-icon' }, svg(WARN)), h('span', {}, `${t(SOURCE_ERROR_LABEL.robots)} `,
        h('button', { class: 'linkbtn', type: 'button', onclick: () => send(true) }, t('Add anyway'))));
      return;
    }
    if (!r.source) { msg.textContent = t(SOURCE_ERROR_LABEL[r.error] || SOURCE_ERROR_LABEL.failed); return; }
    let iconFailed = false;
    if (icon.picked()) {
      iconFailed = !await saveIcon(r.source, icon.picked());
      if (!iconFailed) await refreshCatalog(); // home's circles show it at once
    }
    msg.textContent = '';
    toast(iconFailed ? t('{name} was added, but its icon could not be saved. Add its link again with the icon.', { name: r.name })
      : r.builtin && icon.picked() ? t('{name} has a new icon', { name: r.name })
      : r.builtin ? t('{name} is a default source already', { name: r.name })
      : r.madeDefault ? t('{name} is a default source now', { name: r.name })
      : t('Added {name} as a default source: its first articles are on their way', { name: r.name }));
    await render();
  };
  return h('form', { class: 'signin admin-add', onsubmit: (e) => { e.preventDefault(); send(); } },
    h('span', { class: 'inline-send' }, link, go),
    icon.el, msg);
}

/** Send a picked icon to the server, for a default source. */
async function saveIcon(source, picture) {
  try { return (await fetch(`api/admin/sources/${encodeURIComponent(source)}/logo`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: picture })).ok; } catch { return false; }
}

/**
 * A source's icon, chosen from this device or made from the publisher's own picture: shown
 * round, as it will be. picked() is the picture to send, or null. `target()`: what to make it
 * for ({url} or {source}), or null when there's no link yet.
 */
function iconPicker(target) {
  let blob = null;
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
  remove.onclick = () => { blob = null; err.textContent = ''; show(null); };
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
        if (!r.ok) throw new Error('HTTP ' + r.status);
        made = { for: key, images: (await r.json()).images, next: 0 };
      }
      const bytes = Uint8Array.from(atob(made.images[made.next++ % made.images.length]), (c) => c.charCodeAt(0));
      await use(new Blob([bytes], { type: 'image/png' }));
    } catch { err.textContent = t('No picture found for it. Choose one yourself.'); }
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
  return { el, check, picked: () => blob };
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
    const by = Object.fromEntries(s.sites.map((x) => [x.id, x]));
    const d = s.devices;
    const tile = (n, label) => h('div', { class: 'tile' }, h('b', {}, String(n)), h('span', {}, label));
    const head = h('tr', {}, h('th', {}, t('Source')), h('th', {}, t('Today')), h('th', {}, t('7 days')), h('th', {}, t('30 days')), h('th', {}, t('Total')));
    const sections = KINDS.map(([k, label]) => {
      const list = app.catalog.filter((x) => (x.kind || 'news') === k)
        .sort((x, y) => (by[y.id]?.total || 0) - (by[x.id]?.total || 0) || x.name.localeCompare(y.name));
      if (!list.length) return null;
      const sum = (f) => s.kinds?.[k]?.[f] ?? 0; // each person once, however many sources they use
      return [
        h('h3', { class: 'stats-kind' }, label),
        h('div', { class: 'panel' }, h('table', { class: 'stats' },
          h('thead', {}, head.cloneNode(true)),
          h('tbody', {}, list.map((x) => h('tr', {},
            h('td', { lang: x.lang }, x.short || x.name),
            ['today', 'week', 'month', 'total'].map((f) => h('td', {}, num(by[x.id]?.[f])))))),
          h('tfoot', {}, h('tr', {}, h('td', {}, t('All')), ['today', 'week', 'month', 'total'].map((f) => h('td', {}, num(sum(f)))))))),
      ];
    });
    box.replaceChildren(
      h('div', { class: 'tiles' },
        h('div', { class: 'tile now' + (s.syncingNow ? ' live' : '') }, h('b', {}, String(s.syncingNow)),
          h('span', {}, s.syncingNow === 1 ? t('device syncing now') : t('devices syncing now')), syncEnd(s)),
        h('div', { class: 'tile now' }, h('b', {}, String(s.waiting ?? 0)), h('span', {}, [t('waiting in line'), s.typicalSyncSeconds ? t('a sync takes about {n} min', { n: Math.max(1, Math.round(s.typicalSyncSeconds / 60)) }) : null].filter(Boolean).join(' · ')))),
      ...activitySection(s.activity),
      ...peopleSection(s, d, tile),
      ...votesSection(s.votes),
      ...trafficSection(s.traffic, num),
      adminTitle(t('Downloads')),
      h('p', { class: 'hint' }, t('People who downloaded from each source. “All” counts each person once.')),
      ...sections.flat().filter(Boolean),
      h('p', { class: 'hint small' }, t('Updated {time} · refreshes every 10 seconds. Devices are counted by a random id the app makes; nothing else about them is stored.', { time: new Date(s.serverTime).toLocaleTimeString(OPI18N.locale) })));
  };
  await draw();
  statsTimer = setInterval(() => { if (document.visibilityState === 'visible') draw(); }, 10e3);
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
  const btn = h('button', { class: 'linkbtn', type: 'button' }, t('Log'));
  btn.onclick = async () => {
    if (!list.hidden) { list.hidden = true; btn.textContent = t('Log'); return; }
    list.hidden = false; btn.textContent = t('Hide log');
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

/**
 * Stats: people who synced, an account once however many devices it's on, split into
 * signed in and not; devices as before when the server doesn't count people yet.
 */
function peopleSection(s, d, tile) {
  if (!s.people) return [adminTitle(t('Devices that synced')),
    h('div', { class: 'tiles' }, tile(d.today, t('today')), tile(d.week, t('7 days')), tile(d.month, t('30 days')), tile(d.total, t('ever')))];
  const cell = (p, label) => h('div', { class: 'tile' }, h('b', {}, String(p.users + p.anon)), h('span', {}, label),
    h('span', { class: 'tile-note' }, t('{users} signed in · {anon} not', { users: p.users, anon: p.anon })));
  const P = s.people;
  return [
    adminTitle(t('People who synced')),
    h('div', { class: 'tiles pairs' }, cell(P.today, t('today')), cell(P.week, t('7 days')), cell(P.month, t('30 days')), cell(P.total, t('ever'))),
  ];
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
