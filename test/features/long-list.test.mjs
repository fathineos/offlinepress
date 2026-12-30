import { feature, assert } from '../lib.mjs';

// A phone with many sources has thousands of articles: the list is drawn a part at a time.
const N = 900;
const fill = (page) => page.evaluate(async (N) => {
  const now = Date.now(), list = [];
  for (let i = 0; i < N; i++) list.push({ id: (0x100000 + i).toString(16).padStart(24, '0'), siteId: i % 2 ? 'morning' : 'evening', title: `Number ${i}`, excerpt: 'Text', content: '<p>Text of the article.</p>'.repeat(40), image: null, lang: 'en', wordCount: 300, publishedAt: now - 30 * 86400e3 - i * 1200e3, fetchedAt: now });
  await OPDB.addArticles(list);
}, N);
const state = (page) => page.evaluate(() => {
  const li = [...document.querySelectorAll('.list > li')];
  return {
    items: li.filter((e) => e.classList.contains('item')).map((e) => e.querySelector('h2').textContent),
    // Two headings in a row, the same one twice, or one at the end: something is off.
    headings: li.filter((e, i) => e.classList.contains('day') && (!li[i + 1] || li[i + 1].classList.contains('day'))).length,
    twice: ((d) => d.length - new Set(d).size)(li.filter((e) => e.classList.contains('day')).map((e) => e.textContent)),
  };
});
const chip = (page, name) => page.locator('.chip', { hasText: name }).click();

feature('long list: drawn as you scroll, whole and in order', { sources: ['morning', 'evening', 'talks'] }, async ({ page, go, shot }) => {
  await fill(page);
  await chip(page, 'Articles');
  await page.waitForTimeout(500);
  const first = await state(page);
  assert.ok(first.items.length >= 40 && first.items.length < 200, `${first.items.length} rows at first`);
  const total = Number(await page.locator('.chip[aria-pressed=true] small').innerText());
  assert.ok(total > N);
  for (let i = 0; i < 80 && (await page.locator('.item').count()) < total; i++) {
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(60);
  }
  const all = await state(page);
  assert.equal(all.items.length, total);
  assert.deepEqual(all.items.filter((x) => x.startsWith('Number')), Array.from({ length: N }, (_, i) => `Number ${i}`));
  assert.deepEqual([all.headings, all.twice], [0, 0], 'day headings');
  await shot('long-list-end');
  // Another chip starts at the top, with a part of its list.
  await page.evaluate(() => document.querySelector('.chip').click());
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.ok((await state(page)).items.length < 200);
});

feature('long list: the place is kept, and changes show', { sources: ['morning', 'evening', 'talks'] }, async ({ page, context, go, eval: run }) => {
  await fill(page);
  await chip(page, 'Articles');
  await page.waitForTimeout(300);
  for (let i = 0; i < 12; i++) { await page.evaluate(() => scrollBy(0, 2500)); await page.waitForTimeout(80); }
  // The first row in sight; read it, and come back to where it was.
  const inSight = () => page.evaluate(() => [...document.querySelectorAll('.item')].findIndex((e) => e.getBoundingClientRect().top > 70));
  const y = await page.evaluate(() => scrollY), n = await inSight();
  assert.ok(n > 100, `scrolled to row ${n}`);
  const row = page.locator('.item').nth(n), title = await row.locator('h2').innerText();
  const unread = () => page.locator('.chip').first().locator('small').innerText().then(Number);
  const before = await unread();
  await row.locator('a').click();
  await page.waitForSelector('.reader h1');
  assert.equal(await page.locator('.reader h1').innerText(), title);
  await page.waitForTimeout(300);
  await go('#/');
  await page.waitForTimeout(400);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) < 5, 'back where it was');
  assert.equal(await unread(), before - 1, 'the one read is counted');
  assert.equal(await page.locator('.item h2', { hasText: new RegExp(`^${title}$`) }).count(), 0, 'and left the list');
  // A redraw (a sync's end does this) keeps the place too.
  await run(() => dispatchEvent(new HashChangeEvent('hashchange')));
  await page.waitForTimeout(400);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) < 5, 'kept over a redraw');
  // Marked read in another tab.
  const other = await context.newPage();
  await other.goto(page.url().split('#')[0]);
  await other.waitForSelector('.item');
  await other.evaluate(async () => { const a = (await OPDB.listArticles()).filter((x) => !x.read).slice(0, 5); await OPDB.setRead(a.map((x) => x.id), true); });
  await other.close();
  await page.waitForTimeout(200);
  await chip(page, 'Unread');
  await page.waitForTimeout(300);
  assert.equal(await unread(), before - 6, 'the other tab\'s changes are seen');
  // What is kept in memory is what is stored.
  assert.deepEqual(await run(async () => {
    const flat = (l) => l.map(({ content, ...a }) => JSON.stringify(Object.entries(a).sort())).sort();
    const [a, b] = [flat(await OPDB.listArticles()), flat(await OPDB.allArticles())];
    return a.filter((x, i) => x !== b[i]);
  }), []);
  // All read at once, then undone.
  await page.click('#mark-all-btn');
  await page.waitForTimeout(700);
  assert.equal(await unread(), 0);
  await page.locator('.toast-action').click();
  await page.waitForTimeout(700);
  assert.equal(await unread(), before - 6);
});

feature('long list: rows marked read one by one bring the next ones', { sources: ['morning', 'evening'] }, async ({ page }) => {
  await fill(page);
  await page.locator('.chip').first().click();
  await page.waitForTimeout(400);
  // The last row drawn, and those before it.
  const { last, key } = await page.evaluate(() => { const r = document.querySelectorAll('.item'); return { last: r.length - 1, key: r[r.length - 1].querySelector('h2').textContent }; });
  for (let i = 0; i < 3; i++) await page.evaluate((n) => document.querySelectorAll('.item a')[n].dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true })), last - i);
  await page.waitForTimeout(1000);
  const s = await state(page);
  assert.ok(!s.items.includes(key));
  assert.ok(s.items.length > last, 'more were drawn');
  assert.deepEqual([s.headings, s.twice], [0, 0], 'day headings');
});
