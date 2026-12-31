import { feature, assert, APP } from '../lib.mjs';

// The helper's part (scripts/backup-helper.mjs), played by the test: there are no backups here.
const say = (path, body) => fetch(new URL('api/helper/backup/' + path, APP), { method: 'POST', body: body && JSON.stringify(body),
  headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' } });
const next = async (kind) => { for (;;) { const r = await say('next'); if (r.status === 200) { const job = await r.json(); if (job.kind === kind) return job; } } };
const HOUR = 3600e3, id = (c) => c.repeat(64);
const list = (n) => say('list', { snapshots: [[id('a'), 2, false], [id('b'), 26, false], [id('c'), 27, true]].slice(0, n).map(([id, ago, before]) => ({ id, at: Date.now() - ago * HOUR, bytes: 1.5 * 2 ** 30, before })) });

feature('backup: back up now, and choose one to restore', async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  assert.equal((await fetch(new URL('api/admin/backup', APP))).status, 403, 'the admin only');
  assert.equal((await fetch(new URL('api/helper/backup/next', APP), { method: 'POST' })).status, 403, 'the helper only');
  await list(3);
  await go('#/admin');
  await page.getByRole('tab', { name: 'Backup' }).click();
  const box = page.locator('.backup'), bar = page.locator('.note-bar[data-kind=backup]');
  const now = box.getByRole('button', { name: 'Back up now' }), restore = box.getByRole('button', { name: 'Restore…' });
  await box.getByText(/Last backup: .* · 1\.5 GB · 3 backups kept/).waitFor();

  await now.click();
  const job = await next('backup');
  assert.ok(await now.isDisabled() && await restore.isDisabled(), 'one thing at a time');
  assert.ok(await now.evaluate((e) => Number(getComputedStyle(e).opacity)) < 0.6, 'and looks it');
  await say(job.id, { step: 'saving' });
  await bar.getByText('Backing up…').waitFor();
  assert.ok(await page.getByRole('tab', { name: 'Backup' }).evaluate((e) => e.getBoundingClientRect().right <= innerWidth), 'its tab is in sight');
  await shot('backup');
  await go('#/sites');
  assert.equal(await bar.count(), 1, 'also on other pages');
  await say(job.id, { state: 'done' });
  await bar.getByText('Backed up.').waitFor();

  await shot('backup-done');
  await bar.getByLabel('Dismiss').click();
  await go('#/admin/backup');
  assert.equal(await bar.count(), 0, 'said once');
  await restore.click();
  const sheet = page.getByRole('dialog', { name: 'Restore a backup' });
  assert.equal(await sheet.locator('option').count(), 3);
  assert.match(await sheet.locator('option').nth(2).innerText(), /before a restore/);
  assert.ok(await sheet.locator('select, button').evaluateAll((all) => all.every((e) => e.getBoundingClientRect().right <= innerWidth - 10)), 'fits the screen');
  await shot('backup-restore');
  await page.keyboard.press('Escape');
  assert.equal(await sheet.count(), 0, 'closed, nothing sent');
  await restore.click();
  await sheet.locator('select').selectOption(id('b'));
  await sheet.getByRole('button', { name: 'Restore this backup' }).click();
  const back = await next('restore');
  assert.equal(back.snapshot, id('b'));
  await say(back.id, { step: 'fetching' });
  await bar.getByText('Bringing the backup…').waitFor();
  for (const b of [now, restore]) assert.ok(await b.isDisabled() && await b.evaluate((e) => Number(getComputedStyle(e).opacity)) < 0.6, 'off while restoring');
  await say(back.id, { state: 'failed', error: 'the NAS is off' });
  await bar.getByText('Nothing was restored: the NAS is off').waitFor();
  assert.ok(await now.isEnabled());
});

// A restore restarts the server, which the test's can't do: its answers are played here.
feature('backup: a restore, through the restart', async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  const at = Date.now() - 5 * HOUR, snapshots = [{ id: id('a'), at, bytes: 2 ** 30, before: false }];
  const base = { helper: true, list: { at, snapshots }, job: null, restored: null };
  const job = { id: 'x', kind: 'restore', snapshot: id('a'), of: at, state: 'running', step: 'fetching' };
  let answer = base;
  await page.route('**/api/admin/backup', (r) => (answer ? r.fulfill({ json: answer }) : r.abort()));
  await go('#/admin/backup');
  const bar = page.locator('.note-bar[data-kind=backup]'), box = page.locator('.backup');
  answer = { ...base, job };
  await box.getByRole('button', { name: 'Restore…' }).click();
  await page.getByRole('button', { name: 'Restore this backup' }).click();
  await bar.getByText('Bringing the backup…').waitFor();
  await shot('backup-restoring');
  answer = null;
  await bar.getByText('The server is restarting…').waitFor();
  answer = { ...base, helper: false, list: null, restored: { of: at, at: Date.now() } };
  await bar.getByText('Restored.').waitFor();
  assert.equal(await bar.locator('.spin').count(), 0);
  assert.equal(await box.getByText('isn’t running').count(), 0, 'the helper is on its way back');
  answer = { ...base, restored: { of: at, at: Date.now() } };
  await page.waitForFunction(() => !document.querySelector('.backup .btn').disabled);
  await shot('backup-restored');
});

