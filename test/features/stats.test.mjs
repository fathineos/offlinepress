import { feature, assert } from '../lib.mjs';

const signIn = async ({ page, go }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
};
const signOut = async ({ page, go }) => {
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await page.locator('input[type=email]').waitFor();
};

// Requests are counted, those of a sync apart, and none is refused.
feature('stats: requests and limits on trial', { sources: ['morning'] }, async (app) => {
  const { page, go, shot } = app;
  await signIn(app);
  const read = () => page.evaluate(async () => (await (await fetch('api/stats')).json()).traffic);
  const before = await read();
  assert.ok(before.sync.today > 0, 'the sync was counted as one');
  const search = (s) => s.limits.find((l) => l.kind === 'search');
  const codes = await page.evaluate(async () => {
    const all = [];
    for (let i = 0; i < 130; i++) all.push((await fetch('api/search?q=abc')).status); // over 60 a minute, even across two
    return [...new Set(all)];
  });
  assert.deepEqual(codes, [200], 'nothing is refused');
  const after = await read();
  assert.ok(search(after).over > search(before).over, 'over the limit is counted');
  assert.ok(search(after).peak > 60);
  assert.equal(after.sync.today, before.sync.today, 'after the sync, nothing counts as one');
  assert.equal(await page.evaluate(async () => (await fetch('api/sites')).headers.get('x-robots-tag')), 'noindex');
  await go('#/admin');
  const table = page.locator('table.limits');
  await table.waitFor();
  assert.equal(await table.locator('tbody tr').count(), 4);
  await page.locator('table.traffic').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => scrollBy(0, -110));
  await shot('requests');
  await signOut(app);
});

