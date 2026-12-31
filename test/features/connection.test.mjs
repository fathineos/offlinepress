// The connection lost, back, silent, and from Wi-Fi to mobile data or the other way, in the middle of things.
import { feature, assert } from '../lib.mjs';

/** Choose the sources, with a connection the test can name ('wifi', 'cellular'): browsers on a computer don't say. */
const ready = (app, sites, more = {}) => app.eval(async ([sites, more]) => {
  window.net = Object.assign(new EventTarget(), { type: 'wifi' });
  Object.defineProperty(navigator, 'connection', { value: net, configurable: true });
  net.addEventListener('change', OPSync.resumePicks); // as app.js does with a real one
  await OPDB.saveSettings({ sites, inlineImageDays: 0, keepEpisodes: 1, keepVideos: 1, ...more });
}, [sites, more]);
/** From one network to the other: what was open breaks. */
const change = async (app, type) => { await app.eval((t) => { net.type = t; net.dispatchEvent(new Event('change')); }, type); app.line.drop(); };
const lose = async (app) => { app.line.cut(); await app.context.setOffline(true); };
const back = async (app) => { app.line.restore(); await app.context.setOffline(false); };
const start = (app) => app.eval(() => { window.at = null; window.done = OPSync.run({ onProgress: (p) => { window.at = { ...p }; } }).catch((e) => ({ failed: e.message })); });
const ended = (app) => app.eval(() => window.done);
const sync = async (app) => { await start(app); return ended(app); };
const synced = (app) => app.eval(async () => !!(await OPDB.getMeta('lastSync', null)));
/** Once this much of an episode is here. */
const halfway = (app, bytes = 100e3) => app.page.waitForFunction((n) => window.at?.phase === 'media' && window.at.bytes > n, bytes, { polling: 20 });
const askedFor = (app, what) => app.line.asked.filter((x) => x.includes(what));
/** Once, when something like `what` is asked for, for the nth time. */
const whenAsked = (app, what, run, nth = 1) => new Promise((ok, fail) => { let n = 0; app.line.whenAsked = (x) => { if (x.includes(what) && ++n === nth) Promise.resolve(run()).then(ok, fail); }; });

/** Everything a sync on a good line brings is here, once, and every episode is as on the server. */
async function whole(app, articles, episodes = 0) {
  const r = await app.eval(async () => {
    const all = await OPDB.listArticles(), pictures = [...new Set((await OPDB.allArticles()).flatMap(OPSync.imagesOf))], missing = [], wrong = [];
    const hash = async (r) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer()))].join();
    for (const p of pictures) if (!(await caches.match(p))) missing.push(p);
    for (const a of all.filter((x) => x.media)) {
      const here = await caches.match(a.media.url);
      if (!here) missing.push(a.media.url);
      else if (await hash(here) !== await hash(await fetch(OPSync.withQuality(a.media.url, await OPDB.getSettings()), { cache: 'no-store' }))) wrong.push(a.media.url);
    }
    return { n: all.length, missing, wrong };
  });
  assert.deepEqual(r, { n: articles + episodes, missing: [], wrong: [] });
}
const over = { line: true };

feature('connection: lost while asking for articles', over, async (app) => {
  await ready(app, ['morning', 'evening']);
  const cut = whenAsked(app, 'articles/batch', () => lose(app));
  const r = await sync(app); await cut;
  assert.ok(r.failed, 'it says so'); assert.equal(await synced(app), false, 'not said to be synced');
  await back(app);
  assert.equal((await sync(app)).added, 10); await whole(app, 10);
});

feature('connection: lost during the pictures', over, async (app) => {
  await ready(app, ['morning', 'evening']);
  app.line.speed = 20e3;
  const cut = whenAsked(app, '/img/', () => lose(app), 2);
  const r = await sync(app); await cut;
  assert.ok(r.failed, 'it says so'); assert.equal((await app.articles()).length, 10, 'the articles are here to read'); assert.equal(await synced(app), false);
  app.line.speed = 0; await back(app); await sync(app); await whole(app, 10);
});

