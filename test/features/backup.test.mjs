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
