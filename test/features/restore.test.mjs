// Restore, in Settings under the account: the sources another device has on, and the starred articles missing here.
import { feature, assert, until, signIn, device } from '../lib.mjs';

const LISTED = '000000000000000000000a00'; // an episode of Test Talks that the server only lists
const settled = (page) => until(page, async () => !OPSync.running && !document.querySelector('#sync-btn.spinning'), 20e3);
const list = (page) => page.evaluate(async () => (await OPDB.getSettings()).sites.slice().sort());
const mine = (page) => page.evaluate(async () => (await OPDB.listArticles()).map((a) => ({ id: a.id, site: a.siteId, starred: !!a.starred, read: !!a.read, later: !!a.later, media: !!a.media })));
/** The account's other device: signed in, synced, with an article of `star` starred. Its list is on the server. */
async function other(app, email, sites, star, kind = 'web') {
  const d = await device(app, sites), p = d.page;
  await signIn(p, email); await p.evaluate(() => OPSync.run());
  const id = await p.evaluate(async (s) => { const a = (await OPDB.listArticles()).find((x) => x.siteId === s && x.image); await OPSync.setStarred([a.id], true); return a.id; }, star);
  await p.evaluate(async (e) => {
    await OPSync.sendStars(); await OPSync.sendStars(); await OPSync.sendSites();
    await fetch('api/stars', { method: 'POST', body: JSON.stringify({ since: 0, stars: [{ id: e, starred: true }] }) });
  }, LISTED);
  if (kind !== 'web') await p.evaluate(async (k) => { // as the app would say it
    const user = (await OPDB.getMeta('account', null)).user.id, { sites: on } = await OPDB.getSettings();
    await fetch('api/my-sources', { method: 'POST', headers: { 'content-type': 'application/json', 'x-op-device': await OPDB.getMeta('deviceId') }, body: JSON.stringify({ user, sites: on, kind: k }) });
  }, kind);
  return { ...d, star: id };
}

feature('restore: merge turns on what another device has, and stars come back', { sources: ['talks'] }, async (app) => {
  const { page, go, shot } = app, asked = [];
  page.on('request', (r) => { if (/my-sources|api\/restore/.test(r.url())) asked.push(r.url()); });
  await page.evaluate(async () => { const s = await OPDB.getSettings(); await OPDB.saveSettings({ sites: s.sites }); });
  await page.waitForTimeout(1300);
  await go('#/sites'); assert.equal(await page.locator('.restore').count(), 0, 'not signed in: nothing to restore from');
  assert.deepEqual(asked, []);
  const phone = await other(app, 'restore-merge@example.com', ['evening', 'morning'], 'evening');
  await phone.close();
  await signIn(page, 'restore-merge@example.com');
  await page.waitForTimeout(400); assert.equal(await page.locator('.note-bar[data-kind=restore]').count(), 0, 'it has sources: not offered');
  await page.locator('.restore > button').click();
  const box = page.locator('.restore-box'); await box.locator('.row').first().waitFor();
  assert.match(await box.innerText(), /2 sources/); assert.match(await box.innerText(), /Sync 2 missing stars/);
  await page.evaluate(() => document.querySelectorAll('.note-bar').forEach((e) => e.remove())); await shot('restore-box');
  // Every source, by what happens to it; folded and back.
  const names = box.locator('.restore-names');
  assert.match(await names.innerText(), /Will be turned on \(2\)[^]*Morning Paper[^]*Turned off by Overwrite \(1\)\s*(TT\s*)?Test Talks/i);
  await box.locator('.restore-fold').click(); assert.ok(await names.isHidden()); await box.locator('.restore-fold').click(); assert.ok(await names.isVisible());
  // The stars alone: no source changes.
  await box.locator('button', { hasText: 'Sync 2 missing stars' }).click();
  await page.locator('.note-bar[data-kind=restored]', { hasText: '2 starred articles are back' }).waitFor();
  assert.deepEqual(await list(page), ['talks']);
  await page.locator('.restore > button').click(); await box.locator('.row').first().waitFor();
  assert.equal(await box.locator('button', { hasText: 'missing star' }).count(), 0);
  await box.locator('button', { hasText: 'Merge' }).click();
  await page.locator('.note-bar[data-kind=restored]', { hasText: 'Turned on 2' }).waitFor(); await shot('restored');
  assert.deepEqual(await list(page), ['evening', 'morning', 'talks']);
  await until(page, async () => ['morning', 'evening'].every((s) => document.body && window.seen?.has(s)) || ((window.seen = new Set((await OPDB.listArticles()).map((a) => a.siteId))), false), 20e3); await settled(page);
  const all = await mine(page);
  assert.ok(all.some((a) => a.site === 'morning') && all.some((a) => a.site === 'talks'));
  const star = all.find((a) => a.id === phone.star); assert.ok(star.starred && star.read, 'back with its star, not as new');
  const ep = all.find((a) => a.id === LISTED); assert.ok(ep.starred && ep.later);
  assert.ok(await page.evaluate(async (id) => { const a = await OPDB.getArticle(id); return !!(await caches.match(a.image)); }, phone.star), 'with its picture');
  assert.ok(!(await page.evaluate(async () => (await OPSync.pendingMedia(await OPDB.getSettings())).map((a) => a.id))).includes(LISTED), 'its file only when asked for');
  // The episode the server has to get first opens on the page that does it.
  await go('#/'); await page.locator('.chip', { hasText: 'Starred' }).click();
  await page.locator(`.item a[href*="${LISTED}"]`).first().click();
  await page.locator('.offline-status .btn').waitFor(); assert.match(await page.locator('.offline-status').innerText(), /Not downloaded yet/);
});