feature('backup: delete the old ones', async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  const some = (...days) => say('list', { snapshots: days.map((d, i) => ({ id: id('abcdef'[i]), at: Date.now() - d * 24 * HOUR, bytes: 2 ** 30, before: false })) });
  const ask = (body) => page.evaluate(async (b) => (await fetch('api/admin/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).status, body);
  await some(0, 3);
  await go('#/admin/backup');
  const drop = page.locator('.backup').getByRole('button', { name: 'Delete old backups…' }), bar = page.locator('.note-bar[data-kind=backup]');
  await page.getByText('No backup is older than a week').waitFor();
  assert.ok(await drop.isDisabled());
  assert.equal(await ask({ kind: 'delete', days: 7 }), 404, 'none that old');
  assert.equal(await ask({ kind: 'delete', days: 1 }), 400, 'a week at least');

  await some(0, 3, 8, 20, 45);
  await go('#/admin'); await go('#/admin/backup');
  await page.getByText('5 backups kept').waitFor();
  await drop.click();
  const sheet = page.getByRole('dialog', { name: 'Delete old backups' });
  assert.deepEqual(await sheet.locator('option').allInnerTexts(), ['Older than a week · 3 backups', 'Older than a month · 1 backup']);
  assert.ok(await sheet.locator('select, button').evaluateAll((all) => all.every((e) => e.getBoundingClientRect().right <= innerWidth - 10)), 'fits the screen');
  await shot('backup-delete');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await bar.count(), 0, 'nothing sent');
  await drop.click();
  await sheet.getByRole('button', { name: 'Delete', exact: true }).click();
  const job = await next('delete');
  assert.equal(job.days, 7);
  await say(job.id, { step: 'deleting' });
  await bar.getByText('Deleting old backups…').waitFor();
  assert.ok(await drop.isDisabled());
  await some(0, 3);
  await say(job.id, { state: 'done' });
  await bar.getByText('Deleted 3 old backups.').waitFor();
  await page.getByText('2 backups kept').waitFor();
  await shot('backup-deleted');
});

feature('backup: the admin is warned when one fails', async ({ page, go, shot }) => {
  const last = (ok, error) => say('last', { ok, at: Date.now(), error });
  const bar = page.locator('.note-bar[data-kind=backup-warning]'), box = page.locator('.backup-trouble');
  const home = async () => { await go('#/'); const me = page.waitForResponse('**/api/me'); await page.reload(); await me; await page.waitForTimeout(300); };
  await list(3); await last(false, 'the NAS is off');
  await home();
  assert.equal(await bar.count(), 0, 'nobody else hears of it');
  assert.equal(await page.evaluate(async () => 'backup' in await (await fetch('api/me')).json()), false);
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  await bar.getByText(/The backup failed \(.+\): the NAS is off/).waitFor();
  await bar.getByText(/The last good one: .+\./).waitFor();
  await home();
  await bar.waitFor(); // until it's closed
  assert.ok(await bar.evaluate((e) => e.getBoundingClientRect().right <= innerWidth), 'fits the screen');
  await shot('backup-warning');
  await bar.getByRole('link', { name: 'Show' }).click();
  await box.getByText(/the NAS is off/).waitFor();
  assert.equal(await bar.count(), 0);
  await shot('backup-warning-page');
  await home();
  assert.equal(await bar.count(), 0, 'seen: not again');
  await last(false, 'disk full'); // the next night
  await home();
  await bar.getByText(/disk full/).waitFor();
  await last(true);
  await home();
  assert.equal(await bar.count(), 0, 'one worked');
  await go('#/admin/backup');
  await page.locator('.backup').getByText(/Last backup/).waitFor();
  assert.ok(await box.isHidden());

  // Nothing heard for days: the timer or the helper stopped.
  await page.route('**/api/me', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: { ...await res.json(), backup: { good: Date.now() - 3.2 * 24 * HOUR } } }); });
  await home();
  await bar.getByText(/No backup for 3 days\. The last one: .+/).waitFor();
  await bar.getByLabel('Dismiss').click();
  await home();
  assert.equal(await bar.count(), 0, 'once a day');
});
