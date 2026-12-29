import { feature, assert } from '../lib.mjs';

// A page that waits for the device's storage, left before it is drawn, mustn't land on the next one.
feature('navigation: a slow page never covers the one opened after it', { sources: ['morning'] }, async ({ page, go, articles, eval: run }) => {
  const [first, second] = await articles();
  await run(() => {
    for (const f of ['listArticles', 'getArticle']) {
      const real = OPDB[f];
      OPDB[f] = async (...a) => { const wait = window.slow; if (wait) await new Promise((r) => setTimeout(r, 800)); return real(...a); };
    }
  });
  const leave = async (from, to) => {
    await run(([from]) => { window.slow = true; location.hash = from; }, [from]);
    await page.waitForTimeout(150);
    await run(([to]) => { window.slow = false; location.hash = to; }, [to]);
    await page.waitForTimeout(1200);
  };
  await go('#/whatsnew');
  for (const from of ['#/', '#/sites', `#/a/${first.id}`]) {
    await leave(from, '#/search');
    assert.equal(await page.evaluate(() => location.hash), '#/search', `address after ${from}`);
    assert.equal(await page.locator('.search-input').count(), 1, `${from} was drawn over the search`);
    await go('#/whatsnew');
  }
  await leave(`#/a/${first.id}`, `#/a/${second.id}`);
  assert.equal(await page.locator('.reader h1').innerText(), second.title);
});
