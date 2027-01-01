import { feature, assert } from '../lib.mjs';

const sitesOf = (list) => [...new Set(list.map((a) => a.site))].sort();
/** As if nothing had been synced yet. */
const empty = (run) => run(async () => { await OPDB.deleteWhere(() => true); for (const id of ['morning', 'evening', 'talks']) await OPDB.setMeta('cursor:' + id, 0); await OPDB.setMeta('lastSync', { at: 1 }); });

feature('settings: a source has its own sync button', { sources: ['morning', 'evening'] }, async ({ page, go, note, articles, eval: run, shot }) => {
  await empty(run);
  await go('#/sources');
  const btn = (id) => page.locator(`.row-sync[data-site=${id}]`);
  assert.ok(!await btn('talks').isVisible(), 'not for a source that is off');
  const morning = page.locator('.site-row', { hasText: 'Morning Paper' });
  assert.equal(await morning.locator('.source-face').count(), 1, 'its icon');
  assert.equal(await morning.locator('.flag').textContent(), '🇬🇧');
  await btn('morning').scrollIntoViewIfNeeded();
  await btn('morning').click();
  await note().waitFor();
  assert.match(await note().innerText(), /Morning Paper is synced/);
  assert.deepEqual(sitesOf(await articles()), ['morning']);
  assert.equal(await run(async () => (await OPDB.getMeta('lastSync')).at), 1, 'not a sync of everything');
  assert.ok((await run(() => OPDB.getSettings())).sites.includes('morning'), 'its switch stays on');
  await page.waitForFunction(() => !document.querySelector('.row-sync.busy'));
  await page.waitForFunction(() => /Synced 6 of 6/.test(document.querySelector('.counts[data-site=morning]').textContent));
  await shot('sync-one');

  // Pressed during another's: waits for it, then comes too.
  await empty(run);
  await page.route('**/api/articles/batch', async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
  await btn('morning').click();
  await btn('evening').click();
  assert.equal(await page.locator('.row-sync.busy').count(), 2);
  await shot('sync-one-busy');
  await page.waitForFunction(() => !document.querySelector('.row-sync.busy'));
  assert.deepEqual(sitesOf(await articles()), ['evening', 'morning']);

  // Turned off: the button goes; on again, while the page is open: it's back.
  const toggle = page.locator('label.row', { hasText: 'Εσπερινά Νέα' }).locator('.switch');
  await toggle.uncheck();
  await btn('evening').waitFor({ state: 'hidden' });
  await toggle.check();
  await btn('evening').waitFor();
  await go('#/sites');
  await page.locator('.facts p').first().waitFor();
  assert.equal(await page.locator('.site-row').count(), 0, 'no sources in Settings');
});

feature('settings: a source that waits doesn’t turn for good when the connection goes', { sources: ['morning', 'evening'], line: true }, async (app) => {
  const { page, go, line, context } = app;
  await go('#/sources');
  const busy = () => page.locator('.row-sync.busy').count();
  await page.route('**/api/articles/batch', async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue().catch(() => {}); });
  await page.locator('.row-sync[data-site=morning]').click();
  await page.locator('.row-sync[data-site=evening]').click();
  assert.equal(await busy(), 2);
  line.cut(); await context.setOffline(true);
  await page.waitForFunction(() => !document.querySelector('#sync-btn.spinning'));
  await page.waitForTimeout(300);
  assert.equal(await busy(), 0, 'stopped with the one at the top');
  // Back: nothing starts by itself, and the button works again.
  line.restore(); await context.setOffline(false);
  await page.waitForTimeout(500);
  assert.equal(await busy(), 0);
  await page.locator('.row-sync[data-site=evening]').click();
  await page.waitForFunction(() => /Other|Εσπερινά/.test(document.querySelector('.note-bar[data-kind=synced]')?.textContent || ''));
  assert.equal(await busy(), 0);
});
