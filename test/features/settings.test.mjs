import { feature, assert } from '../lib.mjs';

const pick = (page, label) => page.locator('label.row', { hasText: label }).locator('select');

feature('settings: theme, text size and language, kept', { sources: ['morning'] }, async ({ page, go, shot }) => {
  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await go('#/sites');
  const light = await paper();
  await pick(page, 'Theme').selectOption('dark');
  await page.waitForFunction((was) => getComputedStyle(document.body).backgroundColor !== was, light);
  const dark = await paper();
  await pick(page, 'Text size').selectOption('1.3');
  await pick(page, 'Changes the app’s own text').selectOption('el');
  await page.getByText('Ρυθμίσεις', { exact: false }).or(page.getByText('Λογαριασμός')).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'el');
  assert.equal(await paper(), dark, 'also after the reload');
  await page.waitForTimeout(300);
  await shot('settings-greek-dark');
  await go('#/');
  await page.locator('.chip', { hasText: 'Αδιάβαστα' }).waitFor();
  assert.equal(await page.locator('.item h2').first().getAttribute('lang'), 'en', 'articles stay in their language');
  await page.locator('.item a').first().click();
  await page.waitForSelector('.reader h1');
  await shot('settings-greek-article');
  assert.equal(await page.evaluate(async () => (await OPDB.getSettings()).fontScale), 1.3);
  await go('#/sites');
  await pick(page, 'Γλώσσα').selectOption('en');
  await page.getByText('Account', { exact: true }).waitFor();
});

feature('settings: how long articles and episodes are kept', { sources: ['morning', 'talks'] }, async ({ page, go, articles, eval: run }) => {
  const ids = await run(async () => {
    const all = await OPDB.listArticles(), news = ['New tram line announced', 'Library stays open late'].map((title) => all.find((a) => a.title === title)); // not ones another test gives a 👍: those stay
    for (const a of news) await OPDB.updateArticle(a.id, { fetchedAt: Date.now() - 5 * 86400e3 });
    await OPDB.updateArticle(news[1].id, { starred: true });
    const talk = await OPDB.getArticle(all.find((a) => a.siteId === 'talks').id); // two older episodes of the same show
    await OPDB.addArticles([1, 2].map((n) => ({ ...talk, id: String(n).repeat(24), title: 'Before ' + n, publishedAt: talk.publishedAt - n * 86400e3 })));
    await OPDB.saveSettings({ keepEpisodes: 3 });
    return { old: news[0].id, starred: news[1].id };
  });
  await page.reload();
  await page.waitForSelector('.item');
  await go('#/sites');
  await pick(page, 'Keep articles for').selectOption('3');
  await page.waitForTimeout(500);
  let left = (await articles()).map((a) => a.id);
  assert.ok(!left.includes(ids.old), 'older than 3 days: gone');
  assert.ok(left.includes(ids.starred), 'starred: kept');
  assert.equal((await articles()).filter((a) => a.site === 'morning').length, 5);
  await pick(page, 'Keep podcast episodes').selectOption('1');
  await page.getByText('Removed 2 older episodes').waitFor();
  left = await articles();
  assert.deepEqual(left.filter((a) => a.site === 'talks').map((a) => a.title), ['Episode one']);
});

feature('settings: turning a source off keeps what is starred', { sources: ['morning'] }, async ({ page, go, articles }) => {
  const [a] = await articles();
  await page.evaluate((id) => OPDB.updateArticle(id, { starred: true }), a.id);
  await go('#/sources');
  await page.locator('.site-row', { hasText: 'Morning Paper' }).locator('.switch').uncheck();
  await page.getByText('Removed 5 articles from Morning Paper').waitFor();
  assert.deepEqual((await articles()).map((x) => x.id), [a.id]);
});

feature('settings: stress-free hides the unread totals, not each source’s own', { sources: ['morning', 'evening', 'talks'] }, async ({ page, go, shot, articles }) => {
  // The totals: the chips' and the first circle's, "All".
  const digits = async (at) => (await page.locator(at).allInnerTexts()).join(' ').match(/\d+/g) || [];
  const numbers = () => digits('.chip, .source:first-child');
  const each = () => digits('.source:not(:first-child)');
  const stressFree = page.locator('label.row', { hasText: 'Stress-free' }).locator('input');
  assert.ok((await numbers()).length, 'there unless asked');
  await go('#/sites'); assert.equal(await stressFree.isChecked(), false);
  await stressFree.scrollIntoViewIfNeeded(); await stressFree.click(); await shot('stress-free-setting');
  await go('#/'); await page.waitForSelector('.item'); assert.deepEqual(await numbers(), []); assert.deepEqual(await each(), ['6', '4', '1']);
  await page.reload(); await page.waitForSelector('.item'); assert.deepEqual(await numbers(), [], 'kept'); await shot('stress-free');
  // The rest works as before, and says no number either.
  await page.locator('.source', { hasText: 'Morning' }).click(); await page.waitForFunction(() => document.querySelectorAll('.item').length === 6);
  assert.deepEqual(await numbers(), []);
  await page.locator('.item a').first().focus(); await page.keyboard.press('r'); await page.waitForFunction(() => document.querySelectorAll('.item').length === 5); assert.deepEqual(await numbers(), []); assert.equal((await each())[0], '5', 'goes down as you read');
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  const note = page.locator('.note-bar[data-kind=brief]', { hasText: 'Marked as read' }); await note.getByText('Undo').waitFor(); assert.doesNotMatch(await note.innerText(), /\d/);
  await page.waitForFunction(() => !document.querySelector('.item')); assert.equal((await articles()).filter((a) => a.read).length, 6);
  await go('#/sites'); await stressFree.click(); await page.waitForFunction(() => OPDB.getSettings().then((s) => { window.sf = s.stressFree; }) && window.sf === false);
  await go('#/'); await page.waitForSelector('.chip'); assert.ok((await numbers()).length, 'and back');
});

feature('settings: what a new app starts with', { line: true }, async (app) => {
  await app.go('#/sites');
  const row = (label) => app.page.locator('label.row', { hasText: label });
  assert.equal(await row('Download quality').locator('select').inputValue(), 'medium');
  for (const label of ['Keep podcast episodes', 'Keep videos']) assert.equal(await row(label).locator('select option:checked').innerText(), 'Latest 2');
  assert.equal(await row('Delete finished episodes').locator('input').isChecked(), true);
  // And it's what a sync asks for.
  await app.eval(() => OPDB.saveSettings({ sites: ['morning', 'talks'] })); app.line.asked.length = 0;
  await app.eval(() => OPSync.run({ manual: true }));
  const files = app.line.asked.filter((x) => /\/(img|media)\//.test(x));
  assert.ok(files.some((x) => x.includes('/img/')) && files.some((x) => x.includes('/media/'))); assert.deepEqual(files.filter((x) => !x.includes('q=medium')), []);
});
