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

feature('navigation: short messages come in the pop-up bar, and go by themselves', { sources: ['morning'] }, async ({ page, go, shot }) => {
  const bars = page.locator('.note-bar'), brief = page.locator('.note-bar[data-kind=brief]');
  await page.locator('.item a').first().click();
  await page.locator('.reader .on-tick').first().click();
  await brief.getByText('Marked as unread').waitFor();
  await shot('message');
  await brief.waitFor({ state: 'detached' });

  // One that stays, and a short one: one above the other.
  await go('#/sites');
  await page.locator('label.row', { has: page.locator('.needs[data-site=talks]') }).locator('input').click();
  await page.locator('.note-bar[data-kind=synced]').waitFor();
  await page.waitForFunction(() => !OPSync.running && !document.querySelector('.note-bar[data-kind=brief]'));
  await go('#/');
  await page.locator('.item a').first().click();
  await page.locator('.reader .on-tick').first().click();
  await brief.waitFor();
  assert.equal(await bars.count(), 2);
  const [a, b] = await bars.evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  assert.ok(a[1] <= b[0], 'neither over the other');
  assert.ok(b[1] < 844, 'on the screen');
  await shot('messages');
  assert.equal(await page.locator('.toast').count(), 0);
});
