import { feature, assert, APP } from '../lib.mjs';

feature('offline: the list, an article and its picture', { sources: ['morning'] }, async ({ page, context }) => {
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('.item');
  assert.match(await page.locator('#status').innerText(), /Offline/);
  await page.locator('.item:not(.noimg) a').first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('.reader img')].some((i) => i.naturalWidth > 0));
});

for (const [kind, source] of [['audio', 'talks'], ['video', 'clips']]) {
  feature(`offline: ${kind} plays and seeks`, { sources: [source] }, async ({ page, context, shot }) => {
    await context.setOffline(true);
    await page.locator('.item a').first().click();
    await page.waitForSelector(`${kind}.player`);
    const [played, after] = await page.evaluate(async () => {
      const m = document.querySelector('.player'), wait = (ms) => new Promise((r) => setTimeout(r, ms));
      m.muted = true;
      await m.play();
      await wait(1200);
      const at = m.currentTime;
      m.currentTime = 60;
      await wait(1200);
      m.pause();
      return [at, m.currentTime];
    });
    assert.ok(played > 0.3, `played to ${played}`);
    assert.ok(after > 60, `after seeking to 60: ${after}`);
    await shot(kind);
  });
}

feature('a picture the server cannot get is "not found", also when asked for again', async () => {
  const url = new URL('img/' + 'e'.repeat(24), APP);
  const first = await fetch(url), again = await fetch(url);
  assert.equal(first.status, 404); assert.equal(again.status, 404);
});
