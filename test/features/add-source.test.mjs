import { feature, assert } from '../lib.mjs';

const add = async (page, name) => {
  await page.locator('.search-sources .row', { hasText: name }).locator('.btn').click();
};
const sitesOf = (list) => [...new Set(list.map((a) => a.site))].sort();

feature('adding a source downloads it, and only it', { sources: ['morning'] }, async ({ page, go, note, articles, eval: run, shot }) => {
  await run(async () => { await OPDB.deleteWhere((a) => a.siteId === 'morning'); await OPDB.setMeta('lastSync', { at: 1 }); });
  await go('#/search');
  await add(page, 'Εσπερινά Νέα');
  await note().waitFor();
  assert.match(await note().innerText(), /Εσπερινά Νέα is synced/);
  await shot('note-synced');
  assert.deepEqual(sitesOf(await articles()), ['evening']); // not the other one's
  assert.equal(await run(async () => (await OPDB.getMeta('lastSync')).at), 1);
  await note().locator('.toast-action').click();
  await page.waitForSelector('.item');
  assert.equal(await page.locator('.item').count(), 4);
  assert.equal(await note().count(), 0);
});

feature('adding a source with nothing on the server yet says so', { sources: ['morning'] }, async ({ page, go, note, shot }) => {
  await go('#/search');
  await add(page, 'Coming Soon');
  await note().waitFor();
  assert.match(await note().innerText(), /Coming Soon has nothing to download yet/);
  assert.equal(await note().locator('.toast-action').count(), 0);
  await shot('note-nothing-yet');
});

feature('settings: several ticked download together, one turned off goes', { sources: ['morning'] }, async ({ page, go, note, articles }) => {
  await go('#/sites');
  const row = (name) => page.locator('label.row', { hasText: name }).locator('.switch');
  await row('Εσπερινά Νέα').check();
  await row('Test Talks').check();
  await note().waitFor();
  assert.match(await note().innerText(), /2 sources are synced/);
  assert.deepEqual(sitesOf(await articles()), ['evening', 'morning', 'talks']);
  await row('Morning Paper').uncheck();
  await page.waitForFunction(async () => !(await OPDB.listArticles()).some((a) => a.siteId === 'morning'));
});
