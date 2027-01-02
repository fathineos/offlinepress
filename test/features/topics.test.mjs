// What sources are about: the menu on the sources page, hashtags in search, and the admin's list to choose them from.
import { feature, assert, signIn, until } from '../lib.mjs';

const names = (page) => page.locator('.site-row .name > span:last-child').allInnerTexts();
const found = (page) => page.locator('.search-sources .row .label > span > span:last-child').allInnerTexts();
const menu = (page) => page.getByLabel('Topic', { exact: true });

feature('topics: a menu on the sources page, with the country and the kind', async ({ page, go, shot }) => {
  await go('#/sources');
  await page.waitForSelector('.site-row');
  assert.equal(await page.locator('.site-row', { hasText: '#' }).count(), 0, 'not on the cards');
  assert.deepEqual(await menu(page).locator('option').allInnerTexts(), ['Topic', '#news (2)', '#long_reads (1)'], 'most first, and none without a source');
  await shot('topics-menu');
  await menu(page).selectOption('news');
  assert.deepEqual((await names(page)).sort(), ['Morning Paper', 'Εσπερινά Νέα']);
  assert.equal(await menu(page).locator('option').first().innerText(), 'All topics');
  await page.getByLabel('Country').selectOption('GR');
  assert.deepEqual(await names(page), ['Εσπερινά Νέα']);
  await menu(page).selectOption('long_reads');
  assert.deepEqual(await names(page), []);
  await page.getByLabel('Country').selectOption(''); assert.deepEqual(await names(page), ['Morning Paper']);
  await menu(page).selectOption('');
  // Typed in the page's own search, in either language.
  for (const text of ['#long', 'μεγαλα', '#μεγάλα_άρθρα', 'long_reads']) { await page.fill('.search-input', text); assert.deepEqual(await names(page), ['Morning Paper'], text); }
  await go('#/'); await go('#/sources');
  assert.equal(await menu(page).inputValue(), '', 'gone after another page');
});

feature('topics: all of them in search, then one’s sources and latest articles', { sources: ['morning'] }, async ({ page, go, shot, context }) => {
  await go('#/search');
  const chips = page.locator('.topics .chip'), input = page.locator('.search-input'), items = page.locator('.search-results .item');
  assert.deepEqual(await chips.allInnerTexts(), ['#news', '#long_reads']);
  await shot('topics-search');
  await input.fill('ειδ'); // its Greek name finds it too
  assert.deepEqual(await chips.allInnerTexts(), ['#news']);
  assert.deepEqual(await found(page), ['Morning Paper', 'Εσπερινά Νέα']);
  await chips.first().click();
  assert.equal(await input.inputValue(), '#news');
  await items.first().waitFor();
  assert.equal(await chips.count(), 0);
  assert.deepEqual(await found(page), ['Morning Paper', 'Εσπερινά Νέα']);
  const from = await items.locator('.meta b').allInnerTexts();
  assert.deepEqual([...new Set(from)].sort(), ['Morning Paper', 'Εσπερινά'], 'from both, added or not');
  await shot('topics-search-one');
  // A word with a # that is no topic finds nothing, and asks the server nothing.
  let asked = 0; page.on('request', (r) => { if (r.url().includes('api/search')) asked++; });
  await input.fill('#zzz'); await page.waitForTimeout(700);
  assert.equal(asked, 0); assert.deepEqual(await found(page), []); assert.equal(await items.count(), 0);
  // Without a connection: this device's.
  await context.setOffline(true);
  await input.fill('#news'); await page.getByText('Offline: searching only').waitFor();
  assert.deepEqual([...new Set(await items.locator('.meta b').allInnerTexts())], ['Morning Paper']);
  await context.setOffline(false);
});

feature('sources: the filters are one line that scrolls, with what was chosen in sight on the way back', async ({ page, go, shot }) => {
  await go('#/sources'); await page.waitForSelector('.site-row');
  const line = page.locator('.source-filters');
  const size = () => line.evaluate((e) => ({ rows: new Set([...e.children].filter((c) => !c.hidden).map((c) => Math.round(c.offsetTop + c.offsetHeight / 2))).size, runs: e.scrollWidth > e.clientWidth, left: e.getBoundingClientRect().left }));
  assert.deepEqual(await size(), { rows: 1, runs: true, left: 0 });
  assert.deepEqual(await line.locator('> *').evaluateAll((l) => l.slice(0, 3).map((e) => e.ariaLabel || e.textContent)), ['Country', 'Topic', 'All'], 'the menus first');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot('filters-line');
  await menu(page).selectOption('news'); await shot('filters-chosen');
  await go('#/show/talks'); await page.goBack(); await page.waitForSelector('.site-row');
  assert.equal(await menu(page).inputValue(), 'news');
  const box = await menu(page).boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width, 'in sight');
  const video = line.locator('.chip', { hasText: 'Video' });
  await menu(page).selectOption(''); await video.click();
  await go('#/show/talks'); await page.goBack(); await page.waitForSelector('.site-row');
  const last = await video.boundingBox(); assert.ok(last.x >= 0 && last.x + last.width <= page.viewportSize().width, 'the last one too');
});

