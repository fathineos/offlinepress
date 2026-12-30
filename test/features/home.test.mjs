import { feature, assert } from '../lib.mjs';

feature('home: chips and sources filter the list', { sources: ['morning', 'evening', 'talks'] }, async ({ page, shot }) => {
  assert.equal(await page.locator('.item').count(), 11);
  await page.locator('.chip', { hasText: 'Podcasts' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1);
  await page.locator('.chip').first().click();
  await page.locator('.source', { hasText: 'Εσπερινά' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 4);
  await shot('home-one-source');
});

feature('home: s stars an item, r marks it read', { sources: ['morning'] }, async ({ page, articles }) => {
  await page.locator('.item a').first().focus();
  await page.keyboard.press('s');
  await page.waitForFunction(async () => (await OPDB.listArticles()).some((a) => a.starred));
  assert.equal(await page.locator('.note-bar:not([data-kind=synced])').count(), 0, 'no pop-up for a star');
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  assert.deepEqual((await articles()).filter((a) => a.starred || a.read).map((a) => [a.starred, a.read]), [[true, true]]);
});

feature('home: every chip has its own sources', { sources: ['morning', 'evening', 'talks'] }, async ({ page, articles, shot }) => {
  const chip = (name) => page.locator('.chip', { hasText: name }), names = () => page.locator('.source .source-name').allInnerTexts();
  const items = (n) => page.waitForFunction((n) => document.querySelectorAll('.item').length === n, n);
  const pressed = () => page.locator('.chip[aria-pressed=true]').innerText();
  assert.deepEqual(await names(), ['All', 'Morning Paper', 'Εσπερινά', 'Test Talks']);
  // One source under a chip: still shown.
  await chip('Podcasts').click(); await items(1);
  assert.deepEqual(await names(), ['All', 'Test Talks']);
  await shot('home-podcast-sources');
  await chip('Articles').click(); await items(10);
  assert.deepEqual(await names(), ['All', 'Morning Paper', 'Εσπερινά']);

  // Starred: the sources of what is starred, read or not, and one of them shows only its starred ones.
  const all = await articles(), of = (site) => all.filter((a) => a.site === site).map((a) => a.id);
  await page.evaluate(async ([a, b, c]) => { await OPDB.updateArticle(a, { starred: true, read: true }); await OPDB.updateArticle(b, { starred: true }); await OPDB.updateArticle(c, { starred: true }); },
    [of('morning')[0], of('morning')[1], of('talks')[0]]);
  await chip('Unread').click(); await items(10);
  await chip('Starred').click(); await items(3);
  assert.deepEqual(await names(), ['All', 'Morning Paper', 'Test Talks']);
  assert.deepEqual(await page.locator('.source small').allInnerTexts(), ['3', '2', '1']);
  await page.locator('.source', { hasText: 'Morning' }).click(); await items(2);
  assert.match(await pressed(), /Starred/);
  assert.equal(await page.locator('.include-read').count(), 0);
  await shot('home-starred-source');
  await page.locator('.source', { hasText: 'All' }).click(); await items(3);

  // Recommended the same.
  await page.evaluate(async (ids) => { await OPDB.setMeta('recommended', { at: Date.now(), items: ids.map((id, i) => ({ id, up: i + 1, down: 0 })) }); dispatchEvent(new Event('op-recommended')); }, [of('evening')[0], of('talks')[0]]);
  await chip('Recommended').waitFor();
  await page.evaluate(() => { OPSync.refreshRecommended = async () => {}; }); // the test server has no votes
  await chip('Recommended').click(); await items(2);
  assert.deepEqual(await names(), ['All', 'Εσπερινά', 'Test Talks']);
  await page.locator('.source', { hasText: 'Εσπερινά' }).click(); await items(1);
  await shot('home-recommended-source');
  // A source with nothing recommended any more: back to the whole chip.
  await page.evaluate(async (id) => { await OPDB.setMeta('recommended', { at: Date.now(), items: [{ id, up: 1, down: 0 }] }); dispatchEvent(new Event('op-recommended')); }, of('talks')[0]);
  await page.waitForFunction(() => document.querySelector('.item h2')?.textContent === 'Episode one');
  assert.deepEqual(await names(), ['All', 'Test Talks']);
});
