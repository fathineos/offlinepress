import { feature, assert, APP, ownPage, until } from '../lib.mjs';

const signIn = async ({ page, go }, email) => {
  await go('#/sites');
  await page.fill('input[type=email]', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
};
const signOut = async ({ page, go }) => {
  await go('#/sites');
  await page.locator('.sign-out').click();
  await page.locator('input[type=email]').waitFor();
};

// The admin answers a request with a source added from another link; the person hears of it.
feature('requests: answered with a source already here, and a message', { sources: ['morning'] }, async (app) => {
  const { page, go, shot, settings } = app;
  const bar = page.locator('.note-bar[data-kind=answered]');
  await signIn(app, 'test@example.com');
  // As where Claude's helper isn't running (another test may just have played it).
  await page.route('**/api/admin/requests?*', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: { ...await res.json(), helper: false } }); });
  await go('#/admin/requests');
  const card = page.locator('.request', { has: page.locator(':scope > summary', { hasText: 'paper.example/podcasts/test-talks' }) });
  await card.waitFor();
  // Only its address, until it's pressed. An older link to the tab still works.
  assert.equal(await page.locator('.admin-tabs a').count(), 4);
  assert.equal(await card.innerText(), 'https://www.paper.example/podcasts/test-talks/');
  await shot('requests');
  await card.locator('summary').first().click();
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
  await card.locator('.topic-btn').click(); await card.getByLabel('#culture').check(); await page.keyboard.press('Escape');
  const sent2 = page.waitForRequest((r) => r.url().includes('api/admin/requests/') && r.method() === 'POST');
  await add.click();
  await ask.getByRole('button', { name: 'For the requester' }).click();
  assert.equal((await sent2).postDataJSON().everyone, false);
  assert.deepEqual((await sent2).postDataJSON().topics, ['culture']);
  await card.locator('.err', { hasText: 'Not added' }).waitFor();
  await have.selectOption({ label: 'Test Talks' });
  assert.ok(await link.isDisabled(), 'a source here needs no link');
  // Its icon: made from the publisher's picture (the test server is offline, so the test gives one).
  const make = card.getByRole('button', { name: 'Generate icon' });
  assert.equal(await card.getByText('Claude').count(), 0, 'no Add with Claude where its helper isn’t running');
  await have.selectOption('');
  await link.fill('');
  assert.ok(await make.isDisabled(), 'nothing to make it for');
  await have.selectOption({ label: 'Test Talks' });
  await make.click();
  await card.getByText('No picture found for it').waitFor();
  // A site that refuses the server: said so, not that there is none.
  await page.route('**/api/admin/icon', (r) => r.fulfill({ status: 404, json: { error: 'blocked' } }));
  await make.click();
  await card.getByText('This site doesn\u2019t let the server read its page').waitFor();
  await make.scrollIntoViewIfNeeded();
  await shot('request-icon-blocked');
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
  const past = page.locator('.admin .row.folded', { hasText: 'paper.example' });
  assert.equal(await past.getByText('Added · Test Talks').isVisible(), false);
  await past.locator('summary').click();
  await past.getByText('Added · Test Talks').waitFor();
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
  await until(page, async () => (await OPDB.listArticles()).some((a) => a.siteId === 'talks'), 20e3);
  await page.waitForFunction(() => !OPSync.running);
  await page.reload();
  await page.waitForSelector('#view > *');
  await page.waitForTimeout(1200);
  assert.equal(await bar.count(), 0, 'told once');
  await signOut(app);
});

