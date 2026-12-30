import { feature, assert } from '../lib.mjs';

feature('storage: what each source needs, with the current settings', async ({ page, go, shot }) => {
  const need = (id) => page.locator(`.needs[data-site=${id}]`);
  const text = (id) => need(id).innerText();
  await go('#/sites');
  await page.waitForFunction(() => /Needs ~\d/.test(document.querySelector('.needs[data-site=clips]')?.textContent));
  assert.match(await text('morning'), /Needs ~[\d.]+ MB/);
  await need('clips').scrollIntoViewIfNeeded();
  await shot('storage');
  assert.equal(await need('soon').textContent(), '', 'nothing stored yet: not known');

  // Asks again with the new settings.
  const asked = page.waitForRequest((r) => r.url().endsWith('api/storage'));
  await page.locator('label.row', { hasText: 'Download quality' }).locator('select').selectOption('low');
  assert.equal((await asked).postDataJSON().quality, 'low');

  const [few, all] = await page.evaluate(() => Promise.all([1, 0].map(async (inlineImageDays) =>
    (await (await fetch('api/storage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites: ['morning'], keepDays: 30, inlineImageDays }) })).json()).sizes.morning)));
  assert.ok(few > 0 && few <= all, `${few} with a day's pictures, ${all} with all`);

  // No downloads of videos and podcasts: nothing needed for them, still for articles.
  await page.locator('label.row', { hasText: 'Download videos and podcasts' }).locator('input').click();
  await page.waitForFunction(() => document.querySelector('.needs[data-site=clips]').textContent === '');
  assert.match(await text('morning'), /Needs ~/);
});

feature('storage: what a synced source really takes', { sources: ['clips', 'morning'] }, async ({ page, go, shot }) => {
  const text = (id) => page.locator(`.needs[data-site=${id}]`).textContent();
  await go('#/sites');
  await page.waitForFunction(() => ['clips', 'morning'].every((id) => /Uses [\d.]+ MB/.test(document.querySelector(`.needs[data-site=${id}]`)?.textContent)));
  const [saved, file] = await page.evaluate(async () => {
    const a = (await OPDB.listArticles()).find((x) => x.siteId === 'clips');
    return [(await OPDB.getMeta('siteBytes')).clips, await OPSync.cachedMediaBytes(a)];
  });
  assert.ok(saved >= file && saved < file + 1e6, `${saved} for a file of ${file}`);
  await page.waitForFunction(() => /Needs ~/.test(document.querySelector('.needs[data-site=talks]').textContent)); // not on: an estimate
  await page.locator('.needs[data-site=clips]').scrollIntoViewIfNeeded();
  await shot('storage-synced');

  // Turned off: its files go, and the estimate is back.
  page.on('dialog', (d) => d.accept());
  await page.locator('label.row', { has: page.locator('.needs[data-site=clips]') }).locator('input').click();
  await page.waitForFunction(() => /Needs ~/.test(document.querySelector('.needs[data-site=clips]')?.textContent));
  await page.waitForFunction(async () => !(await OPDB.getMeta('siteBytes')).clips);
  await page.locator('.note-bar[data-kind=brief]', { hasText: 'Removed 1 article from Test Clips' }).waitFor();
  await shot('source-removed');
  assert.match(await text('morning'), /Uses /);
});
