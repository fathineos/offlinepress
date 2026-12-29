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
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  assert.deepEqual((await articles()).filter((a) => a.starred || a.read).map((a) => [a.starred, a.read]), [[true, true]]);
});