feature('restore: overwrite leaves only the other device\'s, after asking', { sources: ['talks', 'morning'] }, async (app) => {
  const { page, go, shot, articles } = app;
  const keep = (await articles()).find((a) => a.site === 'morning').id;
  await page.evaluate((id) => OPSync.setStarred([id], true), keep);
  const phone = await other(app, 'restore-over@example.com', ['evening', 'talks'], 'evening'); await phone.close();
  await signIn(page, 'restore-over@example.com');
  const open = async () => { await page.locator('.restore > button').click(); await page.locator('.restore-box .row').first().waitFor(); };
  await open();
  const over = page.locator('.restore-box button', { hasText: 'Overwrite' });
  assert.match(await over.innerText(), /Turns off 1 source/);
  let said = ''; page.once('dialog', (d) => { said = d.message(); d.dismiss(); });
  await over.click(); await page.waitForTimeout(300);
  assert.match(said, /Turn off Morning Paper\?/); assert.deepEqual(await list(page), ['morning', 'talks'], 'said no: nothing changed');
  page.once('dialog', (d) => d.accept());
  await over.click(); await page.locator('.note-bar[data-kind=restored]').waitFor();
  assert.deepEqual(await list(page), ['evening', 'talks']);
  await until(page, async () => (await OPDB.getMeta('cursor:evening', 0)) > 0, 20e3); await settled(page);
  const all = await mine(page);
  assert.deepEqual(all.filter((a) => a.site === 'morning').map((a) => a.id), [keep], 'only the starred one stays');
  assert.ok(all.find((a) => a.id === phone.star).starred);
  await page.locator('.restore').waitFor({ state: 'hidden' }); // the same as there, and no star missing
  await go('#/'); await go('#/sites'); await page.waitForTimeout(500);
  assert.ok(await page.locator('.restore').isHidden(), 'nothing to restore: not there');
  await page.evaluate(() => OPDB.deleteWhere((a) => a.starred)); // now there is
  await go('#/'); await go('#/sites'); await page.locator('.restore').waitFor();
});

feature('restore: offered on a new device, and a line lost midway', { line: true }, async (app) => {
  const { page, line, go, shot } = app;
  const old = await other(app, 'restore-new@example.com', ['morning', 'evening', 'talks'], 'evening'); await old.close();
  const phone = await other(app, 'restore-new@example.com', ['morning', 'evening'], 'morning'); await phone.close();
  // An older one from a browser isn't offered; one from the app is, and which of the two is asked.
  const tablet = await other(app, 'restore-new@example.com', ['talks', 'morning'], 'morning', 'android'); await tablet.close();
  await signIn(page, 'restore-new@example.com');
  const offer = page.locator('.note-bar[data-kind=restore]'); await offer.waitFor(); await page.waitForTimeout(500); await shot('restore-offer');
  await offer.locator('.toast-action').click();
  const box = page.locator('.restore-box'); await box.locator('.row').first().waitFor();
  assert.equal(await box.locator('input[type=radio]').count(), 2);
  await box.locator('.restore-list', { hasText: /Browser/ }).click(); await shot('restore-two');
  assert.equal(await box.locator('button', { hasText: 'Overwrite' }).count(), 0, 'nothing here to turn off');
  line.whenAsked = (x) => { if (x.includes('stars/articles')) line.cut(); };
  await box.locator('button', { hasText: 'Merge' }).click();
  await page.locator('.note-bar[data-kind=restored]', { hasText: 'didn’t all come' }).waitFor({ timeout: 15000 });
  assert.deepEqual(await list(page), ['evening', 'morning'], 'its sources are on all the same');
  line.whenAsked = () => {}; line.restore(); await settled(page);
  await page.locator('.note-bar[data-kind=restored] .toast-action', { hasText: 'Try again' }).click();
  await page.locator('.note-bar[data-kind=restored]', { hasText: 'back' }).waitFor();
  assert.ok((await mine(page)).find((a) => a.id === phone.star).starred);
  // No connection: says so, and changes nothing.
  await settled(page); await page.evaluate(() => OPDB.deleteWhere((a) => a.starred));
  await go('#/'); await go('#/sites'); await page.locator('.restore').waitFor();
  await app.context.setOffline(true); const before = await list(page);
  await page.locator('.restore > button').click(); await page.locator('.note-bar', { hasText: 'needs a connection' }).waitFor();
  assert.deepEqual(await list(page), before);
  await go('#/'); await go('#/sites'); await page.waitForTimeout(300); assert.ok(await page.locator('.restore').isHidden(), 'offline there is nothing it could do');
  await app.context.setOffline(false); await page.locator('.restore').waitFor(); // back by itself
});

feature('restore: not there for an account with one device', { sources: ['morning'] }, async ({ page, shot }) => {
  await signIn(page, 'only-one@example.com'); await page.evaluate(() => OPSync.sendSites());
  await page.waitForTimeout(800); assert.ok(await page.locator('.restore').isHidden()); await shot('restore-none');
});
