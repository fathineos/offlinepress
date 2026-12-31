import { feature, assert } from '../lib.mjs';

// This server signs in without a code (nothing here can send an email): the code's answers are played.
feature('sign in: the code from the email', async ({ page, go, shot }) => {
  const asked = [];
  let login = { id: 'l1' }, verify = { error: 'code', triesLeft: 3 };
  await page.route('**/api/login', (r) => { asked.push(r.request().postDataJSON()); return r.fulfill({ json: login }); });
  await page.route('**/api/login/verify', (r) => { asked.push(r.request().postDataJSON()); return r.fulfill({ status: verify.ok ? 200 : 400, json: verify }); });
  await go('#/sites');
  const email = page.locator('input[type=email]'), code = page.locator('input[name=code]'), go2 = page.locator('.account button[type=submit]'), err = page.locator('.account .err');
  await email.fill('reader@nowhere');
  assert.ok(await go2.isDisabled(), 'not an address');
  await email.fill('New@Example.com');
  await go2.click();
  await page.getByText('new@example.com').waitFor();
  assert.deepEqual(asked, [{ email: 'new@example.com', lang: 'en' }]);
  await shot('sign-in-code');
  await page.reload(); // reading the email in another app: still waiting for the code
  await code.fill('12345');
  assert.ok(await go2.isDisabled());
  await code.fill('123 456');
  await go2.click();
  await err.getByText('That code is not right. 3 tries left.').waitFor();
  assert.deepEqual(asked.at(-1), { id: 'l1', code: '123 456' });
  verify = { error: 'expired', triesLeft: 0 };
  await go2.click();
  await err.getByText('That code has expired. Ask for a new one.').waitFor();

  login = { error: 'wait', retryAfter: 40 };
  await page.getByRole('button', { name: 'send a new code' }).click();
  await err.getByText('You can ask again in 40 seconds').waitFor();
  login = { error: 'wait', retryAfter: 3000 };
  await page.getByRole('button', { name: 'send a new code' }).click();
  await err.getByText('Please try again in an hour').waitFor();
  login = { id: 'l2' };
  await page.getByRole('button', { name: 'send a new code' }).click();
  await page.getByText('A new code is on its way.').waitFor();

  await page.getByRole('button', { name: 'use another address' }).click();
  await email.fill('other@example.com');
  await go2.click();
  await page.getByText('other@example.com').waitFor();
  verify = { ok: true, id: 'u1' };
  await page.route('**/api/me', (r) => r.fulfill({ json: { signIn: true, user: { id: 'u1', since: 1 }, requests: [], sourceMax: 10 } }));
  await code.fill('654321');
  await page.keyboard.press('Enter');
  await page.getByText('Signed in', { exact: true }).first().waitFor();
  assert.deepEqual(asked.at(-1), { id: 'l2', code: '654321' });
  await page.locator('.account-card', { hasText: 'other@example.com' }).waitFor();
  await page.waitForSelector('input[name=source]');
  await shot('signed-in');
});

feature('sign in: not without a connection', async ({ page, context, go }) => {
  await go('#/sites');
  await context.setOffline(true);
  await page.fill('input[type=email]', 'new@example.com');
  await page.keyboard.press('Enter');
  await page.getByText('Signing in needs a connection.').waitFor();
  await context.setOffline(false);
});
