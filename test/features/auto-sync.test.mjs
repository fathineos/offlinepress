// "Sync automatically": every so many hours, quietly; and never when it's off.
import { feature, assert, BROWSER } from '../lib.mjs';

const over = { line: true };
const HOUR = 3600e3;
/** Sources chosen, and the last sync this many hours ago (null: none yet). */
const ready = (app, syncEvery, hoursAgo, more = {}) => app.eval(async ([syncEvery, hoursAgo, more]) => {
  await OPDB.setMeta('swipeHintArrow', 1);
  await OPDB.saveSettings({ sites: ['morning', 'evening'], syncEvery, inlineImageDays: 0, keepEpisodes: 1, keepVideos: 1, ...more });
  if (hoursAgo != null) await OPDB.setMeta('lastSync', { at: Date.now() - hoursAgo * 3600e3 });
}, [syncEvery, hoursAgo, more]);
const reopen = async (app) => { app.line.asked.length = 0; await app.page.reload(); await app.page.waitForSelector('#view > *'); };
const asked = (app, what = 'articles/batch') => app.line.asked.filter((x) => x.includes(what)).length;
const lastSync = (app) => app.eval(async () => (await OPDB.getMeta('lastSync', null))?.at ?? null);
/** Until this gives something true in the page. (waitForFunction takes an async function's promise for true.) */
async function until(app, what, f, ms = 20e3) {
  for (const end = Date.now() + ms; !(await app.eval(f)); await app.page.waitForTimeout(50)) assert.ok(Date.now() < end, 'never came: ' + what);
}
const syncedNow = (app) => until(app, 'a sync', async () => !OPSync.running && (await OPDB.getMeta('lastSync', null))?.at > Date.now() - 60e3);
/** The place of the last sync on this device is free again: it leaves the server's line first. */
const free = (app) => app.eval(() => navigator.locks.request('op-sync', () => {}));
const notes = (app) => app.page.locator('.note-bar').count();
/** As the browser does it with the app closed. Only Chromium has it; elsewhere, the same function in the page. */
async function background(app) {
  if (BROWSER !== 'chromium') return app.eval(() => OPSync.inBackground());
  const cdp = await app.context.newCDPSession(app.page), found = new Promise((ok) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations[0] && ok(e.registrations[0])));
  await cdp.send('ServiceWorker.enable');
  const r = await found;
  await cdp.send('ServiceWorker.dispatchPeriodicSyncEvent', { origin: new URL(r.scopeURL).origin, registrationId: r.registrationId, tag: 'op-sync' });
}

feature('auto sync: off unless chosen, with its choices in Settings', over, async (app) => {
  assert.equal((await app.settings()).syncEvery, 0);
  await ready(app, 0, 100);
  await reopen(app); await app.page.waitForTimeout(3500);
  assert.equal(asked(app), 0); await background(app); await app.page.waitForTimeout(1000); assert.equal(asked(app), 0, 'nor with the app closed');
  await app.go('#/sites');
  const row = app.page.locator('label.row', { hasText: 'Sync automatically' }), choice = row.locator('select');
  assert.deepEqual(await choice.locator('option').allTextContents(), ['Off', 'Every hour', 'Every 4 hours', 'Every 12 hours', 'Every 24 hours']);
  await row.scrollIntoViewIfNeeded(); await app.shot('auto-sync-off');
  await choice.selectOption('4'); await syncedNow(app); // long due: at once
  assert.equal((await app.settings()).syncEvery, 4); assert.equal((await app.articles()).length, 10);
  assert.equal(await notes(app), 0); await app.shot('auto-sync-on');
});

feature('auto sync: when the app is opened, once it is time, without a message', over, async (app) => {
  await ready(app, 4, 3); await reopen(app); await app.page.waitForTimeout(3500);
  assert.equal(asked(app), 0, 'three hours of four');
  await ready(app, 4, 5); await reopen(app); await syncedNow(app); await app.page.waitForSelector('.item');
  assert.equal((await app.articles()).length, 10); assert.equal(await notes(app), 0, 'quiet');
  await reopen(app); await app.page.waitForTimeout(3500); assert.equal(asked(app), 0, 'not again until the next time');
});

feature('auto sync: not before the first sync by hand', over, async (app) => {
  await ready(app, 1, null); await reopen(app); await app.page.waitForTimeout(3500);
  assert.equal(asked(app), 0); await background(app); await app.page.waitForTimeout(800); assert.equal(asked(app), 0);
});

feature('auto sync: with the app closed', over, async (app) => {
  await ready(app, 12, 11); await reopen(app); await background(app); await app.page.waitForTimeout(1000); assert.equal(asked(app), 0, 'too early');
  await app.page.waitForTimeout(2500); await ready(app, 12, 13); await background(app); await syncedNow(app);
  assert.equal((await app.articles()).length, 10);
  if (BROWSER === 'chromium') await app.page.waitForSelector('.item', { timeout: 5000 });
  assert.equal(await notes(app), 0, 'an open page shows them, quietly');
});

