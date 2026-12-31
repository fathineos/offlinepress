// The admin's conversation with Claude about adding a source. The test plays the helper: no Claude runs.
import { feature, assert, APP } from '../lib.mjs';

const helper = (path, body) => fetch(new URL('api/helper/' + path, APP), { method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
const work = async () => { // held by the server up to 25 seconds each time, as for the real helper
  for (let i = 0; i < 2; i++) { const r = await helper('next'); if (r.status === 200) return r.json(); assert.equal(r.status, 204); }
  assert.fail('no message for Claude');
};

feature('admin: a source is discussed with Claude, tried, and discussed again', { sources: ['morning'] }, async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  const job = work(); // the helper waits for work
  await page.waitForTimeout(200);
  await go('#/admin/sources');
  const chat = page.locator('.admin > .chat'), write = chat.getByLabel('Write to Claude…'), send = chat.getByRole('button', { name: 'Send' });
  const bar = page.locator('.note-bar[data-kind=chat-main]'), link = page.locator('input[name=default-source]');
  const open = chat.getByRole('button', { name: 'Add with Claude' });
  assert.ok(await open.isDisabled(), 'no link yet');
  await link.fill('harbour');
  assert.ok(await open.isDisabled(), 'not a link');
  await link.fill('https://harbour.example');
  await open.click();
  assert.deepEqual((await job).messages, [{ who: 'admin', text: 'Can this be added? https://harbour.example' }]);
  await helper('chat-main', { reply: 'What is it?', feed: null, name: null });
  await chat.getByText('What is it?').waitFor();
  await chat.getByRole('button', { name: 'New conversation' }).click();
  await page.waitForFunction(() => !document.querySelector('.admin > .chat .chat-list').children.length);
  await link.fill('');
  await open.click(); // closed without a link: it stays so
  assert.ok(await open.isDisabled());
  await link.fill('https://harbour.example');
  const again = work();
  await open.click(); await again;
  await helper('chat-main', { error: 'stopped' });
  await chat.getByRole('button', { name: 'New conversation' }).click();
  await page.waitForFunction(() => !document.querySelector('.admin > .chat .chat-list').children.length);
  await write.fill('');
  const first = work();
  assert.ok(await send.isDisabled(), 'nothing written');
  await write.fill('The Harbour Show, a podcast');
  await send.click();
  await bar.getByText('Claude is looking…').waitFor();
  const said = await first;
  assert.deepEqual([said.id, said.about, said.messages], ['chat-main', null, [{ who: 'admin', text: 'The Harbour Show, a podcast' }]]);
  assert.ok(await send.isDisabled(), 'one at a time');
  assert.equal((await helper('chat-main', { reply: 'I found its feed.\nTry this one.', feed: 'https://harbour.example/feed', name: 'The Harbour Show' })).status, 200);
  await chat.getByText('I found its feed.').waitFor();
  assert.equal(await bar.count(), 0);
  // Its feed goes in the form; adding stays with the admin. It fails (the test server is offline): Claude is told, when asked again.
  await chat.getByRole('button', { name: 'Put it in the form' }).click();
  assert.equal(await link.inputValue(), 'https://harbour.example/feed');
  await page.getByRole('button', { name: 'Add source' }).click();
  await page.getByRole('dialog', { name: 'Who is it for?' }).getByRole('button', { name: 'For me' }).click();
  await chat.locator('.chat-try').waitFor();
  assert.match(await chat.locator('.chat-try').innerText(), /Not added · https:\/\/harbour\.example\/feed/);
  const next = work(); // the helper waits again
  assert.equal(await Promise.race([next, new Promise((ok) => setTimeout(() => ok('nothing'), 1500))]), 'nothing', 'Claude isn’t asked by itself');
  await write.fill('It failed. Another one?');
  await send.click();
  const second = await next;
  assert.deepEqual(second.messages.map((m) => m.who), ['admin', 'claude', 'server', 'admin']);
  assert.match(second.messages[2].text, /harbour\.example\/feed\noff: /);
  await helper('chat-main', { reply: 'There is no other feed of theirs.', feed: null, name: null });
  await chat.getByText('There is no other feed').waitFor();
  await chat.locator('.chat-list').scrollIntoViewIfNeeded();
  await shot('chat');
  // Without a connection what was written stays, and is sent when it's back; a line lost while Claude looks brings the answer later.
  await page.context().setOffline(true);
  await write.fill('And its older episodes?'); await send.click();
  await chat.getByText('Could not do it. Please try again.').waitFor();
  assert.equal(await write.inputValue(), 'And its older episodes?');
  await page.context().setOffline(false);
  await send.click();
  await work();
  await page.context().setOffline(true);
  await helper('chat-main', { reply: 'They are in the same feed.', feed: null, name: null });
  await page.waitForTimeout(2500);
  await page.context().setOffline(false);
  await chat.getByText('They are in the same feed.').waitFor();
  // Kept until a new one is started.
  await go('#/'); await go('#/admin/sources');
  await link.fill('https://harbour.example/feed'); // it came up already: not checked again
  await open.click();
  await chat.getByText('There is no other feed').waitFor();
  await chat.getByRole('button', { name: 'New conversation' }).click();
  await page.waitForFunction(() => !document.querySelector('.admin > .chat .chat-list').children.length);
  // Claude couldn't answer.
  await write.fill('Hello'); await send.click();
  await work(); await helper('chat-main', { error: 'took too long' });
  await chat.getByText('Claude didn’t answer').waitFor();
  assert.equal(await write.inputValue(), 'Hello', 'there to be sent again');
  await chat.getByRole('button', { name: 'New conversation' }).click();
  await page.waitForFunction(() => !document.querySelector('.admin > .chat .chat-list').children.length);
  // A link in the form: the button has it checked, open or not.
  await link.fill('https://another.example/show');
  await open.click();
  assert.deepEqual((await work()).messages, [{ who: 'admin', text: 'Can this be added? https://another.example/show' }]);
  await helper('chat-main', { reply: 'It has no feed.', feed: null, name: null });
  await chat.getByText('It has no feed.').waitFor();
  await chat.getByRole('button', { name: 'New conversation' }).click();
  // Not in Settings: only here.
  await go('#/sites');
  await page.waitForSelector('input[name=source]');
  assert.equal(await open.count(), 0);
});

// Added for everyone, or just for the admin: on, as one added in Settings.
feature('admin: a source is added for everyone, or for me', { sources: ['morning'] }, async ({ page, go, shot, settings }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  await go('#/admin/sources');
  const link = page.locator('input[name=default-source]'), ask = page.getByRole('dialog', { name: 'Who is it for?' }), sent = [];
  let answer = null;
  await page.route('**/api/admin/sources', (r) => { if (r.request().method() !== 'POST') return r.continue(); sent.push(r.request().postDataJSON()); return r.fulfill({ json: answer }); });
  const add = async (who, reply) => { answer = reply; await link.fill('https://show.example/feed'); await page.keyboard.press('Enter'); await ask.waitFor(); if (who) await ask.getByRole('button', { name: who }).click(); };
  await add(null);
  await shot('add-who');
  await page.keyboard.press('Escape');
  assert.equal(sent.length, 0, 'closed: nothing sent');
  await add('For me', { error: 'limit', max: 10 });
  await page.getByText('You can add up to 10 sources').waitFor();
  assert.ok(!(await settings()).sites.includes('evening'));
  await add('For me', { source: 'evening', name: 'Evening', builtin: true });
  await page.getByText('Evening is already here: turned it on').waitFor();
  assert.ok((await settings()).sites.includes('evening'), 'on');
  await link.waitFor();
  await add('For everyone', { source: 'talks', name: 'Test Talks' });
  await page.getByText('Added Test Talks as a default source').waitFor();
  assert.ok(!(await settings()).sites.includes('talks'), 'not turned on for them');
  assert.deepEqual(sent, [{ url: 'https://show.example/feed', mine: true }, { url: 'https://show.example/feed', mine: true }, { url: 'https://show.example/feed' }]);
});
