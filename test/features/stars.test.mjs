// What is starred on one device of an account is starred on its others.
import { feature, assert, until, signIn, device } from '../lib.mjs';

const stars = (page) => page.evaluate(async () => { await OPSync.sendStars(); return (await OPDB.listArticles()).filter((a) => a.starred).map((a) => a.id).sort(); });
const waits = (page) => page.evaluate(async () => Object.keys(await OPDB.getMeta('starsToSend', {})).sort());
const sent = (page) => until(page, async () => !Object.keys(await OPDB.getMeta('starsToSend', {})).length);

feature('stars: shared by the devices of an account', { sources: ['morning'] }, async (app) => {
  const { page, go, articles } = app, asked = [];
  page.on('request', (r) => { if (r.url().includes('api/stars')) asked.push(r.url()); });
  const [a, b] = (await articles()).map((x) => x.id);
  // By hand in the list, not signed in: it stays here.
  await page.locator(`.item a[href*="${a}"]`).first().focus(); await page.keyboard.press('s');
  await until(page, async () => (await OPDB.listArticles()).some((x) => x.starred));
  await page.waitForTimeout(300);
  assert.deepEqual(asked, [], 'without an account the server is told nothing');
  assert.deepEqual(await waits(page), [a]);
  await signIn(page, 'two-stars@example.com');
  await sent(page);
  const tablet = await device(app, ['morning']);
  try {
    await signIn(tablet.page, 'two-stars@example.com');
    await tablet.page.evaluate(() => OPSync.run());
    assert.deepEqual(await stars(tablet.page), [a], 'it arrives starred');
    // In the article there, then unstarred here.
    await tablet.page.evaluate((id) => { location.hash = '#/a/' + id; }, b);
    await tablet.page.locator('.reader .star-btn').last().click();
    for (let i = 0; i < 40 && (await stars(page)).length < 2; i++) await page.waitForTimeout(100);
    assert.deepEqual(await stars(page), [a, b].sort());
    await go('#/'); await page.locator('.chip', { hasText: 'Starred' }).click(); await page.waitForTimeout(300);
    assert.equal(await page.locator('.item').count(), 2);
    await page.evaluate((id) => OPSync.setStarred([id], false), a); await sent(page);
    assert.deepEqual(await stars(tablet.page), [b]);
  } finally { await tablet.close(); }
  // Signed out, and somebody else signs in: not theirs.
  await go('#/sites'); await page.locator('.sign-out').click(); await page.locator('input[type=email]').waitFor();
  await signIn(page, 'another-stars@example.com');
  await until(page, async () => (await OPDB.getMeta('starsUser')) === (await OPDB.getMeta('account')).user.id);
  assert.deepEqual(await page.evaluate(async () => (await (await fetch('api/stars', { method: 'POST', body: '{"since":0,"stars":[]}' })).json()).stars), {});
});

feature('stars: kept until the server has them', { sources: ['morning'], line: true }, async ({ page, line, articles }) => {
  const [a, b, c] = (await articles()).map((x) => x.id);
  await signIn(page, 'bad-line-stars@example.com');
  await until(page, async () => await OPDB.getMeta('starsSince', 0));
  line.cut();
  await page.evaluate(async (id) => { await OPSync.setStarred([id], true); await OPSync.sendStars(); }, a);
  assert.deepEqual(await waits(page), [a]);
  line.restore(); line.asked.length = 0;
  line.whenAsked = (x) => { if (x.includes('api/stars')) { line.whenAsked = () => {}; line.drop(); } };
  await page.evaluate((id) => OPSync.setStarred([id], true), b);
  await page.waitForTimeout(500);
  await page.evaluate((id) => OPSync.setStarred([id], true), c);
  await sent(page);
  assert.ok(!line.asked.some((x) => x.includes('articles/batch')), 'no sync');
  assert.deepEqual(Object.keys(await page.evaluate(async () => (await (await fetch('api/stars', { method: 'POST', body: '{"since":0,"stars":[]}' })).json()).stars)).sort(), [a, b, c].sort());
});
