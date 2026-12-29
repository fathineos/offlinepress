import { feature, assert } from '../lib.mjs';

feature('account: sign in, the admin pages, sign out', async ({ page, go, shot }) => {
  await go('#/sites');
  const email = page.locator('input[type=email]'), send = page.locator('.account button[type=submit]');
  assert.ok(await send.isDisabled());
  await email.fill('test@example.com'); // the admin here (scripts/test.sh), without a code
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  await page.fill('input[name=source]', 'https://new.example/feed'); // the test server is offline: it says no
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /can’t add sources/.test(document.querySelector('#view').innerText));
  for (const [tab, has] of [['', '.tile'], ['/requests', '.admin'], ['/sources', '.admin .row']]) {
    await go('#/admin' + tab);
    await page.waitForSelector(has);
    await shot('admin' + tab.replace('/', '-'));
  }
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await email.waitFor();
});
