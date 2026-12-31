import { feature, assert } from '../lib.mjs';

const files = (page) => page.evaluate(async () => (await (await caches.open(OPSync.MEDIA_CACHE)).keys()).length);
const stored = (page) => page.evaluate(async () => (await (await fetch('api/articles?site=talks&since=0')).json()).articles[0]);

feature('episodes: every one of a podcast; one downloaded, played and removed', { sources: ['morning'] }, async ({ page, go, articles, shot }) => {
  const ep = await stored(page);
  await go('#/sites');
  await page.locator('.site-row', { hasText: 'Test Talks' }).getByText('All episodes ›').click();
  await page.waitForSelector('.episodes li');
  const summary = page.locator('.show-actions + .hint');
  assert.match(await summary.innerText(), /^12 episodes · 0 on this device/);
  await page.getByRole('button', { name: /Download all 12 \(about / }).waitFor();
  await shot('episodes');

  // One the server can't get here: it says so, and can be tried again.
  const row = page.locator('.episodes li').first();
  await row.getByRole('button', { name: 'Download' }).click();
  await row.getByText('Failed').waitFor({ timeout: 20e3 });
  await row.getByRole('button', { name: 'Retry' }).waitFor();
  await shot('episodes-failed');

  // One the server has, on its own page: downloaded, it opens as an article.
  await go('#/e/' + ep.id);
  await page.locator('h1', { hasText: 'Episode one' }).waitFor();
  assert.equal(await files(page), 0);
  await page.getByRole('button', { name: /Download for offline/ }).click();
  await page.waitForFunction(() => location.hash.startsWith('#/a/'), null, { timeout: 20e3 });
  await page.locator('.offline-status.ok').waitFor();
  assert.equal(await files(page), 1);
  assert.deepEqual((await articles()).filter((a) => a.site === 'talks').map((a) => a.id), [ep.id], 'kept, though its source is off');
  await shot('episode-on-device');
});

feature('episodes: the ones on this device can be removed from the list', { sources: ['talks'] }, async ({ page, context, go, articles, shot }) => {
  const ep = await stored(page);
  // The feed's list has it too, as on a real server.
  await page.route('**/api/episodes?*', async (r) => { const res = await r.fetch(), j = await res.json(); j.episodes.unshift({ id: ep.id, title: ep.title, publishedAt: ep.publishedAt, duration: 120, bytes: 7e5 }); await r.fulfill({ response: res, json: j }); });
  await go('#/show/talks');
  const row = page.locator(`.episodes li[data-id="${ep.id}"]`);
  await row.getByText('✓ On device').waitFor();
  assert.match(await page.locator('.show-actions + .hint').innerText(), /1 on this device/);
  await shot('episodes-on-device');
  await row.getByRole('button', { name: 'Remove' }).click();
  await row.getByRole('button', { name: 'Download' }).waitFor();
  await page.waitForFunction(async () => !(await (await caches.open(OPSync.MEDIA_CACHE)).keys()).length); // the file goes just after its entry
  await row.getByRole('button', { name: 'Download' }).click();
  await row.getByText('✓ On device').waitFor({ timeout: 20e3 });
  assert.equal(await files(page), 1);
  assert.equal((await articles()).filter((a) => a.id === ep.id).length, 1);
  await page.unroute('**/api/episodes?*');
  await context.setOffline(true);
  await go('#/');
  await go('#/show/talks');
  await page.getByText('The full list of episodes needs a connection.').waitFor();
  await context.setOffline(false);
});

feature('episodes: one goes on from where it stopped', { sources: ['talks'] }, async ({ page, go, articles }) => {
  const [{ id }] = await articles();
  const open = async () => { await go('#/a/' + id); await page.waitForFunction(() => document.querySelector('.player')?.readyState > 0); };
  await open();
  await page.evaluate(async () => { const m = document.querySelector('.player'); m.muted = true; await m.play(); m.currentTime = 50; await new Promise((r) => setTimeout(r, 1200)); m.pause(); });
  await page.waitForTimeout(300);
  await go('#/');
  await page.reload(); // closed and opened again
  await page.waitForSelector('#view > *');
  await open();
  await page.waitForFunction(() => document.querySelector('.player').currentTime > 45);
  assert.ok(await page.evaluate(() => document.querySelector('.player').currentTime) < 60);
});
