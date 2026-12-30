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
