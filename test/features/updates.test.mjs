import { feature, assert } from '../lib.mjs';

feature('updates: after one, what is new; every version’s notes', { sources: ['morning'] }, async ({ page, go, shot }) => {
  await page.evaluate(() => OPDB.setMeta('seenVersion', '0.69.0'));
  await page.reload();
  const bar = page.locator('.note-bar', { hasText: /Updated to version \d/ });
  await bar.waitFor();
  await bar.getByRole('button', { name: "What's new" }).click();
  const sheet = page.getByRole('dialog', { name: "What's new" });
  assert.ok(await sheet.locator('.version').count() >= 1);
  assert.equal(await sheet.getByRole('heading', { name: /Version 0\.69\.0/ }).count(), 0, 'only since theirs');
  await shot('updates-notes');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await page.waitForSelector('.item');
  await page.waitForTimeout(1800);
  assert.equal(await page.getByText(/Updated to version/).count(), 0, 'once');
  await go('#/sites');
  await page.locator('a.row', { hasText: "What's new" }).click();
  await page.getByText(/You have version \d/).waitFor();
  assert.ok(await page.locator('.whatsnew .version').count() > 10);
  await shot('updates-whatsnew');
});

feature('updates: a new version is offered, and waits', { sources: ['morning'] }, async ({ page, go, shot }) => {
  const took = () => page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange'))); // as when a new one takes over
  await took();
  const bar = page.locator('.update-bar[data-kind=update]');
  await bar.getByText('A new version is available.').waitFor();
  await go('#/sites');
  assert.ok(await bar.isVisible(), 'on every page');
  await shot('updates-available');
  await took();
  assert.equal(await bar.count(), 1);
  await bar.getByRole('button', { name: 'Dismiss' }).click();
  assert.equal(await bar.count(), 0);
  await took();
  await page.evaluate(() => { window.before = true; });
  await bar.getByRole('button', { name: 'Reload' }).click();
  await page.waitForFunction(() => !window.before && document.querySelector('#view > *'));
});
