// What every feature's test starts from. See "Tests" in README.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as playwright from 'playwright-core';
import { openLine } from './line.mjs';

export { assert };
export const APP = process.env.APP_URL || 'http://localhost:8080/';
/** 'chromium' or 'firefox': scripts/test.sh runs every test in both. */
export const BROWSER = process.env.BROWSER || 'firefox';
const SHOTS = '/results/' + BROWSER;
let browser = null;

/**
 * One case, in a clean browser (a new device): feature('name', { sources: [...] }, async (app) => {}).
 * `sources`: turned on and synced before it starts. Other options go to the browser
 * (viewport, colorScheme, locale). `line`: the app is reached over a line that can be slowed,
 * cut or silent (test/line.mjs), given as `line`. Any script error or blocked content fails it.
 */
export function feature(name, options, run) {
  if (!run) [options, run] = [{}, options];
  const { sources = [], line: overLine = false, ...context } = options;
  test(`${name} [${BROWSER}]`, { timeout: 60e3 }, async () => {
    const line = overLine ? await openLine(APP) : null;
    browser ||= await playwright[BROWSER].launch();
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB', ...context });
    const page = await c.newPage(), problems = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => problems.push('script error: ' + e.message));
    page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) problems.push(m.text().slice(0, 200)); });
    const app = {
      page, context: c, line,
      /** Run in the page: OPDB and OPSync are there. */
      eval: (f, a) => page.evaluate(f, a),
      /** Go to a page of the app: '#/search'. */
      go: async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(400); },
      /** A screenshot in test-results/<browser>/, to look at. */
      shot: (file) => page.screenshot({ path: `${SHOTS}/${file}.png` }),
      note: () => page.locator('.note-bar[data-kind=synced]'),
      articles: () => page.evaluate(async () => (await OPDB.listArticles()).map((a) => ({ id: a.id, site: a.siteId, title: a.title, read: !!a.read, starred: !!a.starred, media: a.media?.type }))),
      settings: () => page.evaluate(() => OPDB.getSettings()),
    };
    try {
      await page.goto(line?.address || APP);
      await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => !document.querySelector('.splash')));
      await page.waitForSelector('#view > *');
      if (sources.length) {
        await page.evaluate(async (s) => { await OPDB.setMeta('swipeHintArrow', 1); await OPDB.saveSettings({ sites: s, keepEpisodes: 1, keepVideos: 1 }); }, sources);
        await page.reload();
        await page.waitForSelector('#view > *');
        await page.click('#sync-btn');
        await page.waitForFunction(async () => !OPSync.running && (await OPDB.getMeta('lastSync', null))?.at, null, { timeout: 30e3 });
        await page.waitForSelector('.item');
        // The end of a sync draws the page once more: wait for that too.
        await page.waitForFunction(() => !OPSync.running && !document.querySelector('#sync-btn.spinning'));
        await page.waitForTimeout(400);
        await page.evaluate(() => document.querySelectorAll('.note-bar').forEach((e) => e.remove()));
      }
      await run(app);
      assert.deepEqual(problems, []);
    } catch (e) {
      await page.screenshot({ path: `${SHOTS}/FAILED ${name.replace(/[^\w -]+/g, '')}.png` }).catch(() => {});
      throw e;
    } finally {
      // One device syncs at a time: a closed one would keep its place for two minutes.
      const device = await page.evaluate(() => OPDB.getMeta('deviceId', null)).catch(() => null);
      await c.close();
      line?.close();
      if (device) await fetch(new globalThis.URL('api/sync', APP), { method: 'POST', headers: { 'x-op-device': device, 'content-type': 'application/json' }, body: '{"op":"leave"}' }).catch(() => {});
    }
  });
}
test.after?.(() => browser?.close());
fs.mkdirSync(SHOTS, { recursive: true });
