// What is read on one device of an account is read on its others.
import { feature, assert, until } from '../lib.mjs';

const signIn = async (page, email) => {
  await page.evaluate(() => { location.hash = '#/sites'; });
  await page.fill('input[type=email]', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
};
const home = async (page) => { await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(400); };
const reads = (page) => page.evaluate(async () => { await OPSync.sendReads(); return (await OPDB.listArticles()).filter((a) => a.read).map((a) => a.id).sort(); });
const nothingWaits = (page) => until(page, async () => !Object.keys(await OPDB.getMeta('readsToSend', {})).length);
const sync = (page) => page.evaluate(() => OPSync.run());

/** Another device: a browser of its own, with these sources chosen. */
async function device({ context, page }, sources) {
  const c = await context.browser().newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB' }), other = await c.newPage();
  other.setDefaultTimeout(8000);
  await other.goto(page.url().split('#')[0]);
  await until(other, () => navigator.serviceWorker.ready.then(() => !document.querySelector('.splash')));
  await other.evaluate(async (s) => { await OPDB.setMeta('swipeHintArrow', 1); await OPDB.saveSettings({ sites: s, keepEpisodes: 1, keepVideos: 1 }); }, sources);
  return { page: other, close: async () => { await other.evaluate(async () => fetch('api/sync', { method: 'POST', headers: { 'x-op-device': await OPDB.getMeta('deviceId'), 'content-type': 'application/json' }, body: '{"op":"leave"}' })); await c.close(); } };
}

feature('reads: shared by the devices of an account', { sources: ['morning'] }, async (app) => {
  const { page, shot, articles } = app;
  const sent = []; page.on('request', (r) => { if (r.url().includes('api/reads')) sent.push(r.postDataJSON()); });
  const [a, b, c] = (await articles()).map((x) => x.id);
  await page.evaluate((id) => OPSync.setRead([id], true), a);
  await nothingWaits(page);
  assert.ok(sent.length && sent.every((x) => x.user === null), 'not signed in: only to be counted');
  await signIn(page, 'two-devices@example.com');
  await until(page, async () => await OPDB.getMeta('readsSince', 0)); // what was read before goes too
  const tablet = await device(app, ['morning']);
  try {
    // A new device: what comes is read already, where it was read.
    await signIn(tablet.page, 'two-devices@example.com');
    await sync(tablet.page);
    assert.deepEqual(await reads(tablet.page), [a]);
    // Read here by opening it: gone from the other's Unread by itself, with its list open.
    await home(tablet.page);
    const row = tablet.page.locator(`.item a[href*="${b}"]`);
    await row.waitFor();
    await home(page);
    await page.locator(`.item a[href*="${b}"]`).first().click();
    await page.waitForSelector('.reader h1');
    await nothingWaits(page);
    assert.equal(await row.count(), 1);
    await tablet.page.evaluate(() => OPSync.sendReads());
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(await reads(tablet.page), [a, b].sort());
    // Marked unread there: unread here. The later of two wins, whichever is sent first.
    await tablet.page.evaluate((id) => OPSync.setRead([id], false), b); await nothingWaits(tablet.page);
    assert.deepEqual(await reads(page), [a]);
    await app.context.setOffline(true);
    await page.evaluate((id) => OPSync.setRead([id], true), c);
    await page.waitForTimeout(50);
    await tablet.page.evaluate(async (id) => { await OPSync.setRead([id], true); await OPSync.setRead([id], false); }, c); await nothingWaits(tablet.page);
    assert.ok((await reads(page)).includes(c), 'here at once, sent later');
    await app.context.setOffline(false);
    await nothingWaits(page); // by itself, once connected
    assert.deepEqual(await reads(page), [a], 'the other device marked it unread after that');
    // All offline data deleted, then synced again: what was read comes back read.
    await page.evaluate(async () => { const s = await OPDB.getSettings(), u = await OPDB.getMeta('account'); await OPDB.clearAll(); await OPDB.saveSettings(s); await OPDB.setMeta('account', u); });
    await sync(page);
    assert.deepEqual(await reads(page), [a]);
  } finally { await tablet.close(); }
});

feature('reads: each account has its own', { sources: ['morning'] }, async (app) => {
  const { page, articles } = app, [a, b] = (await articles()).map((x) => x.id);
  await signIn(page, 'first@example.com');
  await page.evaluate((id) => OPSync.setRead([id], true), a); await nothingWaits(page);
  await page.locator('.sign-out').click();
  await page.locator('input[type=email]').waitFor();
  await signIn(page, 'second@example.com');
  await until(page, async () => (await OPDB.getMeta('readsUser')) === (await OPDB.getMeta('account')).user.id);
  await page.evaluate((id) => OPSync.setRead([id], true), b); await nothingWaits(page);
  const mine = await page.evaluate(async () => (await (await fetch('api/reads', { method: 'POST', body: '{"since":0,"reads":[]}' })).json()).reads);
  assert.deepEqual(mine, { [b]: 1 }, 'not what the first one read');
});

// The line lost while it's being sent, and another network in the middle: nothing is lost, and no sync starts.
feature('reads: kept until the server has them', { sources: ['morning'], line: true }, async (app) => {
  const { page, line, articles } = app, [a, b, c] = (await articles()).map((x) => x.id);
  await signIn(page, 'bad-line@example.com');
  await until(page, async () => await OPDB.getMeta('readsSince', 0));
  line.cut();
  await page.evaluate((id) => OPSync.setRead([id], true), a);
  await page.evaluate(() => OPSync.sendReads());
  assert.deepEqual(await page.evaluate(async () => Object.keys(await OPDB.getMeta('readsToSend'))), [a]);
  line.restore();
  line.asked.length = 0;
  line.whenAsked = (x) => { if (x.includes('api/reads')) { line.whenAsked = () => {}; line.drop(); } };
  await page.evaluate((id) => OPSync.setRead([id], true), b);
  await page.waitForTimeout(500);
  await page.evaluate((id) => OPSync.setRead([id], true), c);
  await nothingWaits(page);
  assert.ok(!line.asked.some((x) => x.includes('articles/batch')), 'no sync');
  const there = await page.evaluate(async () => (await (await fetch('api/reads', { method: 'POST', body: '{"since":0,"reads":[]}' })).json()).reads);
  assert.deepEqual(Object.keys(there).sort(), [a, b, c].sort());
});

const waits = (page) => page.evaluate(async () => Object.keys(await OPDB.getMeta('readsToSend', {})));
// Without an account it's counted too, also what was read with no connection; signing in makes it the account's.
feature('reads: counted without an account, and merged into it on signing in', { sources: ['morning'] }, async (app) => {
  const { page, shot, articles, go } = app, [a, b, c] = (await articles()).map((x) => x.id);
  const counted = () => page.evaluate(async () => (await (await fetch('api/stats')).json()).reads);
  // Read before the app sent any: that goes too.
  await page.evaluate(async (id) => { await OPDB.setRead([id], true); await OPDB.setMeta('readsUser', null); await OPSync.sendReads(); }, a);
  await nothingWaits(page);
  await app.context.setOffline(true);
  await page.evaluate((id) => OPSync.setRead([id], true), b);
  await page.waitForTimeout(100); assert.deepEqual(await waits(page), [b], 'no connection: it waits');
  await app.context.setOffline(false); await nothingWaits(page);
  await signIn(page, 'test@example.com');
  await until(page, async () => (await OPDB.getMeta('readsUser')) === (await OPDB.getMeta('account')).user.id && await OPDB.getMeta('readsSince', 0));
  const mine = () => page.evaluate(async () => (await (await fetch('api/reads', { method: 'POST', body: '{"since":0,"reads":[]}' })).json()).reads);
  for (const id of [a, b]) assert.equal((await mine())[id], 1);
  const before = await counted();
  assert.ok(before.month.read >= 2 && before.month.people >= 1);
  await page.evaluate((id) => OPSync.setRead([id], true), c); await nothingWaits(page);
  const after = await counted();
  assert.deepEqual([after.today.read, after.today.people], [before.today.read + 1, before.today.people], 'one more, the same person');
  await go('#/admin');
  const tiles = page.locator('.tiles.reads .tile'); await tiles.first().waitFor();
  assert.deepEqual(await tiles.locator('b').allInnerTexts(), [after.today.read, after.week.read, after.month.read].map(String));
  await page.locator('.tiles.reads').scrollIntoViewIfNeeded(); await shot('read-counts');
  // Signed out: what is read next isn't the account's, and isn't the next one's to see from the last.
  await page.evaluate((id) => OPSync.setRead([id], false), c); await nothingWaits(page);
  await go('#/sites'); await page.locator('.sign-out').click(); await page.locator('input[type=email]').waitFor();
  await page.evaluate((id) => OPSync.setRead([id], true), c); await nothingWaits(page);
  await signIn(page, 'next@example.com');
  await until(page, async () => (await OPDB.getMeta('readsUser')) === (await OPDB.getMeta('account')).user.id && await OPDB.getMeta('readsSince', 0));
  assert.deepEqual(await mine(), { [c]: 1 });
});
