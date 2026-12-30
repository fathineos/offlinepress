// Requests no browser sends: the server refuses them and keeps running.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 18000 + (process.pid % 1000);
let server, exited = null;

/** One request, written as it is; gives the status line's number (0: no answer). */
const raw = (text) => new Promise((done) => {
  let got = '';
  const s = net.connect(PORT, '127.0.0.1', () => s.write(text));
  s.on('data', (d) => { got += d; if (got.includes('\r\n')) s.destroy(); });
  s.on('error', () => {});
  s.on('close', () => done(Number(/^HTTP\/1\.1 (\d+)/.exec(got)?.[1] || 0)));
  setTimeout(() => s.destroy(), 3000);
});
const healthy = () => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false);

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), NO_EXTERNAL: '1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'op-test-')) }, stdio: 'ignore',
  });
  server.on('exit', (code) => { exited = code; });
  for (let i = 0; i < 100 && !(await healthy()); i++) await new Promise((go) => setTimeout(go, 100));
  assert.ok(await healthy(), 'the server started');
});
after(() => server.kill());

test('a path that is not valid percent-encoding is a bad request', async () => {
  assert.equal(await raw('GET /%E0%A4%A HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'), 400);
});

test('a cookie that is not valid percent-encoding is ignored', async () => {
  assert.equal(await raw('GET /api/me HTTP/1.1\r\nHost: localhost\r\nCookie: op_session=%E0%A4%A\r\nConnection: close\r\n\r\n'), 200);
});

test('a request line that is no address is a bad request, and the server stays up', async () => {
  const status = await raw('GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  await new Promise((go) => setTimeout(go, 500));
  assert.equal(exited, null, 'the server stopped');
  assert.ok(await healthy());
  assert.equal(status, 400);
});
