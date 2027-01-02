import { feature, assert } from '../lib.mjs';

const names = (page) => page.locator('.search-sources .row .label > span').allInnerTexts();

feature('search: Ctrl+K opens it, with every source', { sources: ['morning'] }, async ({ page, shot }) => {
  await page.keyboard.press('Control+KeyK');
  await page.waitForSelector('.search-input:focus');
  assert.equal(await page.locator('.search-sources .row').count(), 5);
  await shot('search');
  const size = await page.getByRole('button', { name: /^Add: / }).first().boundingBox();
  assert.ok(size.width <= 44 && size.height <= 44, 'a small one, to leave the names room');
  await page.keyboard.type('morn');
  await page.waitForTimeout(150);
  assert.match((await names(page)).join(), /^[^,]*Morning Paper$/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter'); // one of ours: its articles
  await page.waitForSelector('.item');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('filter')), 'morning');
});

feature('search: names and titles in either alphabet, accents or not', { sources: ['morning'] }, async ({ page, go }) => {
  await go('#/search');
  await page.fill('.search-input', 'esperina');
  await page.waitForTimeout(150);
  assert.match((await names(page)).join(), /Εσπερινά Νέα/);
  await page.fill('.search-input', 'σεισμος');
  await page.waitForSelector('.search-results .item');
  assert.match(await page.locator('.search-results').innerText(), /Σεισμός χωρίς ζημιές/);
});

feature('search: kept while reading a result, cleared on another page', { sources: ['morning'] }, async ({ page, go }) => {
  await go('#/search');
  await page.fill('.search-input', 'harbour');
  await page.locator('.search-results .item a').first().click();
  await page.waitForSelector('.reader h1');
  await page.goBack();
  await page.waitForSelector('.search-results .item');
  assert.equal(await page.inputValue('.search-input'), 'harbour');
  await go('#/');
  await go('#/search');
  assert.equal(await page.inputValue('.search-input'), '');
});

feature('search: an article from the server; its source is added first', { sources: ['morning'] }, async ({ page, go, articles, settings, shot }) => {
  await go('#/search');
  await page.fill('.search-input', 'λιμνες');
  const found = page.locator('.search-results .item', { hasText: 'Οι λίμνες του βορρά' });
  await found.locator('a').click();
  const ask = page.getByRole('dialog');
  await ask.getByText(/isn’t one of your sources/).waitFor();
  await shot('search-add-source');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  assert.ok(!(await settings()).sites.includes('evening'));
  assert.equal(await page.locator('.reader').count(), 0);
  await found.locator('a').click();
  await ask.getByRole('button', { name: 'Add and open' }).click();
  await page.locator('.reader h1', { hasText: 'Οι λίμνες του βορρά' }).waitFor();
  assert.ok((await settings()).sites.includes('evening'));
  assert.ok((await articles()).some((a) => a.title === 'Οι λίμνες του βορρά'));
});

feature('search: without a connection, only this device', { sources: ['morning'] }, async ({ page, context, go }) => {
  await context.setOffline(true);
  await go('#/search');
  await page.fill('.search-input', 'harbour');
  await page.locator('.search-results .item', { hasText: 'Harbour bridge reopens' }).waitFor();
  await page.fill('.search-input', 'λιμνες');
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.search-results .item').count(), 0);
  await context.setOffline(false);
});