feature('topics: many are one line that scrolls; a # alone shows them all', async ({ page, go, shot }) => {
  const more = ['politics', 'economy', 'culture', 'science', 'technology', 'history', 'music', 'books', 'satire', 'sports'];
  await page.route('**/api/sites', async (r) => {
    const res = await r.fetch(), j = await res.json();
    j.sites.forEach((s, i) => s.topics.push(...more.slice(i * 2, i * 2 + 2).map((id) => ({ id, en: id, el: id }))));
    return r.fulfill({ response: res, json: j });
  });
  await go('#/search'); // it asks for the list again, and shows what's new in it
  const line = page.locator('.topics'), input = page.locator('.search-input');
  const size = () => line.evaluate((e) => ({ rows: new Set([...e.children].map((c) => c.offsetTop)).size, runs: e.scrollWidth > e.clientWidth, left: e.getBoundingClientRect().left, right: innerWidth - e.getBoundingClientRect().right }));
  await line.locator('.chip').nth(11).waitFor({ state: 'attached' });
  assert.deepEqual(await size(), { rows: 1, runs: true, left: 0, right: 0 }, 'to the edges');
  const last = line.locator('.chip').last();
  await last.scrollIntoViewIfNeeded(); assert.ok((await last.boundingBox()).x < page.viewportSize().width, 'the last can be reached'); await line.evaluate((e) => { e.scrollLeft = 0; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page itself doesn’t move sideways');
  await shot('topics-line');
  await input.fill('#');
  assert.ok((await size()).rows > 1); assert.equal(await line.locator('.chip').count(), 12);
  assert.deepEqual(await found(page), []); await page.waitForTimeout(700); assert.equal(await page.locator('.search-results > *').count(), 0);
  await shot('topics-all');
});

feature('topics: in Greek', { locale: 'el-GR' }, async ({ page, go, shot }) => {
  await go('#/search');
  assert.match(await page.locator('.topics').innerText(), /#ειδήσεις.*#μεγάλα_άρθρα/s);
  await page.locator('.topics .chip').first().click();
  assert.equal(await page.locator('.search-input').inputValue(), '#ειδήσεις');
  await page.locator('.search-results .item').first().waitFor(); await shot('topics-el');
});

feature('topics: the admin ticks up to three', async ({ page, go, shot }) => {
  await signIn(page, 'test@example.com');
  await go('#/admin/sources');
  const row = page.locator('.source-row', { hasText: 'Test Clips' }), form = page.locator('.source-edit'), pick = form.locator('.topic-btn'), list = form.locator('.topic-list');
  const site = () => page.evaluate(async () => (await (await fetch('api/sites')).json()).sites.find((s) => s.id === 'clips').topics.map((x) => x.id));
  const edit = async () => { await row.getByRole('button', { name: 'Edit Test Clips' }).click(); await pick.click(); };
  await row.getByText('No topic').waitFor();
  await page.getByText('3 sources have no topic.').waitFor();
  try {
    await edit();
    for (const x of ['#science', '#history', '#music']) await list.getByLabel(x).check();
    assert.ok(await list.getByLabel('#books').isDisabled(), 'three at most');
    await form.scrollIntoViewIfNeeded(); await shot('topics-admin');
    await list.getByLabel('#history').uncheck(); assert.ok(await list.getByLabel('#books').isEnabled());
    assert.equal(await pick.innerText(), '#science, #music');
    await page.keyboard.press('Escape'); assert.equal(await list.count(), 0);
    await pick.click(); await form.getByLabel('Name', { exact: true }).click(); assert.equal(await list.count(), 0, 'a press elsewhere closes it');
    await form.getByRole('button', { name: 'Save' }).click();
    await row.getByText('#science #music').waitFor();
    assert.deepEqual(await site(), ['science', 'music']);
    // Saved again with other words, they stay; open, they come first.
    await edit(); assert.deepEqual((await list.locator('label').allInnerTexts()).slice(0, 2).sort(), ['#music', '#science']);
    for (const x of ['#science', '#music']) await list.getByLabel(x).uncheck();
    await form.getByRole('button', { name: 'Save' }).click(); await row.getByText('No topic').waitFor(); assert.deepEqual(await site(), []);
  } finally { await page.evaluate(() => fetch('api/admin/sources/clips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test Clips', topics: [] }) })); }
  // With a source being added: sent with its link.
  const add = page.locator('.admin-add');
  await add.locator('input[name=default-source]').fill('https://paper.example');
  await add.locator('.topic-btn').click(); await add.getByLabel('#technology').check();
  await shot('topics-admin-add');
  const sent = page.waitForRequest((r) => r.url().endsWith('api/admin/sources') && r.method() === 'POST');
  await add.getByRole('button', { name: 'Add source' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'For everyone' }).click();
  assert.deepEqual((await sent).postDataJSON().topics, ['technology']);
});
