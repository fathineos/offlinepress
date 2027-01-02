// "Suggest a feature" in About, and the admin's list of what was suggested.
import { feature, assert, signIn } from '../lib.mjs';

const box = (page) => ({ row: page.getByRole('button', { name: 'Suggest a feature' }), text: page.getByLabel('What would you like the app to do?'), send: page.getByRole('button', { name: 'Send', exact: true }) });
const said = (page, text) => page.locator('.note-bar, .toast', { hasText: text }).first().waitFor();

feature('ideas: written, counted, sent, and read by the admin', async ({ page, go, shot }) => {
  const words = 'A sleep timer for podcasts\n<b>please</b> ' + Date.now(), { row, text, send } = box(page);
  await go('#/sites');
  await row.click();
  assert.equal(await page.locator('.idea-foot .hint').innerText(), '0 / 500');
  assert.ok(await send.isDisabled(), 'nothing to send');
  await text.fill('   '); assert.ok(await send.isDisabled());
  await text.fill('x'.repeat(499)); await text.press('End'); await text.pressSequentially('yz');
  assert.equal((await text.inputValue()).length, 500, 'no more than 500');
  await page.locator('.idea-foot .full').waitFor();
  await text.fill(words);
  await page.locator('.idea').scrollIntoViewIfNeeded(); await shot('idea');
  await send.click();
  await said(page, 'Your suggestion was sent');
  assert.equal(await text.isVisible(), false, 'closed');
  await row.click(); await text.waitFor(); assert.equal(await text.inputValue(), '');

  await signIn(page, 'test@example.com');
  await go('#/admin/ideas');
  const one = page.locator('.idea-row', { hasText: words.split('\n')[1] });
  await one.waitFor();
  assert.match(await one.innerText(), /A sleep timer for podcasts\n<b>please<\/b>.*[^]*web \d/);
  await page.waitForTimeout(600); await shot('ideas-admin'); // once the page has slid in
  await one.getByRole('button', { name: 'Mark as done' }).click();
  await one.getByRole('button', { name: 'Mark as new' }).waitFor();
  await page.reload(); await one.getByRole('button', { name: 'Mark as new' }).waitFor();
  page.once('dialog', (d) => d.accept());
  await one.getByRole('button', { name: 'Delete' }).click();
  await one.waitFor({ state: 'detached' });
});

feature('ideas: the connection lost, or too many: the words stay', { line: true }, async ({ page, go, line, context }) => {
  const words = 'Lost on the way ' + Date.now(), { row, text, send } = box(page);
  await go('#/sites'); await row.click(); await text.fill(words);
  await context.setOffline(true); await send.click(); await said(page, 'Sending needs a connection'); await context.setOffline(false);
  // The line breaks as it's sent: said so, and the words are there, also after the app is opened again.
  const broken = (how) => { line.whenAsked = (what) => { if (what.includes('api/ideas')) { line.whenAsked = () => {}; how(); } }; };
  broken(() => line.cut()); await send.click(); await said(page, 'Could not send it'); assert.equal(await text.inputValue(), words);
  line.restore(); await page.reload(); await go('#/sites'); await row.click(); await text.waitFor(); assert.equal(await text.inputValue(), words);
  await page.route('**/api/ideas', (r) => r.fulfill({ status: 429, json: { error: 'limit' } }), { times: 1 });
  await send.click(); await said(page, 'enough suggestions for today'); assert.equal(await text.inputValue(), words);
  // Another network midway; the browser may try again by itself. Sent again, it's there once.
  broken(() => line.drop()); await send.click();
  await page.waitForFunction(() => document.querySelector('.idea-form').hidden || !document.querySelector('.idea-form button').disabled);
  if (await text.isVisible()) await send.click();
  await said(page, 'Your suggestion was sent');
  await signIn(page, 'test@example.com'); await go('#/admin/ideas');
  await page.locator('.idea-row', { hasText: words }).waitFor();
  assert.equal(await page.locator('.idea-row', { hasText: words }).count(), 1);
});

feature('ideas: not offered where nobody reads them; in Greek', { locale: 'el-GR' }, async ({ page, go, shot }) => {
  await go('#/sites'); await page.getByRole('button', { name: 'Προτείνετε μια λειτουργία' }).click();
  await page.locator('.idea').scrollIntoViewIfNeeded(); await shot('idea-el');
  await page.route('**/api/me', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: { ...await res.json(), ideas: undefined } }); });
  await page.reload(); await go('#/sites'); await page.locator('.idea').waitFor({ state: 'hidden' });
});
