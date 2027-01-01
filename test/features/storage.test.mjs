import { feature, assert, until } from '../lib.mjs';

feature('storage: what each source needs, with the current settings', async ({ page, go, shot }) => {
  const need = (id) => page.locator(`.needs[data-site=${id}]`);
  const text = (id) => need(id).innerText();
  await go('#/sources');
  await page.waitForFunction(() => /Needs ~\d/.test(document.querySelector('.needs[data-site=clips]')?.textContent));
  assert.match(await text('morning'), /Needs ~[\d.]+ MB/);
  await need('clips').scrollIntoViewIfNeeded();
  await shot('storage');
  assert.equal(await need('soon').textContent(), '', 'nothing stored yet: not known');

  // Asks again with the new settings.
  await go('#/sites');
  await page.locator('label.row', { hasText: 'Download quality' }).locator('select').selectOption('low');
  const asked = page.waitForRequest((r) => r.url().endsWith('api/storage'));
  await go('#/sources');
  assert.equal((await asked).postDataJSON().quality, 'low');

  const [few, all] = await page.evaluate(() => Promise.all([1, 0].map(async (inlineImageDays) =>
    (await (await fetch('api/storage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites: ['morning'], keepDays: 30, inlineImageDays }) })).json()).sizes.morning)));
  assert.ok(few > 0 && few <= all, `${few} with a day's pictures, ${all} with all`);

  // No downloads of videos and podcasts: nothing needed for them, still for articles.
  await go('#/sites');
  await page.locator('label.row', { hasText: 'Download videos and podcasts' }).locator('input').click();
  await go('#/sources');
  await page.waitForFunction(() => document.querySelector('.needs[data-site=morning]')?.textContent && document.querySelector('.needs[data-site=clips]').textContent === '');
  assert.match(await text('morning'), /Needs ~/);
});

feature('storage: what a synced source really takes', { sources: ['clips', 'morning'] }, async ({ page, go, shot }) => {
  const text = (id) => page.locator(`.needs[data-site=${id}]`).textContent();
  await go('#/sources');
  await page.waitForFunction(() => ['clips', 'morning'].every((id) => /Uses [\d.]+ MB/.test(document.querySelector(`.needs[data-site=${id}]`)?.textContent)));
  const [saved, file] = await page.evaluate(async () => {
    const a = (await OPDB.listArticles()).find((x) => x.siteId === 'clips');
    return [(await OPDB.getMeta('siteBytes')).clips, await OPSync.cachedMediaBytes(a)];
  });
  assert.ok(saved >= file && saved < file + 1e6, `${saved} for a file of ${file}`);
  await go('#/sources');
  await page.waitForFunction(() => /Needs ~/.test(document.querySelector('.needs[data-site=talks]').textContent)); // not on: an estimate
  await go('#/sources');
  await page.locator('.needs[data-site=clips]').scrollIntoViewIfNeeded();
  await shot('storage-synced');

  // Turned off: its files go, and the estimate is back.
  page.on('dialog', (d) => d.accept());
  await page.locator('label.row', { has: page.locator('.needs[data-site=clips]') }).locator('input').click();
  await page.waitForFunction(() => /Needs ~/.test(document.querySelector('.needs[data-site=clips]')?.textContent));
  await until(page, async () => !(await OPDB.getMeta('siteBytes')).clips);
  await page.locator('.note-bar[data-kind=brief]', { hasText: 'Removed 1 article from Test Clips' }).waitFor();
  await shot('source-removed');
  assert.match(await text('morning'), /Uses /);
});

feature('storage: how many are synced, only for sources that are on, out of those in the time kept', { sources: ['morning', 'clips'] }, async ({ page, go, shot }) => {
  const counts = (id) => page.locator(`.counts[data-site=${id}]`);
  const says = (id, re) => page.waitForFunction(([id, re]) => new RegExp(re).test(document.querySelector(`.counts[data-site=${id}]`)?.textContent), [id, re]);
  await go('#/sources');
  const onServer = await page.evaluate(async () => (await (await fetch('api/sites')).json()).sites.find((s) => s.id === 'morning').articles);
  await says('morning', `Synced ${onServer - 1} of ${onServer - 1} articles`); // one is older than a week
  assert.match(await counts('clips').textContent(), /Synced 1 of 1 episode/);
  for (const id of ['talks', 'evening']) assert.equal(await counts(id).textContent(), '', 'off: nothing');
  await go('#/sources');
  await counts('morning').scrollIntoViewIfNeeded();
  await shot('synced-counts');

  // Kept for longer: the older one counts too.
  await go('#/sites');
  await page.locator('label.row', { hasText: 'Keep articles for' }).locator('select').selectOption('14');
  await go('#/sources');
  await says('morning', `Synced ${onServer - 1} of ${onServer} articles`);

  // Off, and on again.
  page.on('dialog', (d) => d.accept());
  const toggle = page.locator('label.row', { has: counts('morning') }).locator('input');
  await toggle.click(); await says('morning', '^$');
  await toggle.click(); await says('morning', `Synced ${onServer} of ${onServer} articles`);
});

feature('storage: deleting offline data frees the space, and only this app\'s is counted', { sources: ['clips', 'morning'] }, async ({ page, go, articles, eval: run }) => {
  // Another app's, on the same address: neither counted nor deleted.
  await run(async () => { await (await caches.open('someone-elses')).put('file', new Response(new Blob([new Uint8Array(20 * 1048576)]))); });
  const used = async () => parseFloat(await page.locator('[data-fact=used]').textContent());
  await go('#/sites');
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-fact=used]')?.textContent) > 1);
  assert.ok(await used() < 15, `${await used()} MB`);
  page.on('dialog', (d) => d.accept());
  await page.locator('.delete-data').click();
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-fact=used]')?.textContent) === 0);
  assert.equal((await articles()).length, 0);
  assert.deepEqual(await run(async () => (await caches.keys()).filter((n) => /^(op-(images|media)|someone)/.test(n))), ['someone-elses']);
  assert.ok((await run(() => OPDB.getSettings())).sites.includes('morning'), 'the choices stay');
  await page.waitForTimeout(1500);
  assert.equal(await used(), 0);
});

// Out of the house in the middle of a sync: the episode under way comes, the others wait for Wi-Fi.
feature('storage: Wi-Fi gone during a sync', async ({ eval: run }) => {
  const r = await run(async () => {
    const net = { type: 'wifi' };
    Object.defineProperty(navigator, 'connection', { value: net, configurable: true });
    await OPDB.saveSettings({ sites: ['talks', 'clips'], wifiOnly: true });
    const first = await OPSync.run({ onProgress: (p) => { if (p.phase === 'media') net.type = 'cellular'; } });
    net.type = 'wifi';
    const second = await OPSync.run();
    return { got: first.media, waiting: first.mediaSkipped, later: second.media };
  });
  assert.deepEqual(r, { got: 1, waiting: 1, later: 1 });
});
