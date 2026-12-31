import { feature, assert } from '../lib.mjs';

/** The browser says the app can be installed; `outcome`: what they choose in its dialog. */
const offer = (page, outcome) => page.evaluate((outcome) => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  Object.assign(e, { prompt: () => { window.prompted = (window.prompted || 0) + 1; }, userChoice: Promise.resolve({ outcome }) });
  dispatchEvent(e);
}, outcome);

feature('install: suggested on the list until it is closed', { sources: ['morning'] }, async ({ page, go, shot }) => {
  const card = page.locator('.install-card');
  assert.equal(await card.count(), 0);
  await offer(page, 'dismissed');
  await card.waitFor();
  await shot('install');
  await card.getByRole('button', { name: 'Close' }).click();
  await go('#/sites'); await go('#/');
  await page.waitForSelector('.item');
  assert.equal(await card.count(), 0);
  // Still in Settings, where it opens the browser's dialog.
  await go('#/sites');
  await page.getByRole('button', { name: /Install the app/ }).click();
  assert.equal(await page.evaluate(() => prompted), 1);
});

feature('install: from the card; installed, nothing more is said', { sources: ['morning'] }, async ({ page, go }) => {
  await offer(page, 'accepted');
  await page.locator('.install-card').getByRole('button', { name: 'Install' }).click();
  await page.locator('.install-card').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => prompted), 1);
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await go('#/sites');
  assert.equal(await page.locator('.install-ui').count(), 0);
});

feature('install: on an iPhone, the steps', { sources: ['morning'], userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }, async ({ page, shot }) => {
  const card = page.locator('.install-card');
  await card.getByRole('button', { name: 'Install' }).click();
  await card.getByText(/tap Share .*Add to Home Screen/).waitFor();
  await shot('install-iphone');
});
