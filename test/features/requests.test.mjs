import { feature, assert } from '../lib.mjs';

const signIn = async ({ page, go }, email) => {
  await go('#/sites');
  await page.fill('input[type=email]', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
};
const signOut = async ({ page, go }) => {
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await page.locator('input[type=email]').waitFor();
};

// The admin answers a request with a source added from another link; the person hears of it.
feature('requests: answered with a source already here, and a message', { sources: ['morning'] }, async (app) => {
  const { page, go, shot, settings } = app;
  const bar = page.locator('.note-bar[data-kind=answered]');
  await signIn(app, 'test@example.com');
  await go('#/admin/requests');
  const card = page.locator('.request', { hasText: 'paper.example/podcasts/test-talks' });
  const [have, link] = [card.locator('select'), card.locator('input').first()];
  await have.selectOption({ label: 'Test Talks' });
  assert.ok(await link.isDisabled(), 'a source here needs no link');
  await card.locator('input').nth(1).fill('Its page has no feed, so we used the show\u2019s own.');
  await shot('request-answer');
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForFunction(() => /No links wait for you/.test(document.querySelector('#view').innerText));
  assert.match(await page.locator('.admin .panel .row', { hasText: 'paper.example' }).innerText(), /Added · Test Talks/);
  assert.equal(await bar.count(), 0, 'nothing for the admin');
  await signOut(app);

  await signIn(app, 'reader@example.com');
  await bar.waitFor();
  const text = await bar.innerText();
  assert.match(text, /You asked for paper\.example\/podcasts\/test-talks\. Added: Test Talks\./);
  assert.match(text, /Its page has no feed/);
  assert.ok((await settings()).sites.includes('talks'), 'turned on');
  await page.waitForTimeout(300);
  await shot('request-answered');
  // Not closed yet: it's there again the next time the app opens.
  await page.reload();
  await bar.waitFor();
  assert.equal(await page.evaluate(async () => (await OPDB.listArticles()).filter((a) => a.siteId === 'talks').length), 0, 'nothing downloads by itself');
  await bar.getByRole('button', { name: 'Download' }).click();
  await page.waitForFunction(async () => (await OPDB.listArticles()).some((a) => a.siteId === 'talks'), null, { timeout: 20e3 });
  await page.waitForFunction(() => !OPSync.running);
  await page.reload();
  await page.waitForSelector('#view > *');
  await page.waitForTimeout(1200);
  assert.equal(await bar.count(), 0, 'told once');
  await signOut(app);
});
