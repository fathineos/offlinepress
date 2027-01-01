import { feature, assert, ownPage } from '../lib.mjs';

// The test server can't go online to look for feeds (test/server/ tests that part): what it would answer is played here.
async function signedIn({ page, go }) {
  await go('#/sites');
  await page.fill('input[type=email]', 'own@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
  await ownPage({ page, go });
  const app = { answer: null, asked: [] };
  await page.route('**/api/sources', async (r) => { app.asked.push(r.request().postDataJSON()); await r.fulfill({ status: app.answer.source ? 200 : 400, json: app.answer }); });
  app.add = async (url, answer) => { app.answer = answer; await page.fill('input[name=source]', url); await page.keyboard.press('Enter'); };
  return app;
}
/** One of their own, in the server's list from now on. */
async function listed(page, extra = {}) {
  const own = { id: 'c0000aaaa', name: 'My Weekly', lang: 'en', url: 'https://www.weekly.example/', kind: 'news', articles: 0, custom: true, ...extra }, state = { there: true };
  await page.route('**/api/sites', async (r) => { const res = await r.fetch(), j = await res.json(); if (state.there) j.sites.push(own); await r.fulfill({ response: res, json: j }); });
  await page.route('**/api/sources/c0000aaaa', async (r) => { state.there = false; await r.fulfill({ json: { ok: true } }); });
  return state;
}

feature('own source: added by its link, then removed', async ({ page, go, settings, shot }) => {
  const own = await signedIn({ page, go });
  const plus = page.locator('.account button[type=submit]');
  await page.fill('input[name=source]', 'not a link');
  assert.ok(await plus.isDisabled());
  await listed(page);
  await own.add('https://weekly.example', { source: 'c0000aaaa', name: 'My Weekly' });
  const mine = page.locator('.own-sources .row', { hasText: 'My Weekly' });
  await mine.waitFor();
  assert.deepEqual(own.asked, [{ url: 'https://weekly.example' }]);
  assert.ok((await settings()).sites.includes('c0000aaaa'), 'turned on');
  await shot('own-source');
  await page.locator('.source-filters .chip', { hasText: 'All' }).click(); // among all the others too
  await page.locator('.site-row', { hasText: 'My Weekly' }).getByText('Your source').waitFor();
  assert.ok(!await mine.isVisible());
  await page.locator('.source-filters .chip', { hasText: 'Yours' }).click();
  await mine.getByRole('button', { name: 'Remove' }).click();
  await page.getByText('Removed My Weekly').waitFor();
  assert.equal(await mine.count(), 0);
  assert.ok(!(await settings()).sites.includes('c0000aaaa'));
});

feature('own source: a site that asks not to be read is their call', async ({ page, go, shot }) => {
  const own = await signedIn({ page, go });
  await own.add('https://weekly.example', { error: 'robots' });
  const warning = page.locator('.account .warn');
  await warning.getByText('This site asks apps like this one not to read it.').waitFor();
  await shot('own-source-robots');
  await listed(page, { limited: true });
  own.answer = { source: 'c0000aaaa', name: 'My Weekly', limited: true };
  await warning.getByRole('button', { name: 'Add anyway' }).click();
  await page.getByText(/Added My Weekly, with limited access/).waitFor();
  assert.deepEqual(own.asked.at(-1), { url: 'https://weekly.example', ignoreRobots: true });
  await page.locator('.own-sources', { hasText: 'Limited access' }).waitFor();
});

feature('own source: what can’t be added waits for the admin, or says why', async ({ page, go, context, shot }) => {
  const own = await signedIn({ page, go });
  await own.add('https://hills.example/', { error: 'nofeed', request: 'r0000000000ff' });
  await page.getByText(/It needs a check by hand/).waitFor();
  const waits = page.locator('.own-requests .row', { hasText: 'hills.example' });
  await waits.getByText('Waiting for approval', { exact: true }).waitFor();
  await shot('own-source-waiting');
  await page.route('**/api/sources/requests/*', (r) => r.fulfill({ json: { ok: true } }));
  await waits.getByRole('button', { name: 'Cancel' }).click();
  await waits.waitFor({ state: 'detached' });
  for (const [answer, says] of [
    [{ error: 'ytvideo' }, /That is a single video/], [{ error: 'wait' }, /Too many tries/], [{ error: 'limit', max: 10 }, /You can add up to 10 sources/],
    [{ error: 'limit-video', max: 1 }, /You can add 1 video source/], [{ error: 'limit-audio', max: 3 }, /You can add up to 3 podcasts/],
  ]) { await own.add('https://hills.example/', answer); await page.locator('.account .err', { hasText: says }).waitFor(); }
  const asked = own.asked.length;
  await context.setOffline(true);
  await own.add('https://hills.example/', {});
  await page.getByText('Adding a source needs a connection.').waitFor();
  assert.equal(own.asked.length, asked);
  await context.setOffline(false);
});

feature('own source: under a chip of its own, signed in only', async ({ page, go, shot }) => {
  const chip = page.locator('.source-filters .chip', { hasText: 'Yours' }), link = page.locator('input[name=source]');
  await go('#/sources');
  await page.waitForSelector('.site-row');
  assert.equal(await chip.count(), 0);
  await signedIn({ page, go });
  assert.ok(await link.isVisible());
  assert.ok(!await page.locator('.site-row').first().isVisible());
  assert.ok(!await page.locator('.country').isVisible());
  await shot('own-chip');
  // Searching is in all of them.
  await page.locator('.search-input').pressSequentially('morning');
  await page.locator('.site-row', { hasText: 'Morning Paper' }).waitFor();
  assert.ok(!await link.isVisible());
  assert.equal(await chip.getAttribute('aria-pressed'), 'false');
  await chip.click();
  assert.equal(await page.locator('.search-input').inputValue(), '');
  await go('#/sites');
  await page.waitForSelector('.account-card');
  assert.equal(await link.count(), 0, 'not in Settings any more');
  // Signed out: gone from there too.
  await page.locator('.sign-out').click();
  await page.waitForSelector('input[type=email]');
  await go('#/sources');
  await page.waitForSelector('.site-row');
  assert.equal(await chip.count(), 0);
});
