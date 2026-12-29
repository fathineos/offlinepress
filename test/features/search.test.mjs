import { feature, assert } from '../lib.mjs';

const names = (page) => page.locator('.search-sources .row .label > span').allInnerTexts();

feature('search: Ctrl+K opens it, with every source', { sources: ['morning'] }, async ({ page, shot }) => {
  await page.keyboard.press('Control+KeyK');
  await page.waitForSelector('.search-input:focus');
  assert.equal(await page.locator('.search-sources .row').count(), 5);
  await shot('search');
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
