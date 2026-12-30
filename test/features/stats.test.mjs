import { feature, assert } from '../lib.mjs';

feature('stats: people by whole days', async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  await go('#/admin');
  const row = page.locator('table.stats tbody tr', { hasText: 'Coming Soon' });
  await row.waitFor();
  assert.deepEqual(await row.locator('td').allInnerTexts(), ['Coming Soon', '1', '2', '4', '5']); // see test/seed.mjs
  await row.scrollIntoViewIfNeeded();
  await shot('stats');
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await page.locator('input[type=email]').waitFor();
});
