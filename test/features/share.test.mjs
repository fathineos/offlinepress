import { feature, assert, APP } from '../lib.mjs';

feature('share: a link anyone can open', { sources: ['morning'] }, async ({ page, context, go, articles, shot }) => {
  const a = (await articles()).find((x) => x.title === 'Harbour bridge reopens');
  await page.evaluate(() => { window.shared = []; Object.defineProperty(navigator, 'share', { configurable: true, value: async (s) => { shared.push(s); } }); });
  await go('#/a/' + a.id); // without the words in it: works, and shows the full address
  await page.waitForFunction(() => location.hash.endsWith('/harbour-bridge-reopens'));
  await page.getByRole('button', { name: 'Share' }).first().click();
  const [{ title, url }] = await page.evaluate(() => shared);
  assert.equal(title, a.title);
  assert.equal(url, new URL(`a/${a.id}/harbour-bridge-reopens`, APP).href);

  // Someone else opens it, with no app and nothing chosen; also with other words, or none.
  const guest = await (await context.browser().newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB' })).newPage();
  for (const link of [url, new URL(`a/${a.id}`, APP).href, new URL(`a/${a.id}/other-words`, APP).href]) {
    const res = await guest.goto(link);
    assert.equal(res.status(), 200, link);
    await guest.getByRole('heading', { name: a.title }).waitFor();
    assert.equal(guest.url(), url);
  }
  assert.match(await guest.content(), /quick brown fox/);
  await guest.screenshot({ path: `/results/${process.env.BROWSER}/share-page.png` });
  assert.equal((await guest.goto(new URL('a/' + '9'.repeat(24), APP).href)).status(), 404);
  await guest.context().close();
  await shot('share');
});

feature('share: copied where there is no share sheet; an article that isn’t here', { sources: ['morning'] }, async ({ page, go, articles }) => {
  const [a] = await articles();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.copied = x; } } });
  });
  await go('#/a/' + a.id);
  await page.getByRole('button', { name: 'Share' }).last().click();
  await page.getByText('Link copied').waitFor();
  assert.ok((await page.evaluate(() => copied)).includes(`/a/${a.id}/`));
  await go('#/a/' + '9'.repeat(24));
  await page.getByText('Article not found').waitFor();
  await page.getByRole('link', { name: 'Back' }).click();
  await page.waitForSelector('.item');
});