feature('auto sync: opening the app keeps the browser\'s own turn, until it\'s off', over, async (app) => {
  // Browsers allow it to installed apps only: one that does, and remembers what it was asked.
  await app.context.addInitScript(() => {
    const note = (x) => localStorage.setItem('turns', JSON.stringify([...JSON.parse(localStorage.getItem('turns') || '[]'), x]));
    const periodicSync = { register: async (tag, o) => note(`${tag} every ${o.minInterval / 3600e3}`), unregister: async (tag) => note(`${tag} off`) };
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'periodicSync', { get: () => periodicSync, configurable: true });
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (p) => p.name === 'periodic-background-sync' ? { state: 'granted' } : query(p);
  });
  const turns = () => app.eval(() => JSON.parse(localStorage.getItem('turns') || '[]'));
  const opened = async () => { await app.eval(() => localStorage.removeItem('turns')); await reopen(app); await until(app, 'a turn', () => !!localStorage.getItem('turns')); await app.page.waitForTimeout(1500); return turns(); };
  await ready(app, 4, 1);
  for (let i = 0; i < 2; i++) assert.deepEqual(await opened(), ['op-sync every 4'], 'asked for, and never taken back');
  await app.go('#/sites'); const choice = app.page.locator('label.row', { hasText: 'Sync automatically' }).locator('select');
  await choice.selectOption('12'); await until(app, 'the new hours', () => localStorage.getItem('turns').includes('every 12'));
  await choice.selectOption('0'); await until(app, 'off', () => localStorage.getItem('turns').includes('off')); assert.equal((await turns()).at(-1), 'op-sync off');
  assert.deepEqual([...new Set(await opened())], ['op-sync off']);
});

feature('auto sync: connection lost midway, tried again an hour later', over, async (app) => {
  await ready(app, 1, 2); const before = await lastSync(app);
  app.line.speed = 20e3; let cut; const lost = new Promise((ok) => { cut = ok; });
  app.line.whenAsked = (x) => { if (x.includes('/img/')) { app.line.whenAsked = () => {}; app.line.cut(); app.context.setOffline(true).then(cut); } };
  await reopen(app); await lost; await app.page.waitForFunction(() => !OPSync.running);
  await app.page.waitForTimeout(500);
  assert.equal(await notes(app), 0, 'quiet'); assert.equal(await lastSync(app), before, 'not said to be synced');
  app.line.speed = 0; app.line.restore(); app.line.asked.length = 0; await app.context.setOffline(false); await app.page.waitForTimeout(2500);
  assert.equal(asked(app), 0, 'not over and over');
  await app.eval((h) => OPDB.setMeta('selfTried', Date.now() - 2 * h), HOUR); await reopen(app); await syncedNow(app);
  const missing = await app.eval(async () => { const out = []; for (const p of (await OPDB.allArticles()).flatMap(OPSync.imagesOf)) if (!(await caches.match(p))) out.push(p); return out; });
  assert.deepEqual(missing, [], 'the pictures it missed are here');
});

feature('auto sync: a silent line ends it, quietly', over, async (app) => {
  await ready(app, 1, 2); const before = await lastSync(app); await reopen(app);
  await app.eval(() => { OPSync.patience = 1000; }); app.line.silent = true;
  await until(app, 'a try', () => OPDB.getMeta('selfTried', 0)); await until(app, 'its end', () => !OPSync.running, 25e3); assert.ok(app.line.asked.length);
  assert.equal(await lastSync(app), before); assert.equal(await notes(app), 0); app.line.silent = false;
});

feature('auto sync: "Only on Wi-Fi" holds, also when the network changes midway', over, async (app) => {
  await ready(app, 1, 2, { sites: ['talks', 'clips'], wifiOnly: true });
  await app.eval(() => { window.net = Object.assign(new EventTarget(), { type: 'cellular' }); Object.defineProperty(navigator, 'connection', { value: net, configurable: true }); });
  app.line.asked.length = 0; assert.equal((await app.eval(() => OPSync.run({ auto: true }))).media, 0);
  assert.equal(asked(app, '/media/'), 0, 'no episode on mobile data');
  await free(app); app.line.speed = 300e3;
  await app.eval(() => { net.type = 'wifi'; window.done = OPSync.run({ auto: true, onProgress: (p) => { window.at = { ...p }; } }).catch((e) => ({ failed: e.message })); });
  await app.page.waitForFunction(() => window.at?.phase === 'media' && window.at.bytes > 100e3, null, { polling: 20 });
  app.line.asked.length = 0; await app.eval(() => { net.type = 'cellular'; }); app.line.drop(); await app.eval(() => window.done);
  await free(app);
  assert.equal(asked(app, '/media/'), 0);
  app.line.speed = 0; await app.eval(() => { net.type = 'wifi'; }); assert.equal((await app.eval(() => OPSync.run({ auto: true }))).media, 2);
});

feature('auto sync: one by hand goes first; two never run together', over, async (app) => {
  await ready(app, 0, 2); await reopen(app);
  const other = await app.context.newPage(); await other.goto(app.line.address); await other.waitForSelector('#view > *');
  app.line.speed = 20e3;
  const there = new Promise((ok) => { app.line.whenAsked = (x) => { if (x.includes('/img/')) { app.line.silent = true; app.line.whenAsked = () => {}; ok(); } }; }); // it stays there
  await other.evaluate(() => { window.done = OPSync.run({ auto: true }); }); await there;
  assert.deepEqual(await app.eval(() => OPSync.run({ auto: true })), { busy: true });
  await app.page.click('#sync-btn');
  const gone = await other.evaluate(() => window.done); assert.ok(gone.stopped, 'it made way: ' + JSON.stringify(gone)); app.line.speed = 0; app.line.silent = false; await syncedNow(app);
  assert.equal((await app.articles()).length, 10); await other.close();
});
