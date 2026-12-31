import { feature, assert, APP } from '../lib.mjs';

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
  const card = page.locator('.request', { has: page.locator('p > a', { hasText: 'paper.example/podcasts/test-talks' }) });
  await card.waitFor();
  const [have, link] = [card.locator('select'), card.locator('input').first()];
  // For everyone: asked of the server, which is offline here, so it says no and the request stays.
  const add = card.getByRole('button', { name: 'Add', exact: true }), ask = page.getByRole('dialog', { name: 'Who is it for?' });
  await add.click();
  await shot('request-who');
  await page.keyboard.press('Escape');
  assert.equal(await ask.count(), 0, 'closed, nothing sent');
  const sent = page.waitForRequest((r) => r.url().includes('api/admin/requests/') && r.method() === 'POST');
  await add.click();
  await ask.getByRole('button', { name: 'For everyone' }).click();
  assert.deepEqual((({ action, everyone: all, url }) => [action, all, url])((await sent).postDataJSON()), ['add', true, 'https://www.paper.example/podcasts/test-talks/']);
  await card.locator('.err', { hasText: 'Not added' }).waitFor();
  const sent2 = page.waitForRequest((r) => r.url().includes('api/admin/requests/') && r.method() === 'POST');
  await add.click();
  await ask.getByRole('button', { name: 'For this user' }).click();
  assert.equal((await sent2).postDataJSON().everyone, false);
  await card.locator('.err', { hasText: 'Not added' }).waitFor();
  await have.selectOption({ label: 'Test Talks' });
  assert.ok(await link.isDisabled(), 'a source here needs no link');
  // Its icon: made from the publisher's picture (the test server is offline, so the test gives one).
  const make = card.getByRole('button', { name: 'Generate icon' });
  assert.equal(await card.getByText('Claude').count(), 0, 'no Check with Claude where its helper isn’t running');
  await have.selectOption('');
  await link.fill('');
  assert.ok(await make.isDisabled(), 'nothing to make it for');
  await have.selectOption({ label: 'Test Talks' });
  await make.click();
  await card.getByText('No picture found for it').waitFor();
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#0a7'; x.fillRect(0, 0, 200, 200); return c.toDataURL('image/png').split(',')[1]; });
  let wanted = null;
  await page.route('**/api/admin/icon', (r) => { wanted = r.request().postDataJSON(); return r.fulfill({ json: { images: [png, png] } }); });
  await make.click();
  await card.locator('.icon-face.chosen canvas').waitFor();
  assert.deepEqual(wanted, { source: 'talks' });
  assert.equal(await make.isVisible(), false, 'it has a picture');
  await card.getByLabel('Message to them (optional)').fill('Its page has no feed, so we used the show\u2019s own.');
  await card.locator('.actions').scrollIntoViewIfNeeded();
  await shot('request-answer');
  await add.click(); // not asked: everyone has it
  await card.waitFor({ state: 'detached' });
  assert.match(await page.locator('.admin .panel .row', { hasText: 'paper.example' }).innerText(), /Added · Test Talks/);
  assert.equal(await bar.count(), 0, 'nothing for the admin');
  assert.match(await page.evaluate(async () => (await (await fetch('api/sites')).json()).sites.find((s) => s.id === 'talks').logo), /^logo\/talks\.webp/);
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