// "Add with Claude": checks the link, then goes on as a conversation. The test plays the helper (scripts/claude-helper.mjs): no Claude runs.
feature('requests: Add with Claude checks the link and fills in the form', async (app) => {
  const { page, go, shot } = app;
  const helper = (path, body) => fetch(new URL('api/helper/' + path, APP), { method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  assert.equal((await fetch(new URL('api/helper/next', APP), { method: 'POST' })).status, 403, 'the token is needed');
  const work = helper('next'); // held until the button is pressed
  await signIn(app, 'test@example.com');
  await go('#/admin/requests');
  const card = page.locator('.request', { hasText: 'paper.example/hills' });
  await card.locator('summary').first().click();
  const ask = card.getByRole('button', { name: 'Add with Claude' }), link = card.getByLabel('Link or feed to add'), write = card.getByLabel('Write to Claude…');
  const size = (b) => b.evaluate((el) => { const s = getComputedStyle(el); return [s.fontSize, s.padding, s.backgroundColor, el.offsetHeight]; });
  assert.deepEqual(await size(ask), await size(card.getByRole('button', { name: 'Generate icon' })), 'the same kind of button');
  assert.equal(await write.isVisible(), false);
  await shot('request-claude-button');
  await ask.click(); // the first check goes by itself
  const job = await (await work).json();
  assert.equal(job.about.link, 'https://www.paper.example/hills/');
  assert.deepEqual(job.messages, [{ who: 'admin', text: 'Can this be added? https://www.paper.example/hills/' }]);
  assert.ok(!JSON.stringify(job).includes('user'), 'never who asked');
  // Said in the pop-up bar; gone on another page, and back when opened again, without asking twice.
  const bar = page.locator('.note-bar.waiting', { hasText: 'Claude is looking…' });
  await bar.waitFor();
  await go('#/'); await bar.waitFor({ state: 'detached' });
  await go('#/admin/sources'); await card.locator('summary').first().click(); await ask.click(); await bar.waitFor();
  assert.equal(await card.locator('.chat-msg').count(), 1);
  await bar.getByRole('button', { name: 'Dismiss' }).click(); await page.waitForTimeout(2600); assert.equal(await bar.count(), 0, 'closed by hand');
  assert.equal((await helper(job.id, { reply: 'It can be added: this is the show’s own feed. Nothing new since July.', feed: 'https://feeds.example/hills', name: 'Hills' })).status, 200);
  await card.getByText('It can be added').waitFor();
  assert.equal(await link.inputValue(), 'https://feeds.example/hills', 'in the form by itself');
  await shot('request-claude');
  assert.equal((await helper(job.id, { reply: 'Again' })).status, 409, 'answered once');
  // Closed and opened: nothing more is asked. Then the conversation goes on, about a source that's here.
  await ask.click(); assert.equal(await write.isVisible(), false);
  await ask.click(); await write.waitFor(); await page.waitForTimeout(300);
  assert.equal(await card.locator('.chat-msg').count(), 2);
  const feed = await page.evaluate(async () => (await (await fetch('api/admin/sources')).json()).sources.find((s) => s.id === 'talks').feed);
  const more = helper('next'); await write.fill('Is it not Test Talks?'); await card.getByRole('button', { name: 'Send' }).click();
  const next = await (await more).json();
  assert.equal(next.messages.length, 3);
  await helper(next.id, { reply: 'Yes, it is.', feed, name: 'Test Talks' });
  await card.getByText('A source already here ·').waitFor();
  assert.equal(await card.locator('select').inputValue(), 'talks');
  await card.getByRole('button', { name: 'New conversation' }).click();
  await signOut(app);
});

// Generate icon, "or" and the picker share a line, in Greek too (its words are longer).
feature('requests: the icon row fits on one line', { locale: 'el-GR' }, async (app) => {
  const { page, go, shot } = app;
  await signIn(app, 'test@example.com');
  await page.setViewportSize({ width: 360, height: 780 });
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 200; c.getContext('2d').fillRect(0, 0, 200, 200); return c.toDataURL('image/png').split(',')[1]; });
  await page.route('**/api/admin/icon', (r) => r.fulfill({ json: { images: [png, png] } }));
  await go('#/admin/sources');
  await page.locator('.request > summary').first().click();
  for (const tab of ['requests', 'sources']) {
    const row = page.locator(tab === 'requests' ? '.request .icon-pick' : '.admin-add .icon-pick').first();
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

// One that was declined stays among the person's sources until they dismiss it, on all their devices.
feature('requests: a declined one is dismissed', async (app) => {
  const { page, go, shot, context } = app;
  await signIn(app, 'reader@example.com');
  await ownPage(app);
  const row = page.locator('.own-requests .row', { hasText: 'lakes.example' });
  await row.getByText('Could not be added: The site asks not to be read by apps.').waitFor();
  const dismiss = row.getByRole('button', { name: 'Dismiss' });
  await dismiss.scrollIntoViewIfNeeded();
  await shot('request-dismiss');
  await context.setOffline(true);
  await dismiss.click();
  await page.getByText('Dismissing needs a connection.').waitFor();
  assert.ok(await dismiss.isEnabled(), 'still there, to try again');
  await context.setOffline(false);
  await page.route('**/api/sources/requests/*', (r) => r.abort());
  await dismiss.click();
  await page.getByText('Could not dismiss it. Please try again.').waitFor();
  await page.unroute('**/api/sources/requests/*');
  await dismiss.click();
  await row.waitFor({ state: 'detached' });
  await signOut(app);
  await signIn(app, 'reader@example.com');
  await ownPage(app);
  await page.locator('.own-requests').waitFor({ state: 'attached' });
  assert.ok(!(await page.evaluate(async () => (await (await fetch('api/me')).json()).requests)).some((r) => r.input.includes('lakes')), 'the server knows');
  assert.equal(await row.count(), 0);
  await signOut(app);
});
