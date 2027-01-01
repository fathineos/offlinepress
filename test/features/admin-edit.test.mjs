// The admin area's sources: each with its icon, and a pencil to change its name, description and icon.
import { feature, assert } from '../lib.mjs';

feature('admin: a source’s icon, name and description are edited in its row', { sources: ['morning', 'evening'] }, async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
  await go('#/admin/sources');
  const row = (name) => page.locator('.source-row', { hasText: name });
  const site = () => page.evaluate(async () => (await (await fetch('api/sites')).json()).sites.find((s) => s.id === 'evening'));
  const was = await site();
  const edit = (name) => row(name).getByRole('button', { name: `Edit ${name}` }), form = page.locator('.source-edit');
  try {
    await row('Εσπερινά Νέα').waitFor();
    assert.equal(await row('Εσπερινά Νέα').locator('.source-face').innerText(), 'ΕΣ', 'two letters without an icon');
    await shot('admin-sources');
    // Opened and closed: nothing changes.
    await edit('Εσπερινά Νέα').click();
    assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), 'Εσπερινά Νέα');
    assert.equal(await form.getByLabel('Description (optional)').inputValue(), 'Μια φανταστική εφημερίδα');
    await form.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await form.count(), 0);
    // An icon made for it, and new words.
    await edit('Εσπερινά Νέα').click();
    const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#0a7'; x.fillRect(0, 0, 200, 200); return c.toDataURL('image/png').split(',')[1]; });
    let wanted = null;
    await page.route('**/api/admin/icon', (r) => { wanted = r.request().postDataJSON(); return r.fulfill({ json: { images: [png] } }); });
    await form.getByLabel('Name', { exact: true }).fill(' ');
    await form.getByRole('button', { name: 'Save' }).click();
    await form.getByText('It needs a name.').waitFor();
    await form.getByLabel('Name', { exact: true }).fill('Βραδινά Νέα');
    assert.equal(await form.getByText('It needs a name.').count(), 0);
    await form.getByLabel('Short name (optional)').fill('Βραδινά');
    await form.getByLabel('Description (optional)').fill('');
    await form.getByRole('button', { name: 'Generate icon' }).click();
    await form.locator('.icon-face.chosen canvas').waitFor();
    assert.deepEqual(wanted, { source: 'evening' });
    await shot('admin-edit');
    await form.getByRole('button', { name: 'Save' }).click();
    await row('Βραδινά Νέα').locator('.source-face.logo img').waitFor();
    assert.equal(await form.count(), 0);
    const now = await site();
    assert.deepEqual([now.name, now.short, now.description ?? null], ['Βραδινά Νέα', 'Βραδινά', null]);
    assert.match(now.logo, /^logo\/evening\.webp/);
    // It has an icon: shown in the form, and taken away.
    await edit('Βραδινά Νέα').click();
    await form.locator('.icon-face.chosen img').evaluate((i) => i.decode()); // it loads
    await page.waitForTimeout(100);
    assert.equal(await form.getByRole('button', { name: 'Generate icon' }).isVisible(), false);
    await shot('admin-edit-icon');
    await form.getByRole('button', { name: 'Remove' }).click();
    await form.getByRole('button', { name: 'Save' }).click();
    await form.waitFor({ state: 'detached' });
    assert.equal((await site()).logo ?? null, null);
  } finally {
    await page.evaluate(async (w) => { await fetch('api/admin/sources/evening', { method: 'POST', body: JSON.stringify({ name: w.name, short: w.short, description: w.description }) }); await fetch('api/admin/sources/evening/logo', { method: 'DELETE' }); }, was);
  }
});

feature('admin: a source’s logs open under it, and its links fit on a line in Greek', { sources: ['morning'] }, async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.account-card');
  // One of them as if somebody had added it: with "Make default" beside.
  await page.route('**/api/admin/sources', async (r) => { const res = await r.fetch(), all = await res.json(); for (const s of all.sources) if (s.id === 'evening') Object.assign(s, { custom: true, accounts: 1 }); return r.fulfill({ json: all }); });
  await page.evaluate(() => { OPI18N.setLanguage('el'); location.hash = '#/admin/sources'; });
  await page.reload();
  const row = page.locator('.source-row', { hasText: 'Εσπερινά Νέα' }), links = row.locator('.row-actions .linkbtn');
  await links.nth(1).waitFor();
  assert.deepEqual(await links.allInnerTexts(), ['Logs', 'Προεπιλογή για όλους']);
  const oneLine = async () => { const a = await links.nth(0).boundingBox(), b = await links.nth(1).boundingBox(); return a.height < 30 && b.height < 30 && Math.abs(a.y - b.y) < 2; };
  assert.ok(await oneLine());
  await links.nth(0).click();
  await row.locator('.source-log').waitFor();
  assert.equal(await links.nth(0).innerText(), 'Απόκρυψη');
  assert.ok(await oneLine(), 'also when open');
  await row.scrollIntoViewIfNeeded(); await shot('admin-logs');
  await links.nth(0).click();
  assert.equal(await links.nth(0).innerText(), 'Logs');
  assert.ok(await row.locator('.source-log').isHidden());
});
