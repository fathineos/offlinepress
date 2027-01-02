import { feature, assert } from '../lib.mjs';

const names = (page) => page.locator('.site-row .name [lang]').allInnerTexts();
const button = (page, id) => page.locator(`.switch[data-site=${id}]`);

feature('sources: they open by themselves the first time, once', { first: true }, async ({ page, go, shot }) => {
  await page.locator('.source-filters').waitFor();
  assert.ok(page.url().endsWith('#/sources'));
  await shot('sources-first');
  await page.getByRole('link', { name: 'Back' }).click(); // nothing chosen: the list, and it stays there
  await page.getByText('Your newsstand is empty').waitFor();
  await page.reload();
  await page.getByText('Your newsstand is empty').waitFor();
  await page.getByRole('link', { name: 'Choose sites' }).click();
  await button(page, 'morning').click();
  await page.locator('.note-bar', { hasText: 'Morning Paper is synced' }).getByRole('button', { name: 'Show' }).click();
  await page.waitForSelector('.item');
});

feature('sources: a shared link opens first, not the sources', { first: true }, async ({ page, context }) => {
  const id = await page.evaluate(async () => (await (await fetch('api/articles?site=morning&since=0')).json()).articles[0].id);
  const other = await (await context.browser().newContext({ locale: 'en-GB' })).newPage();
  await other.goto(new URL('#/a/' + id, page.url()).href);
  await other.waitForSelector('#view > *');
  await other.waitForTimeout(500);
  assert.equal(await other.locator('.source-filters').count(), 0);
  await other.context().close();
});

feature('sources: found by words, kind and country', async ({ page, go, shot }) => {
  await go('#/sources');
  const all = (await names(page)).length, type = async (text) => { await page.fill('.search-input', text); return names(page); };
  assert.equal(all, 5);
  assert.deepEqual(await type('εσπερινα'), ['Εσπερινά Νέα'], 'no accents');
  assert.deepEqual(await type('esperina'), ['Εσπερινά Νέα'], 'the other alphabet');
  assert.deepEqual(await type('φανταστικη'), ['Εσπερινά Νέα'], 'what it is about');
  await shot('sources-search');
  assert.deepEqual(await type('zzz'), []);
  await page.getByText('Nothing found').waitFor();
  await type('');
  await page.locator('.source-filters .chip', { hasText: 'Podcasts' }).click();
  assert.ok((await names(page)).includes('Test Talks') && !(await names(page)).includes('Morning Paper'));
  const first = page.locator('.country option').first();
  assert.equal(await first.innerText(), 'Country');
  await page.locator('.country').selectOption('GR');
  assert.equal(await first.innerText(), 'All countries', 'the way back');
  assert.deepEqual(await names(page), [], 'both at once');
  await page.locator('.source-filters .chip', { hasText: 'All' }).click();
  assert.deepEqual(await names(page), ['Εσπερινά Νέα']);
  assert.match(await page.locator('.country option').nth(1).innerText(), /United Kingdom \(4\)/, 'most first');
  await shot('sources-country');
  // Kept while a show's episodes are looked at; gone after another page.
  await page.locator('.country').selectOption('GB');
  await page.locator('.site-row', { hasText: 'Test Talks' }).first().getByText('All episodes ›').click();
  await page.locator('.site-row').first().waitFor({ state: 'detached' });
  await page.goBack();
  await page.waitForSelector('.site-row');
  assert.equal(await page.locator('.country').inputValue(), 'GB');
  await go('#/');
  await go('#/sources');
  assert.equal((await names(page)).length, all);
});

feature('sources: turned on and off on their page, and Settings says how it goes', { sources: ['morning', 'talks', 'clips'] }, async ({ page, go, settings, articles, eval: run, shot }) => {
  const fact = (name) => page.locator(`[data-fact=${name}]`).innerText();
  await go('#/sites');
  await page.locator('.facts p').first().waitFor();
  assert.equal(await names(page).then((n) => n.length), 0, 'none listed');
  assert.equal(await fact('on'), '3 sources get synced');
  assert.equal(await fact('last'), 'just now');
  assert.deepEqual([await fact('news'), await fact('podcast'), await fact('video')], ['6 articles', '1 podcast', '1 video']);
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-fact=used]').textContent) > 1);
  assert.equal(await page.locator('.space-bar i').count(), 3, 'a part for each kind');
  await shot('sources-settings');
  // An episode whose file isn't here doesn't count.
  await run(async () => { const a = (await OPDB.listArticles()).find((x) => x.siteId === 'talks'); for (const c of await caches.keys()) await (await caches.open(c)).delete(a.media.url); });
  await go('#/');
  await go('#/sites');
  await page.waitForFunction(() => document.querySelector('[data-fact=podcast]')?.textContent === '0 podcasts');

  await page.getByRole('link', { name: 'Edit sources' }).click();
  await button(page, 'evening').waitFor();
  assert.ok(await button(page, 'morning').isChecked());
  await button(page, 'evening').click();
  await page.locator('.note-bar', { hasText: 'Εσπερινά Νέα is synced' }).waitFor();
  await page.locator('.row-sync[data-site=evening]').waitFor();
  assert.ok((await articles()).some((a) => a.site === 'evening'));
  await shot('sources-added');
  await page.getByRole('link', { name: 'Back' }).click(); // to Settings, where it came from
  await page.waitForFunction(() => document.querySelector('[data-fact=on]')?.textContent.startsWith('4 sources'));
  assert.equal(await fact('news'), '10 articles');
  await go('#/sources');
  await button(page, 'evening').click();
  await page.getByText(/Removed \d+ articles from Εσπερινά Νέα/).waitFor();
  assert.ok(!(await settings()).sites.includes('evening'));
  assert.ok((await articles()).every((a) => a.site !== 'evening'));
});

