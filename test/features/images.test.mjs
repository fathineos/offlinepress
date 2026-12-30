import { feature, assert } from '../lib.mjs';

const cached = (page) => page.evaluate(async () => (await (await caches.open(OPSync.IMAGE_CACHE)).keys()).length);

feature('images: none downloaded until an article is asked for its own', async ({ page, context, go, shot, eval: run }) => {
  const asked = [];
  context.on('request', (r) => { if (/\/img\/[a-f0-9]{24}/.test(r.url())) asked.push(r.url()); });
  await go('#/sites');
  const row = (name) => page.locator('label.row', { hasText: name });
  await page.waitForFunction(() => /Needs ~/.test(document.querySelector('.needs[data-site=morning]')?.textContent));
  const wants = page.waitForRequest((r) => r.url().endsWith('api/storage'));
  await row('Download images').locator('input').click();
  assert.equal((await wants).postDataJSON().images, false);
  await row('Pictures inside articles').waitFor({ state: 'hidden' });
  await go('#/');
  await go('#/sites');
  await row('Pictures inside articles').waitFor({ state: 'hidden' });
  await row('Download images').scrollIntoViewIfNeeded();
  await shot('images-off');

  // A sync, the list and the search bring none.
  await run(async () => { await OPDB.saveSettings({ sites: ['morning', 'clips'], wifiOnly: false }); await OPSync.run(); });
  await go('#/');
  await page.waitForSelector('.item');
  assert.equal(await page.locator('.item img').count(), 0);
  await shot('images-list');
  await go('#/search');
  await page.locator('.search-input').fill('harbour');
  await page.waitForSelector('.search-results .item');
  assert.equal(await page.locator('.search-results img').count(), 0);

  // Nor does opening an article, until its link is pressed.
  await go('#/');
  await page.locator('.item a', { hasText: 'Harbour bridge' }).click();
  const link = page.locator('.reader .load-images');
  await link.waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.reader img:visible').count(), 0);
  assert.deepEqual(asked, [], 'no picture asked for so far');
  assert.equal(await cached(page), 0);
  await shot('images-link');
  await context.setOffline(true);
  await link.click();
  await page.waitForSelector('text=Connect to the internet to load them');
  await context.setOffline(false);
  await link.click();
  await page.waitForFunction(() => { const l = [...document.querySelectorAll('.reader img')]; return l.length === 2 && l.every((i) => i.complete && i.naturalWidth && !i.hidden); });
  assert.equal(await link.count(), 0);
  await shot('images-loaded');

  // Kept: shown at once the next time, in the list too.
  const read = await page.evaluate(() => location.hash);
  await go('#/');
  await page.locator('.item', { hasText: 'The garden that feeds' }).locator('img').waitFor(); // the same picture
  await go(read);
  await page.locator('.reader .lead').waitFor();
  assert.equal(await link.count(), 0);

  // A video's cover waits too.
  await go('#/');
  const video = await run(async () => (await OPDB.listArticles()).find((a) => a.siteId === 'clips').id);
  const image = await run(async (id) => (await OPDB.getArticle(id)).image, video);
  await run(async (url) => { await (await caches.open(OPSync.IMAGE_CACHE)).delete(new URL(url, location.href).href); }, image);
  await go('#/a/' + video);
  assert.equal(await page.locator('video').getAttribute('poster'), null);
  await link.click();
  assert.equal(await page.locator('video').getAttribute('poster'), image);

  // On again: the next sync brings those of the articles already here.
  const before = await cached(page);
  await run(async () => { await OPDB.saveSettings({ downloadImages: true, inlineImageDays: 0 }); await OPSync.run(); });
  assert.ok(await cached(page) > before, `${await cached(page)} after ${before}`);
});
