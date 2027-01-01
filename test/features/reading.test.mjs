import { feature, assert } from '../lib.mjs';

const hash = (page) => page.evaluate(() => location.hash);
const swipe = (page, from, to) => page.evaluate(([from, to]) => {
  const el = document.querySelector('.reader');
  el.setPointerCapture = () => {}; // a made-up finger can't be captured (Firefox throws)
  const send = (type, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: 400 }));
  send('pointerdown', from);
  for (let i = 1; i <= 10; i++) send('pointermove', from + ((to - from) * i) / 10);
  send('pointerup', to);
}, [from, to]);

feature('reading: opening marks read, star, text size, vote', { sources: ['morning'] }, async ({ page, articles, eval: run, shot }) => {
  await page.locator('.item a').first().click();
  await page.waitForSelector('.reader h1');
  assert.match(await hash(page), /^#\/a\/[a-f0-9]{24}\/[a-z0-9-]+$/);
  assert.equal((await articles()).filter((a) => a.read).length, 1);
  await page.waitForFunction(() => [...document.querySelectorAll('.reader img')].some((i) => i.naturalWidth > 0));
  await shot('article');
  const size = () => run(() => parseFloat(getComputedStyle(document.querySelector('.content')).fontSize));
  const before = await size();
  await page.getByLabel('Larger text').click();
  await page.waitForTimeout(150);
  assert.ok(await size() > before);
  await page.locator('.star-btn').first().click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.star-btn.on').count(), 2);
  assert.equal(await page.locator('.note-bar').count(), 0, 'no pop-up for a star');
  await page.locator('.reader-tools.bottom .group button').first().click(); // 👍
  await page.waitForFunction(async () => Object.values(await OPDB.getMeta('votes', {})).some((v) => v.vote === 1 && v.sent));
});

feature('reading: swipe left opens the next, swipe right stars', { sources: ['morning'] }, async ({ page, articles }) => {
  await page.locator('.item a').first().click();
  await page.waitForSelector('.reader h1');
  const first = await hash(page);
  await swipe(page, 60, 330);
  await page.waitForTimeout(500);
  assert.equal((await articles()).filter((a) => a.starred).length, 1);
  await swipe(page, 330, 60);
  await page.waitForFunction((h) => location.hash !== h, first);
  assert.match(await hash(page), /^#\/a\//);
});

// The line under the top bar: how much of the article is read.
const line = (page) => page.evaluate(() => { const l = document.getElementById('read-line'); return l.hidden ? null : +getComputedStyle(l).getPropertyValue('--done'); });
const scrollTo = async (page, y) => { await page.evaluate((y) => window.scrollTo(0, y), y); await page.waitForTimeout(120); };
/** Where the end of the text comes on the screen. */
const textEnd = (page) => page.evaluate(() => document.querySelector('.content').getBoundingClientRect().bottom + scrollY - innerHeight);

feature('reading: a line shows how much is read', { sources: ['morning', 'talks'] }, async ({ page, go, articles, shot }) => {
  assert.equal(await line(page), null, 'none on the list');
  const all = await articles();
  await go('#/a/' + all.find((a) => !a.media).id);
  await page.waitForSelector('.reader h1');
  await page.waitForFunction(() => [...document.querySelectorAll('.reader img')].every((i) => i.complete));
  await page.waitForTimeout(200);
  assert.equal(await line(page), 0);
  await scrollTo(page, await textEnd(page) / 2);
  const half = await line(page);
  assert.ok(half > 0.45 && half < 0.55, 'half: ' + half);
  await shot('read-line');
  // Larger text: the same place is less of it, without a scroll.
  await page.evaluate(() => document.documentElement.style.setProperty('--fs', 1.6));
  await page.waitForTimeout(200);
  assert.ok(await line(page) < half);
  await scrollTo(page, Math.ceil(await textEnd(page)) + 1);
  assert.equal(await line(page), 1, 'the end of the text, not of the page');
  // The next one starts from nothing.
  await page.locator('.reader-tools.bottom button').last().click();
  await page.waitForFunction(() => scrollY === 0);
  await page.waitForTimeout(300);
  assert.equal(await line(page), 0);
  // One that fits the screen, an episode, and the list have none.
  await page.evaluate(() => { document.querySelector('.content').innerHTML = '<p>Short.</p>'; });
  await page.waitForTimeout(200);
  assert.equal(await line(page), null, 'it fits');
  await go('#/a/' + all.find((a) => a.media).id);
  await page.waitForSelector('.reader h1');
  await scrollTo(page, 50);
  assert.equal(await line(page), null, 'an episode');
  await go('#/');
  await scrollTo(page, 200);
  assert.equal(await line(page), null, 'the list');
});

feature('reading: the line in dark', { sources: ['morning'], colorScheme: 'dark' }, async ({ page, shot }) => {
  await page.locator('.item a').first().click();
  await page.waitForSelector('.reader h1');
  await scrollTo(page, 700);
  assert.ok(await line(page) > 0);
  await shot('read-line-dark');
});