feature('sources: the last successful sync is one where every source answered', { sources: ['morning', 'evening'], line: true }, async ({ page, go, line, context, eval: run }) => {
  const last = () => page.locator('[data-fact=last]').innerText();
  await run(async () => { const at = Date.now() - 2 * 3600e3; await OPDB.setMeta('lastSync', { at, good: at, errors: [] }); });
  await go('#/sites');
  assert.equal(await last(), '2 hours ago');
  // One source fails.
  await page.route('**/api/articles/batch', (r) => r.fulfill({ json: { sites: { morning: { articles: [] }, evening: { error: 'not now' } } } }));
  const errors = await run(async () => (await OPSync.run({ manual: true })).errors);
  assert.equal(errors.length, 1);
  await go('#/'); await go('#/sites');
  assert.equal(await last(), '2 hours ago');
  await page.unroute('**/api/articles/batch');
  // The line goes midway.
  line.cut(); await run(() => OPSync.run({ manual: true }).catch(() => {}));
  await go('#/'); await go('#/sites');
  assert.equal(await last(), '2 hours ago');
  line.restore();
  await run(() => OPSync.run({ manual: true }));
  await go('#/'); await go('#/sites');
  assert.equal(await last(), 'just now');
});

feature('sources: without a connection, the list this device has', { sources: ['morning'], line: true }, async ({ page, go, line, context, settings, articles }) => {
  line.cut(); await context.setOffline(true);
  await go('#/sources');
  assert.equal((await names(page)).length, 5);
  await button(page, 'evening').click();
  await page.getByText('Added Εσπερινά Νέα · sync to download its articles').waitFor();
  assert.ok((await settings()).sites.includes('evening'));
  // Back: nothing starts by itself; the next sync brings it.
  line.restore(); await context.setOffline(false);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => OPSync.running), false);
  await page.locator('#sync-btn').click();
  for (let i = 0; i < 50 && !(await articles()).some((a) => a.site === 'evening'); i++) await page.waitForTimeout(100);
  assert.ok((await articles()).some((a) => a.site === 'evening'));
});

feature('sources: in Settings after the account, and both pages open at their top', { sources: ['morning', 'evening', 'talks'] }, async ({ page, go, shot }) => {
  const top = () => page.evaluate(() => scrollY), down = (y) => page.evaluate((to) => { scrollTo(0, to); return scrollY; }, y);
  await page.waitForSelector('.item');
  assert.ok(await down(300) > 200);
  await page.locator('#sites-btn').click();
  await page.locator('.add-sources').waitFor();
  await page.waitForFunction(() => scrollY === 0);
  assert.ok(await page.evaluate(() => document.querySelector('.account').getBoundingClientRect().bottom < document.querySelector('.facts').getBoundingClientRect().top));
  await shot('sources-settings-top');
  // From further down Settings.
  assert.ok(await down(400) > 300);
  await page.evaluate(() => document.querySelector('.add-sources').click());
  await page.locator('.source-filters').waitFor();
  await page.waitForFunction(() => scrollY === 0);
  // Back from a show's episodes: at its row again.
  await page.setViewportSize({ width: 390, height: 500 });
  const at = await down(250);
  assert.ok(at > 100);
  await page.evaluate(() => [...document.querySelectorAll('.site-row')].find((r) => /Test Talks/.test(r.textContent)).querySelector('.row-link').click());
  await page.waitForSelector('.episodes li');
  await page.goBack();
  await page.locator('.source-filters').waitFor();
  await page.waitForFunction((y) => Math.abs(scrollY - y) < 3, at);
  assert.equal(await top(), at);
});

feature('sources: the Enabled chip lists only those that are on', { sources: ['morning', 'talks'] }, async ({ page, go, settings, shot }) => {
  const chip = (name) => page.locator('.source-filters .chip', { hasText: name });
  await go('#/sources');
  await chip('Enabled').click();
  assert.deepEqual(await names(page), ['Morning Paper', 'Test Talks']);
  await shot('sources-enabled');
  await page.fill('.search-input', 'talks');
  assert.deepEqual(await names(page), ['Test Talks'], 'the search is within them');
  await page.fill('.search-input', '');
  // Turned off by mistake: still there, to turn on again; gone when the list is drawn anew.
  await button(page, 'talks').click();
  await page.getByText(/Removed 1 article from Test Talks/).waitFor();
  assert.deepEqual((await settings()).sites, ['morning']);
  assert.equal((await names(page)).length, 2);
  await chip('All').click(); await chip('Enabled').click();
  assert.deepEqual(await names(page), ['Morning Paper']);
  await button(page, 'morning').click();
  await page.getByText(/Removed 6 articles from Morning Paper/).waitFor();
  await chip('All').click(); await chip('Enabled').click();
  await page.getByText('No source is on yet').waitFor();
});