feature('connection: lost during an episode', over, async (app) => {
  await ready(app, ['talks', 'clips']);
  app.line.speed = 300e3; await start(app); await halfway(app); await lose(app);
  assert.ok((await ended(app)).failed); assert.equal(await synced(app), false);
  assert.equal(await app.eval(async () => (await Promise.all((await OPDB.listArticles()).map(OPSync.isMediaCached))).filter(Boolean).length), 0, 'no half of one is kept as whole');
  app.line.speed = 0; await back(app); assert.equal((await sync(app)).media, 2); await whole(app, 0, 2);
});

feature('connection: from Wi-Fi to mobile data during an episode', over, async (app) => {
  await ready(app, ['talks', 'clips'], { wifiOnly: true });
  app.line.speed = 300e3; await start(app); await halfway(app);
  app.line.asked.length = 0; await change(app, 'cellular');
  let r = await ended(app);
  assert.deepEqual([r.media, r.mediaSkipped], [0, 2]); assert.deepEqual(askedFor(app, '/media/'), [], 'none is asked for on mobile data');
  app.line.speed = 0; r = await sync(app);
  assert.equal(r.mediaSkipped, 2); assert.deepEqual(askedFor(app, '/media/'), [], 'nor by another sync there');
  await change(app, 'wifi'); assert.equal((await sync(app)).media, 2); await whole(app, 0, 2);
});

feature('connection: episodes on mobile data too', over, async (app) => {
  await ready(app, ['talks', 'clips'], { wifiOnly: false });
  app.line.speed = 300e3; await start(app); await halfway(app);
  app.line.speed = 0; await change(app, 'cellular');
  const r = await ended(app);
  assert.deepEqual([r.media, r.errors], [2, []], 'the same sync goes on over mobile data'); await whole(app, 0, 2);
});

feature('connection: from mobile data to Wi-Fi', over, async (app) => {
  await ready(app, ['morning', 'talks'], { wifiOnly: true });
  await app.eval(() => { net.type = 'cellular'; });
  app.line.speed = 20e3;
  const moved = whenAsked(app, '/img/', () => { app.line.speed = 0; return change(app, 'wifi'); });
  const r = await sync(app); await moved;
  assert.deepEqual([r.media, r.errors], [1, []], 'Wi-Fi came in time for the episode'); assert.ok(askedFor(app, 'q=low').length, 'small pictures on mobile data');
  await whole(app, 6, 1);
});

for (const at of ['articles/batch', '/img/']) {
  feature(`connection: another network at ${at.replace(/\W+/g, ' ').trim()}`, over, async (app) => {
    await ready(app, ['morning', 'evening']);
    const moved = whenAsked(app, at, () => change(app, 'cellular'));
    const r = await sync(app); await moved;
    assert.deepEqual([r.failed, r.errors], [undefined, []], 'it goes on'); await whole(app, 10);
  });
}

// Connected to Wi-Fi, but it leads nowhere (a hotel's, a train's).
feature('connection: Wi-Fi without internet', { ...over, sources: ['morning'] }, async ({ page, line, eval: run, articles, shot }) => {
  const last = () => run(async () => (await OPDB.getMeta('lastSync')).at), before = await last();
  line.cut();
  await page.click('#sync-btn');
  await page.locator('.note-bar[data-kind=brief]', { hasText: 'Sync failed' }).waitFor();
  await shot('connection-sync-failed');
  await page.waitForFunction(() => !OPSync.running && !document.querySelector('#sync-btn.spinning'));
  assert.equal((await articles()).length, 6); assert.equal(await last(), before, 'the last sync is still the one that worked');
  line.restore();
  await page.click('#sync-btn');
  await page.locator('.note-bar[data-kind=brief]', { hasText: 'Already up to date' }).waitFor();
});

