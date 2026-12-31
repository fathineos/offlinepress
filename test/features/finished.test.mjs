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

    // On unless turned off; off: stays.
    const sw = page.locator('label.row', { hasText: 'Delete finished episodes' }).locator('input');
    await go('#/sites');
    assert.equal(await sw.isChecked(), true);
    await sw.click();
    await page.waitForFunction(() => OPDB.getSettings().then((s) => { window.off = !s.deleteFinished; }) && window.off);
    const [{ id }] = await articles();
    const open = async () => { await go('#/a/' + id); await page.waitForSelector(`${kind}.player`); };
    await open();
    await play(119);
    await go('#/sites');
    assert.equal(await files(), 1);

    // Starred: stays when turned on. Not starred: goes.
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
    // How far it is goes in the pop-up bar, which stays on other pages until it's done.
    await page.evaluate(() => { const was = OPSync.downloadMedia; OPSync.downloadMedia = async (a, on) => { on(1048576, 4 * 1048576); await new Promise((r) => { window.letGo = r; }); OPSync.downloadMedia = was; return was(a, on); }; });
    await page.locator('.offline-status button').click();
    const bar = page.locator('.note-bar.waiting');
    await bar.getByText(/Downloading… 1(\.0)? MB of 4(\.0)? MB/).waitFor();
    assert.match(await page.locator('.offline-status').innerText(), /Download for offline/, 'the button keeps its text');
    await shot(`downloading-${kind}`);
    await go('#/sites');
    assert.ok(await bar.isVisible(), 'on another page too');
    await page.evaluate(() => window.letGo());
    await page.getByText('Saved — it now plays offline').waitFor();
    assert.equal(await bar.count(), 0);
    await open();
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

feature('finished: gone by itself in a new app, without touching Settings', { sources: ['talks'] }, async ({ page, go, articles }) => {
  const files = () => page.evaluate(async () => (await (await caches.open(OPSync.MEDIA_CACHE)).keys()).length);
  assert.equal(await files(), 1);
  await go('#/a/' + (await articles())[0].id); await page.waitForSelector('audio.player');
  await page.evaluate(async () => { const m = document.querySelector('.player'); m.muted = true; await m.play(); m.currentTime = 119; await new Promise((r) => m.addEventListener('ended', r, { once: true })); });
  await page.waitForTimeout(300); assert.equal(await files(), 1, 'its page is still open');
  await go('#/');
  await page.waitForFunction(() => { caches.open(OPSync.MEDIA_CACHE).then((c) => c.keys()).then((k) => { window.left = k.length; }); return window.left === 0; });
  assert.equal((await articles()).length, 1, 'still listed');
});

feature('an episode from search: how far its download is, in the pop-up bar', { sources: ['morning'] }, async ({ page, go, shot }) => {
  const id = await page.evaluate(async () => (await (await fetch('api/articles?site=talks&since=0')).json()).articles[0].id);
  await go('#/e/' + id);
  const box = page.locator('.offline-status'), bar = page.locator('.note-bar.waiting');
  await box.getByRole('button', { name: /Download for offline/ }).waitFor();
  const at = (state) => page.evaluate(([id, state]) => { if (state) OPSync.pickState.set(id, state); else OPSync.pickState.delete(id); dispatchEvent(new Event('op-picks')); }, [id, state]);
  await at({ state: 'preparing', position: 1 });
  await bar.getByText('The server is getting it…').waitFor();
  await at({ state: 'downloading', bytes: 20 * 1048576, size: 40 * 1048576 });
  await bar.getByText('Downloading… 20 MB of 40 MB').waitFor();
  assert.equal((await box.innerText()).trim(), 'Cancel', 'only the button stays on the page');
  await shot('downloading-from-search');
  // Closed by hand: it doesn't come back at the next step.
  await bar.getByRole('button', { name: 'Dismiss' }).click();
  await at({ state: 'downloading', bytes: 30 * 1048576, size: 40 * 1048576 });
  assert.equal(await bar.count(), 0);
  await at(null);
  await box.getByRole('button', { name: /Download for offline/ }).waitFor();
});
