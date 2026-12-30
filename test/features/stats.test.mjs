import { feature, assert } from '../lib.mjs';

const signIn = async ({ page, go }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
};
const signOut = async ({ page, go }) => {
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await page.locator('input[type=email]').waitFor();
};

// Requests are counted, those of a sync apart, and none is refused.
feature('stats: requests and limits on trial', { sources: ['morning'] }, async (app) => {
  const { page, go, shot } = app;
  await signIn(app);
  const read = () => page.evaluate(async () => (await (await fetch('api/stats')).json()).traffic);
  const before = await read();
  assert.ok(before.sync.today > 0, 'the sync was counted as one');
  const search = (s) => s.limits.find((l) => l.kind === 'search');
  const codes = await page.evaluate(async () => {
    const all = [];
    for (let i = 0; i < 130; i++) all.push((await fetch('api/search?q=abc')).status); // over 60 a minute, even across two
    return [...new Set(all)];
  });
  assert.deepEqual(codes, [200], 'nothing is refused');
  const after = await read();
  assert.ok(search(after).over > search(before).over, 'over the limit is counted');
  assert.ok(search(after).peak > 60);
  assert.equal(after.sync.today, before.sync.today, 'after the sync, nothing counts as one');
  assert.equal(await page.evaluate(async () => (await fetch('api/sites')).headers.get('x-robots-tag')), 'noindex');
  await go('#/admin');
  const table = page.locator('table.limits');
  await table.waitFor();
  assert.equal(await table.locator('tbody tr').count(), 4);
  await page.locator('table.traffic').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => scrollBy(0, -110));
  await shot('requests');
  await signOut(app);
});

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