// A line that says nothing more: given up after a while, not waited for forever.
feature('connection: silence', over, async (app) => {
  await ready(app, ['talks']); await app.eval(() => { OPSync.patience = 1500; });
  app.line.speed = 300e3; await start(app); await halfway(app); app.line.silent = true;
  const r = await Promise.race([ended(app), new Promise((ok) => setTimeout(ok, 15e3, 'still waiting'))]);
  assert.match(r.errors?.[0] || String(r), /no answer/);
  app.line.silent = false; app.line.speed = 0; app.line.drop();
  await sync(app); await whole(app, 0, 1);
});

// In and out of tunnels: whatever it took, in the end all is here, once and whole.
feature('connection: coming and going', over, async (app) => {
  await ready(app, ['morning', 'evening', 'talks', 'clips'], { wifiOnly: false });
  app.line.speed = 600e3;
  let on = true, seed = 7; const luck = (n) => (seed = (seed * 48271) % 2147483647) % n, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const trip = (async () => {
    for (let i = 0; i < 10; i++) {
      await wait(80 + luck(420));
      if (luck(2)) { await lose(app); await wait(50 + luck(350)); await back(app); } else await change(app, luck(2) ? 'cellular' : 'wifi');
    }
    on = false;
  })();
  while (on) { await sync(app); await wait(30); }
  await trip; app.line.speed = 0;
  assert.deepEqual((await sync(app)).errors, []); await whole(app, 10, 2);
});

feature('connection: chosen episodes go on by themselves', over, async (app) => {
  const { page, line, shot } = app;
  await ready(app, ['talks'], { downloadMedia: false }); await sync(app);
  const id = await app.eval(async () => { const a = (await OPDB.listArticles())[0]; await OPDB.deleteWhere((x) => x.id === a.id); return a.id; });
  const state = (s) => page.waitForFunction(([id, s]) => (OPSync.pickState.get(id)?.state || 'none') === s, [id, s], { polling: 20 });
  line.speed = 150e3; await app.eval((id) => { OPSync.pick([id]); }, id); // before the page's player asks for the file
  await page.waitForFunction((id) => OPSync.pickState.get(id)?.bytes > 50e3, id, { polling: 20 });
  await app.go('#/e/' + id); await page.waitForSelector('.offline-status .btn');
  await lose(app); await state('waiting');
  await page.locator('.note-bar', { hasText: 'Waiting for a connection' }).waitFor(); await shot('connection-waiting');
  assert.deepEqual(await app.eval(() => OPDB.getMeta('picks', [])), [id], 'still wanted');
  line.speed = 0; await back(app); await state('none');
  await page.waitForSelector('.reader audio.player');
  await whole(app, 0, 1);
  // In a show's list.
  await app.go('#/show/talks');
  await page.waitForSelector('.ep-btn');
  await app.eval(() => { OPSync.pickState.set('a00'.padStart(24, '0'), { state: 'waiting' }); dispatchEvent(new Event('op-picks')); });
  await page.locator('.ep-wait', { hasText: 'Waiting for a connection' }).waitFor(); await shot('connection-waiting-list');
});

feature('connection: no sync by itself, votes sent later', { ...over, sources: ['evening'] }, async (app) => {
  const { page, line } = app;
  await lose(app); await page.click('#sync-btn');
  await page.locator('.note-bar[data-kind=brief]', { hasText: 'You are offline' }).waitFor();
  const id = (await app.articles()).at(-1).id;
  await app.eval((id) => OPSync.vote(id, 1), id);
  line.asked.length = 0; await back(app); await page.waitForTimeout(1500);
  for (const what of ['articles/batch', '/img/', '/media/']) assert.deepEqual(askedFor(app, what), []);
  assert.ok(askedFor(app, 'api/votes').length, 'the vote is sent');
  await app.eval((id) => OPSync.vote(id, 0), id);
});
