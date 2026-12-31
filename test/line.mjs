// The line between the browser and the server: real connections, which can be slowed, broken, gone or silent.
import net from 'node:net';

export async function openLine(app) {
  const to = new URL(app), open = new Set();
  const line = {
    /** Bytes a second on each connection, 0: as fast as it goes. */
    speed: 0,
    up: true, silent: false,
    /** What was asked for: "GET /media/x.m4a". */
    asked: [], whenAsked: () => {},
    /** Every connection breaks; new ones work: the phone went from one network to another. */
    drop() { for (const s of open) s.resetAndDestroy(); open.clear(); },
    /** No connection until restore(). */
    cut() { line.up = false; line.drop(); },
    restore() { line.up = true; },
    close() { line.silent = false; line.drop(); server.close(); },
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function pass(from, to, seen) {
    try {
      for await (const chunk of from) {
        seen?.(chunk.toString('latin1'));
        for (let i = 0; i < chunk.length; i += 8192) {
          while (line.silent) await sleep(20);
          const part = chunk.subarray(i, i + 8192);
          if (!to.write(part)) await new Promise((r) => { to.once('drain', r); to.once('close', r); });
          if (line.speed) await sleep((part.length * 1000) / line.speed);
        }
      }
      to.end();
    } catch { to.destroy(); }
  }
  const server = net.createServer((here) => {
    here.on('error', () => {});
    if (!line.up) { here.resetAndDestroy(); return; }
    const there = net.connect(to.port || 80, to.hostname);
    there.on('error', () => here.destroy());
    for (const s of [here, there]) { open.add(s); s.on('close', () => open.delete(s)); }
    pass(here, there, (text) => { for (const [, what] of text.matchAll(/^((?:GET|POST|DELETE) \S+) HTTP/gm)) { line.asked.push(what); line.whenAsked(what); } });
    pass(there, here);
  });
  await new Promise((r) => server.listen(0, 'localhost', r));
  line.address = `http://localhost:${server.address().port}${to.pathname}`;
  return line;
}