feature('stats: people by whole days', async ({ page, go, shot }) => {
  await go('#/sites');
  await page.fill('input[type=email]', 'test@example.com');
  await page.keyboard.press('Enter');
  await page.waitForSelector('input[name=source]');
  await go('#/admin');
  // The downloads graph: a line per source, by day. See test/seed.mjs.
  const lines = page.locator('[data-graph=downloads] .graph g[data-line]'), named = (name) => page.locator('[data-graph=downloads] .graph-list button', { hasText: name });
  const group = page.getByRole('group', { name: 'Downloads' });
  await lines.first().waitFor({ state: 'attached' });
  const { downloads: d, sites } = await page.evaluate(async () => (await fetch('api/stats')).json());
  assert.equal(d.days.length, 21, 'from the first day counted to today');
  assert.equal(d.sites.soon.at(-1), 1, 'today is counted by itself');
  assert.equal(await lines.count(), Object.keys(d.sites).length);
  assert.equal(await named('Coming Soon').locator('b').innerText(), String(sites.find((x) => x.id === 'soon').month));
  // Each line is as high as its numbers.
  const top = Math.max(...Object.values(d.sites).flat());
  const ys = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-graph=downloads] .graph g[data-line]')].map((g) => [g.dataset.line, [...g.querySelector('polyline').points].map((p) => p.y)])));
  const flat = Object.entries(d.sites).flatMap(([id, v]) => v.map((n, i) => [n, ys[id][i]]));
  const y0 = flat.find(([n]) => n === 0)[1], y1 = flat.find(([n]) => n === top)[1];
  for (const [n, y] of flat) assert.ok(Math.abs(y - (y0 + (n / top) * (y1 - y0))) < 0.5);
  await group.evaluate((e) => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -150); });
  await shot('stats');
  await named('Test Talks').click();
  assert.equal(await page.locator('[data-graph=downloads] .graph .picked').getAttribute('data-line'), 'talks');
  await group.getByRole('button', { name: '7 days' }).click();
  assert.equal(await page.locator('[data-graph=downloads] .graph .picked circle').count(), 7, 'still picked, a dot a day');
  const area = await page.locator('[data-graph=downloads] .graph svg').boundingBox();
  await page.mouse.move(area.x + area.width * 0.4, area.y + area.height / 2);
  assert.match(await page.locator('[data-graph=downloads] .graph-tip').innerText(), /Test Talks/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('stats-dark');
  await named('Test Talks').click();
  assert.equal(await page.locator('[data-graph=downloads] .graph .dim').count(), 0);
  // Pressing a line picks its source; again, the next one lying there; then none.
  const on = page.locator('[data-graph=downloads] .graph-list [aria-pressed=true]'), picked = async () => ((await on.count()) ? on.getAttribute('data-line') : null);
  const spot = await page.evaluate(() => { // on the highest dot: one line alone, away from the others
    const c = [...document.querySelectorAll('[data-graph=downloads] .graph circle')].sort((a, b) => a.cy.baseVal.value - b.cy.baseVal.value)[0], r = c.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, site: c.parentNode.dataset.line };
  });
  await page.mouse.click(spot.x, spot.y);
  assert.equal(await picked(), spot.site);
  assert.equal(await page.locator('[data-graph=downloads] .graph .picked').getAttribute('data-line'), spot.site);
  await page.mouse.click(spot.x, spot.y);
  assert.equal(await picked(), null, 'pressed again: none');
  const last = await page.evaluate(() => { // a day where the most lines have the same number
    const at = {};
    for (const c of document.querySelectorAll('[data-graph=downloads] .graph circle')) (at[`${c.getAttribute('cx')} ${c.getAttribute('cy')}`] ||= []).push(c);
    const same = Object.values(at).sort((a, b) => b.length - a.length)[0], r = same[0].getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, sites: same.map((c) => c.parentNode.dataset.line).sort() };
  });
  const seen = [];
  for (let i = 0; i < last.sites.length; i++) { await page.mouse.click(last.x, last.y); seen.push(await picked()); }
  assert.ok(last.sites.length > 1);
  assert.deepEqual([...seen].sort(), last.sites, 'each in turn');
  await page.mouse.click(last.x, last.y);
  assert.equal(await picked(), null);
  // People who synced: everyone, signed in and not.
  const people = page.locator('[data-graph=people]');
  const st = await page.evaluate(async () => (await fetch('api/stats')).json());
  assert.equal(st.peopleDays.days.length, 21);
  assert.deepEqual([st.peopleDays.users.at(-1), st.peopleDays.anon.at(-1)], [st.people.today.users, st.people.today.anon], 'today is counted by itself');
  assert.equal(await people.locator('.graph g[data-line]').count(), 3);
  assert.equal(await people.locator('[data-line=all] b').innerText(), String(st.people.month.users + st.people.month.anon));
  await people.locator('button[data-line=users]').click();
  assert.equal(await people.locator('.graph .picked').getAttribute('data-line'), 'users');
  await page.emulateMedia({ colorScheme: 'light' });
  await people.evaluate((e) => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -80); });
  await people.locator('button[data-line=users]').click();
  await shot('stats-people');
  await go('#/sites');
  await page.locator('.account .linkbtn').first().click();
  await page.locator('input[type=email]').waitFor();
});

// The Android app shows this same page under its own header.
feature('admin area: inside the Android app', { sources: ['morning'] }, async (app) => {
  const { page, go, shot } = app;
  await signIn(app);
  const root = page.url().split('#')[0];
  const devices = () => page.evaluate(async () => (await (await fetch('api/stats')).json()).devices);
  const before = await devices();
  await page.goto(`${root}?app&lang=el&theme=dark#/admin`);
  await page.locator('.admin h2, .admin h3').first().waitFor();
  assert.equal(await page.locator('#bar').isVisible(), false);
  assert.equal(await page.locator('.stats-head').isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'el');
  await shot('in-app');
  await page.locator('.admin-tabs a').nth(2).click();
  await page.waitForFunction(() => location.hash === '#/admin/sources' && document.querySelector('.admin')?.textContent.includes('Morning Paper'));
  assert.equal(await page.locator('#bar').isVisible(), false, 'still without the header');
  assert.deepEqual(await devices(), before, 'not another device');
  await page.goto(`${root}#/sites`);
  await page.locator('#bar').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en', 'only there');
  await signOut(app);
});
