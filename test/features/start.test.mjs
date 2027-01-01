import { feature, assert } from '../lib.mjs';

const site = (page, name) => page.locator('.site-row', { hasText: name }).locator('.switch');
const sync = (page) => page.waitForFunction(() => !OPSync.running && !document.querySelector('#sync-btn.spinning'), null, { timeout: 20e3 });

feature('start: from nothing to the first articles', async ({ page, articles, shot }) => {
  await page.getByText('Your newsstand is empty').waitFor();
  assert.ok(await page.locator('#mark-all-btn').isDisabled());
  await shot('start-empty');
  await page.getByRole('button', { name: 'Sync now' }).click(); // nothing chosen yet: to the choices
  await page.locator('.site-row').first().waitFor();
  assert.equal((await articles()).length, 0);
  await page.goBack();
  await page.getByRole('link', { name: 'Choose sites' }).click();
  await site(page, 'Morning Paper').click();
  await page.locator('.note-bar', { hasText: 'Morning Paper is synced' }).getByRole('button', { name: 'Show' }).click();
  await page.waitForSelector('.item');
  assert.equal(await page.locator('.item').count(), 6);
  await shot('start-first-articles');
});

feature('start: a whole kind at once, and the note of the first sync', async ({ page, go, articles, eval: run }) => {
  await go('#/sources');
  await page.locator('.section-head', { hasText: 'Articles' }).getByRole('button', { name: 'Select all' }).click();
  await page.getByText('Added 2 sources · downloading their latest').waitFor();
  await page.locator('.section-head', { hasText: 'Articles' }).getByRole('button', { name: 'Select all' }).waitFor({ state: 'hidden' }); // only while none is on
  await page.getByText('2 sources are synced').waitFor();
  assert.deepEqual([...new Set((await articles()).map((a) => a.site))].sort(), ['evening', 'morning']);
  // As new again, everything with one press.
  await run(async () => { await OPDB.clearAll(); await OPSync.clearFiles(); });
  await page.reload();
  await page.waitForSelector('#view > *');
  await page.locator('#sync-btn').click();
  await page.locator('.note-bar[data-kind=sync]', { hasText: 'Your articles are ready to read' }).waitFor();
  await sync(page);
  assert.ok((await articles()).length >= 10);
  await page.locator('#sync-btn').click();
  await page.getByText('Already up to date').waitFor();
});

feature('start: a sync is stopped by the same button', { line: true }, async ({ page, line, articles, eval: run, shot }) => {
  await run(() => OPDB.saveSettings({ sites: ['morning'] }));
  await page.reload();
  await page.waitForSelector('#view > *');
  line.whenAsked = (what) => { if (what.includes('/img/')) line.silent = true; };
  await page.locator('#sync-btn').click();
  // Its articles are in; the pictures don't come.
  for (let i = 0; i < 80 && !line.silent; i++) await page.waitForTimeout(100);
  assert.ok(line.silent, 'it got to the pictures');
  await page.locator('.progress-label').waitFor();
  await shot('start-syncing');
  line.whenAsked = () => {};
  await page.getByRole('button', { name: 'Stop sync' }).click();
  await page.getByText('Sync stopped · 6 new articles kept').waitFor();
  line.silent = false;
  assert.equal((await articles()).length, 6);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await sync(page); // and the next one goes on
  assert.ok(await run(async () => (await (await caches.open(OPSync.IMAGE_CACHE)).keys()).length) > 0);
});

feature('start: sync without a connection says so', { sources: ['morning'] }, async ({ page, context, shot }) => {
  await context.setOffline(true);
  await page.getByText('Offline — reading saved articles').waitFor();
  await page.locator('#sync-btn').click();
  await page.getByText('You are offline. Saved articles are still readable.').waitFor();
  await shot('start-offline');
  await context.setOffline(false);
});
