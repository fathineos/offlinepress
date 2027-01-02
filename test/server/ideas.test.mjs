// What people suggest for the app: cleaned, kept once, limited, and only the admin's to read.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ownData, start } from './lib.mjs';

ownData({ ADMIN_EMAILS: 'admin@example.org', SIGNIN_NO_CODE: '1' });
const app = await start();
after(() => app.stop());
const post = (path, body, headers) => fetch(app.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
let n = 0;
const send = (text, { device = 'device-1', at = '10.0.0.1', ...more } = {}) => post('/api/ideas', { id: `idea-${String(++n).padStart(16, '0')}`, text, ...more }, { 'x-op-device': device, 'x-forwarded-for': at }).then((r) => r.status);
const cookie = (await post('/api/login', { email: 'admin@example.org' })).headers.get('set-cookie').split(';')[0];
const list = async () => (await (await fetch(app.url + '/api/admin/ideas', { headers: { cookie } })).json()).ideas;

test('offered, cleaned and kept without who wrote it', async () => {
  assert.equal((await (await fetch(app.url + '/api/me')).json()).ideas, true);
  assert.equal(await send('  A timer\r\n\r\n\r\n\r\nfor\u0000 podcasts 👨‍👩‍👧 <b>now</b> ', { app: 'web 0.75.0' }), 201);
  const [one] = await list();
  assert.equal(one.text, 'A timer\n\nfor  podcasts 👨‍👩‍👧 <b>now</b>'); assert.equal(one.app, 'web 0.75.0');
  assert.deepEqual(Object.keys(one).sort(), ['app', 'at', 'done', 'id', 'text']);
});

test('not empty, not too long, and not without a device', async () => {
  for (const bad of ['', ' \n ', 7, 'x'.repeat(501)]) assert.equal(await send(bad, { device: 'device-2' }), 400);
  assert.equal((await post('/api/ideas', { id: 'a'.repeat(20), text: 'hi' })).status, 400);
  assert.equal(await send('x'.repeat(500), { device: 'device-2', app: '<script>' }), 201);
  assert.equal((await list())[0].app, null);
});

test('sent again with the same id: there once, as last written', async () => {
  const id = 'again-'.padEnd(20, '0');
  assert.equal(await send('First words', { device: 'device-3', id }), 201);
  for (let i = 0; i < 8; i++) assert.equal(await send('Better words', { device: 'device-3', id }), 200, 'not counted either');
  assert.deepEqual((await list()).filter((x) => x.id === id).map((x) => x.text), ['Better words']);
});

test('five a day from one person, twenty from one address', async () => {
  const some = []; for (let i = 0; i < 6; i++) some.push(await send('More ' + i, { device: 'device-4', at: '10.0.0.4' }));
  assert.deepEqual(some, [201, 201, 201, 201, 201, 429]);
  let ok = 0; for (let i = 0; i < 25; i++) if (await send('Many ' + i, { device: 'device-many-' + i, at: '10.0.0.5' }) === 201) ok++;
  assert.equal(ok, 20);
  assert.equal(await send('Someone else', { device: 'device-6', at: '10.0.0.6' }), 201);
});

test('the admin marks it done or deletes it; nobody else reads or changes it', async () => {
  const [{ id }] = await list(), one = '/api/admin/ideas/' + id;
  assert.equal((await fetch(app.url + '/api/admin/ideas')).status, 403); assert.equal((await post(one, { done: true })).status, 403); assert.equal((await fetch(app.url + one, { method: 'DELETE' })).status, 403);
  await post(one, { done: true }, { cookie }); assert.ok((await list())[0].done);
  await post(one, { done: false }, { cookie }); assert.equal((await list())[0].done, null);
  await fetch(app.url + one, { method: 'DELETE', headers: { cookie } }); assert.ok(!(await list()).some((x) => x.id === id));
  assert.equal((await post(one, { done: true }, { cookie })).status, 404);
});
