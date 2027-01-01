import { feature, assert, ownPage } from '../lib.mjs';

feature('account: sign in, the admin pages, sign out', async ({ page, go, shot }) => {
  const asked = [];
  page.on('request', (r) => { if (r.url().includes('js/admin.js')) asked.push(r.url()); });
  await go('#/sites');
  const email = page.locator('input[type=email]'), send = page.locator('.account button[type=submit]');
  assert.ok(await send.isDisabled());
  await email.fill('test@example.com'); // the admin here (scripts/test.sh), without a code
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
  await ownPage({ page, go });
  await page.fill('input[name=source]', 'https://new.example/feed'); // the test server is offline: it says no
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /can’t add sources/.test(document.querySelector('#view').innerText));
  assert.equal(asked.length, 0); // the admin pages' code comes only when one is opened
  for (const [tab, has] of [['', '.tile'], ['/sources', '.admin .row']]) {
    await go('#/admin' + tab);
    await page.waitForSelector(has);
    await shot('admin' + tab.replace('/', '-'));
  }
  assert.equal(asked.length, 1);
  // On Sources: an icon can be generated only once there's a link.
  const make = page.getByRole('button', { name: 'Generate icon' });
  assert.ok(await make.isDisabled());
  await page.fill('input[name=default-source]', 'https://new.example/feed');
  assert.ok(await make.isEnabled());
  await shot('admin-add-default');
  await page.fill('input[name=default-source]', '');
  assert.ok(await make.isDisabled());
  await go('#/sites');
  await page.locator('.account-card').waitFor();
  await shot('account-signed-in');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await email.waitFor();
});