// "Check with Claude": the test plays the helper (scripts/claude-helper.mjs), so no Claude runs.
feature('requests: check with Claude fills in the form', async (app) => {
  const { page, go, shot } = app;
  const helper = (path, body) => fetch(new URL('api/helper/' + path, APP), { method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  assert.equal((await fetch(new URL('api/helper/next', APP), { method: 'POST' })).status, 403, 'the token is needed');
  const work = helper('next'); // held until the button is pressed
  await signIn(app, 'test@example.com');
  await go('#/admin/requests');
  const card = page.locator('.request', { hasText: 'paper.example/hills' });
  const ask = card.getByRole('button', { name: 'Check with Claude' }), link = card.locator('input').first();
  const size = (b) => b.evaluate((el) => { const s = getComputedStyle(el); return [s.fontSize, s.padding, s.backgroundColor, el.offsetHeight]; });
  assert.deepEqual(await size(ask), await size(card.getByRole('button', { name: 'Generate icon' })), 'the same kind of button');
  await shot('request-claude-button');
  await ask.click();
  const job = await (await work).json();
  assert.equal(job.input, 'https://www.paper.example/hills/');
  assert.ok(!('user_id' in job), 'never who asked');
  // Said in the pop-up bar, not on the card; gone on another page, and back with this one.
  const bar = page.locator('.note-bar.waiting', { hasText: 'Claude is checking…' });
  await bar.waitFor(); assert.equal(await card.getByText('Claude is checking…').count(), 0);
  assert.ok(await ask.isDisabled());
  await shot('request-claude-checking');
  await go('#/'); await bar.waitFor({ state: 'detached' });
  await go('#/admin/requests'); await bar.waitFor(); assert.equal(await bar.count(), 1); assert.ok(await ask.isDisabled());
  // Closed by hand: it stays closed while it goes on.
  await bar.getByRole('button', { name: 'Dismiss' }).click(); await page.waitForTimeout(2600); assert.equal(await bar.count(), 0); assert.ok(await ask.isDisabled());
  assert.equal((await helper(job.id, { verdict: 'can_add', feed: 'https://feeds.example/hills', name: 'Hills', why: 'The show’s own feed; nothing new since July.' })).status, 200);
  await card.getByText('Claude: it can be added').waitFor();
  assert.equal(await link.inputValue(), 'https://feeds.example/hills');
  await shot('request-claude');
  // Asked again: said again, and gone by itself with the answer.
  const more = helper('next'); await ask.click(); await bar.waitFor(); const next = await (await more).json();
  assert.equal((await helper(next.id, { verdict: 'cannot_add', why: 'No feed.' })).status, 200);
  await card.getByText('Claude: it can’t be added').waitFor(); assert.equal(await bar.count(), 0);
  assert.equal((await helper(job.id, { verdict: 'can_add' })).status, 409, 'answered once');
  await signOut(app);
});

// Generate icon, "or" and the picker share a line, in Greek too (its words are longer).
feature('requests: the icon row fits on one line', { locale: 'el-GR' }, async (app) => {
  const { page, go, shot } = app;
  await signIn(app, 'test@example.com');
  await page.setViewportSize({ width: 360, height: 780 });
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 200; c.getContext('2d').fillRect(0, 0, 200, 200); return c.toDataURL('image/png').split(',')[1]; });
  await page.route('**/api/admin/icon', (r) => r.fulfill({ json: { images: [png, png] } }));
  for (const tab of ['requests', 'sources']) {
    await go('#/admin/' + tab);
    const row = page.locator('.icon-pick').first();
    await row.waitFor();
    const oneLine = async (parts) => {
      const mids = await row.evaluate((el) => [...el.children].filter((c) => c.offsetHeight).map((c) => { const b = c.getBoundingClientRect(); return b.top + b.height / 2; }));
      assert.ok(mids.length === parts && Math.max(...mids) - Math.min(...mids) < 4, `${tab}: one line (${mids})`);
    };
    await oneLine(3);
    await row.scrollIntoViewIfNeeded();
    await shot('icon-row-' + tab);
    if (tab === 'sources') await page.fill('input[name=default-source]', 'https://new.example/feed');
    await row.locator('.btn').click();
    await row.locator('.icon-face.chosen').waitFor();
    await oneLine(2); // the picture and Remove
    await shot('icon-row-chosen-' + tab);
    assert.equal(await row.getByText('Επιλογή').isVisible(), false);
    await row.getByRole('button', { name: 'Αφαίρεση' }).click();
    assert.ok(await row.getByRole('button', { name: 'Επιλογή' }).isEnabled(), 'removed: another can be chosen');
    assert.ok(await row.getByRole('button', { name: 'Δημιουργία εικονιδίου' }).isEnabled(), 'or made');
    await oneLine(3);
  }
  await signOut(app);
});
