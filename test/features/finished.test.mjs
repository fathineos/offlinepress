import { feature, assert } from '../lib.mjs';

for (const [kind, source] of [['audio', 'talks'], ['video', 'clips']]) {
  feature(`finished: ${kind} played to the end is deleted, and stays deleted`, { sources: [source] }, async ({ page, go, shot, articles }) => {
    const files = () => page.evaluate(async () => (await (await caches.open(OPSync.MEDIA_CACHE)).keys()).length);
    const play = (at) => page.evaluate(async (at) => {
      const m = document.querySelector('.player');
      m.muted = true;
      await m.play();
      m.currentTime = at;
      await new Promise((r) => (at > 100 ? m.addEventListener('ended', r, { once: true }) : setTimeout(r, 1000)));
      m.pause();
    }, at);
    assert.equal(await files(), 1);

    // Off (the default): stays.
    const [{ id }] = await articles();
    const open = async () => { await go('#/a/' + id); await page.waitForSelector(`${kind}.player`); };
    await open();
    await play(119);
    await go('#/sites');
    assert.equal(await files(), 1);

    // Starred: stays when turned on. Not starred: goes.
    const sw = page.locator('label.row', { hasText: 'Delete finished episodes' }).locator('input');
    await page.evaluate((id) => OPDB.updateArticle(id, { starred: true }), id);
    await sw.click();
    await page.waitForTimeout(400);
    assert.equal(await files(), 1);
    await sw.click();
    await page.evaluate((id) => OPDB.updateArticle(id, { starred: false }), id);
    await sw.click();
    await page.getByText('Deleted 1 finished episode').waitFor();
    assert.equal(await files(), 0);
    await sw.scrollIntoViewIfNeeded();
    if (kind === 'audio') await shot('finished-setting');

    // A sync doesn't bring it again, nor drop the episode, also one downloaded by hand.
    await page.evaluate((id) => OPDB.updateArticle(id, { picked: true, publishedAt: 1 }), id);
    const sync = () => page.evaluate(() => OPSync.run({ manual: true }));
    await sync();
    assert.equal(await files(), 0);
    assert.equal((await articles()).length, 1);

    // Downloaded again by hand: there until the end is reached once more, and only after leaving.
    await open();
    await page.getByText('Deleted from this device after you finished it').waitFor();
    await shot(`finished-${kind}`);
    await page.locator('.offline-status button').click();
    await page.locator('.offline-status.ok').waitFor();
    await play(40);
    await go('#/sites');
    assert.equal(await files(), 1, 'half played: stays');
    await open();
    await play(119);
    await page.waitForTimeout(300);
    assert.equal(await files(), 1, 'still open: stays');
    await go('#/sites');
    await page.waitForFunction(async () => !(await (await caches.open(OPSync.MEDIA_CACHE)).keys()).length);
  });
}
