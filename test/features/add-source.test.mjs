import { feature, assert, until } from '../lib.mjs';

const add = async (page, name) => {
  await page.locator('.search-sources .row', { hasText: name }).getByRole('button', { name: /^Add: / }).click();
  await page.locator('.search-sources .row', { hasText: name }).getByRole('button', { name: /^Added: / }).waitFor();
};
const sitesOf = (list) => [...new Set(list.map((a) => a.site))].sort();

feature('adding a source downloads it, and only it', { sources: ['morning'] }, async ({ page, go, note, articles, eval: run, shot }) => {
  await run(async () => { await OPDB.deleteWhere((a) => a.siteId === 'morning'); await OPDB.setMeta('lastSync', { at: 1 }); });
  await go('#/search');
  await add(page, 'Εσπερινά Νέα');
  await note().waitFor();
  await shot('search-added');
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
  await go('#/sources');
  const button = (id) => page.locator(`.switch[data-site=${id}]`);
  await button('evening').click();
  await button('talks').click();
  await note().waitFor();
  assert.match(await note().innerText(), /2 sources are synced/);
  assert.deepEqual(sitesOf(await articles()), ['evening', 'morning', 'talks']);
  await button('morning').click();
  await until(page, async () => !(await OPDB.listArticles()).some((a) => a.siteId === 'morning'));
});
