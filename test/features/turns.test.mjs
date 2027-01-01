import { feature, assert, until } from '../lib.mjs';

/** Goes there and says which pages moved and how, and what was still. Held midway for a picture with `shot`. */
const turn = async (page, to, shot) => {
  await page.evaluate((to) => {
    window.seen = null;
    const real = Document.prototype.startViewTransition;
    document.startViewTransition = (f) => {
      const t = real.call(document, f);
      window.seen = 'asked';
      t.ready.then(() => {
        const all = document.getAnimations().filter((a) => a.animationName?.startsWith('turn-'));
        window.seen = { way: document.documentElement.dataset.turn, pages: Object.fromEntries(all.map((a) => [a.effect.pseudoElement.match(/-(old|new)\(/)[1], a.animationName])) };
        if (window.hold) for (const a of all) { a.pause(); a.currentTime = 120; }
      }, () => { window.seen = 'at once'; });
      return t;
    };
    if (to === 'back') history.back(); else location.hash = to;
  }, to);
  await page.waitForTimeout(700);
  if (shot) { await shot(); await page.evaluate(() => document.getAnimations().forEach((a) => a.finish())); }
  await until(page, () => !document.documentElement.dataset.turn);
  return page.evaluate(() => window.seen);
};
const ON = { way: 'on', pages: { old: 'turn-under', new: 'turn-over' } }, BACK = { way: 'back', pages: { old: 'turn-away', new: 'turn-up' } };

feature('turns: a page slides in over the last one, and away going back', { sources: ['morning', 'talks'] }, async ({ page, articles, shot }) => {
  const [first, second] = (await articles()).filter((a) => a.site === 'morning');
  await page.evaluate(() => { window.hold = true; });
  assert.deepEqual(await turn(page, `#/a/${first.id}`, () => shot('turn-on')), ON);
  assert.equal(await page.locator('.reader h1').innerText(), first.title);
  assert.deepEqual(await turn(page, '#/', () => shot('turn-back')), BACK, 'the list is always back');
  await page.evaluate(() => { window.hold = false; });
  assert.deepEqual(await turn(page, '#/sites'), ON); assert.deepEqual(await turn(page, '#/sources'), ON); assert.deepEqual(await turn(page, '#/show/talks'), ON);
  assert.deepEqual(await turn(page, 'back'), BACK, 'the browser’s back'); assert.deepEqual(await turn(page, '#/sites'), BACK, 'the page’s own ‹');
  assert.deepEqual(await turn(page, `#/a/${first.id}`), ON); assert.deepEqual(await turn(page, `#/a/${second.id}`), ON, 'the next article'); assert.deepEqual(await turn(page, 'back'), BACK);
});

feature('turns: the list is where it was after an article, and can be tapped at once', { sources: ['morning', 'evening'] }, async ({ page, go }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await page.evaluate(() => scrollTo(0, 300)); await page.waitForTimeout(100);
  const at = await page.evaluate(() => scrollY); assert.ok(at > 100, 'scrolled');
  await page.evaluate(() => [...document.querySelectorAll('.item a')].find((a) => a.getBoundingClientRect().top > 80).click());
  await page.waitForSelector('.reader'); await until(page, () => !document.documentElement.dataset.turn);
  assert.equal(await page.evaluate(() => scrollY), 0, 'the article at its top');
  await go('#/'); await until(page, () => !document.documentElement.dataset.turn);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - at) < 150, 'about where it was');
  // Three pages in a hurry: the last one is what stays.
  await page.evaluate(() => { location.hash = '#/sites'; setTimeout(() => { location.hash = '#/search'; }, 40); setTimeout(() => { location.hash = '#/sources'; }, 90); });
  await page.waitForTimeout(900);
  assert.equal(await page.locator('.source-filters').count(), 1); assert.equal(await page.evaluate(() => document.documentElement.dataset.turn), undefined);
});

feature('turns: none for less motion, or for a page that is slow to draw', { sources: ['morning'] }, async ({ page, go, articles }) => {
  const [a] = await articles();
  await page.evaluate(() => { const real = OPDB.getArticle; OPDB.getArticle = async (...x) => { await new Promise((r) => setTimeout(r, window.slow || 0)); return real(...x); }; window.slow = 900; });
  const began = Date.now();
  await turn(page, `#/a/${a.id}`); assert.equal(await page.evaluate(() => window.seen), 'at once'); await page.waitForSelector('.reader h1'); assert.ok(Date.now() - began < 4000);
  await page.evaluate(() => { window.slow = 0; }); await go('#/');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await turn(page, '#/sites'), null, 'not asked for'); assert.equal(await page.locator('.delete-data').count(), 1);
});
