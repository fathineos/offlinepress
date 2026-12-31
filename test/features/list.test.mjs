import { feature, assert } from '../lib.mjs';

/** Drag the first item sideways, as a finger does. */
async function drag(page, dx, dy = 0) {
  const b = await page.locator('.item a').first().boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  return () => page.mouse.up();
}
const unread = async (articles) => (await articles()).filter((a) => !a.read).length;

feature('list: ✓✓ marks all as read, Undo brings them back', { sources: ['morning'] }, async ({ page, articles, shot }) => {
  const all = page.locator('#mark-all-btn');
  await all.click();
  await page.getByText('Marked 6 as read').waitFor();
  await page.getByText('All caught up').waitFor();
  assert.equal(await unread(articles), 0);
  assert.ok(await all.isDisabled());
  await shot('list-caught-up');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForSelector('.item');
  assert.equal(await page.locator('.item').count(), 6);
  assert.equal(await unread(articles), 6);
  // Only what the list shows: one source's.
  assert.ok(await all.isEnabled());
});

feature('list: ✓✓ under one source leaves the others', { sources: ['morning', 'evening'] }, async ({ page, articles }) => {
  await page.locator('.source', { hasText: 'Εσπερινά' }).click();
  await page.locator('#mark-all-btn').click();
  await page.getByText('Marked 4 as read').waitFor();
  const left = (await articles()).filter((a) => !a.read);
  assert.deepEqual([...new Set(left.map((a) => a.site))], ['morning']);
  assert.equal(left.length, 6);
});

feature('list: Include read shows them again', { sources: ['morning', 'talks'] }, async ({ page, shot }) => {
  const chip = page.locator('.chip', { hasText: 'Articles' });
  assert.equal(await page.locator('.include-read').count(), 0, 'not under Unread');
  await chip.click();
  await page.locator('#mark-all-btn').click();
  await page.getByText('All caught up').waitFor();
  await page.getByRole('button', { name: 'Show what I have read' }).click();
  await page.waitForSelector('.item.read');
  assert.equal(await page.locator('.item.read').count(), 6);
  assert.ok(await page.locator('.include-read input').isChecked());
  assert.match(await chip.innerText(), /6/);
  await shot('list-include-read');
  await page.locator('.include-read input').uncheck();
  await page.getByText('All caught up').waitFor();
});

feature('list: swipe left marks read, right stars', { sources: ['morning'] }, async ({ page, articles, shot }) => {
  const first = page.locator('.item').first(), title = await first.locator('h2').innerText();
  const it = async () => (await articles()).find((a) => a.title === title);
  let drop = await drag(page, 40); // not far enough
  await drop(); await page.waitForTimeout(300);
  assert.equal((await it()).starred, false);
  drop = await drag(page, 160);
  await shot('list-swipe-star');
  await drop();
  await page.waitForSelector('.item.starred');
  assert.equal((await it()).starred, true);
  assert.equal(await page.locator('.reader').count(), 0, 'the article didn’t open');
  assert.equal(await page.locator('.note-bar').count(), 0, 'the star says it');
  drop = await drag(page, -160);
  await shot('list-swipe-read');
  await drop();
  await page.getByText('Marked as read').waitFor();
  assert.equal((await it()).read, true);
  await page.waitForFunction((t) => ![...document.querySelectorAll('.item h2')].some((h) => h.textContent === t), title);
  assert.equal(await page.locator('.item').count(), 5);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 6);
  assert.equal((await it()).read, false);
});
