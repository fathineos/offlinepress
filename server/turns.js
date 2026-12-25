// One device syncs at a time; the others wait in line. All in memory: a
// restart just lets the next device in.
//
// A device asks for its turn (join) and, while waiting, asks again every few
// seconds. Once it has the turn it says it's alive (beat, or any sync request,
// or a download still streaming to it) and says done at the end. A device that
// goes quiet loses its turn or its place, so a closed app never blocks the rest.

const HOLD_MS = 120e3;   // the syncing device: quiet this long and its turn ends
const WAIT_MS = 30e3;    // a waiting device: not asking for this long and it leaves the line
const DEFAULT_SYNC_MS = 120e3;

let holder = null;       // { device, since, alive }
const line = [];         // [{ device, joined, asked }]
const recent = [];       // durations of the last syncs, ms
const streams = new Map(); // device -> open media downloads

function tidy(now) {
  if (holder && now - holder.alive > HOLD_MS && !streams.get(holder.device)) finish(now, false);
  for (let i = line.length - 1; i >= 0; i--) if (now - line[i].asked > WAIT_MS) line.splice(i, 1);
}

function finish(now, completed) {
  if (completed) {
    recent.push(now - holder.since);
    if (recent.length > 20) recent.shift();
  }
  holder = null;
}

/** Typical length of a sync: the median of recent ones. */
function typical() {
  if (!recent.length) return DEFAULT_SYNC_MS;
  const s = [...recent].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function answer(device, now) {
  if (holder?.device === device) return { state: 'go' };
  const i = line.findIndex((w) => w.device === device);
  const avg = typical();
  // What's left of the current sync (at least half a minute), then a typical sync per device ahead.
  const left = holder ? Math.max(30e3, avg - (now - holder.since)) : 0;
  return { state: 'queued', position: i + 1, waitSeconds: Math.round((left + i * avg) / 1000) };
}

/** op: 'join' (ask for the turn, or keep a place), 'beat', 'done' or 'leave'. */
export function turn(device, op, now = Date.now()) {
  tidy(now);
  if (op === 'done' || op === 'leave') {
    if (holder?.device === device) finish(now, op === 'done');
    const i = line.findIndex((w) => w.device === device);
    if (i >= 0) line.splice(i, 1);
    return { state: 'done' };
  }
  if (holder?.device === device) { holder.alive = now; return { state: 'go' }; }
  if (op === 'beat') return { state: 'lost' }; // its turn had ended: join again
  let w = line.find((x) => x.device === device);
  if (!w) { w = { device, joined: now, asked: now }; line.push(w); }
  w.asked = now;
  // Free, and first in line: it's this device's turn.
  if (!holder && line[0] === w) {
    line.shift();
    holder = { device, since: now, alive: now };
    return { state: 'go' };
  }
  return answer(device, now);
}

/** Any sync request from the device that has the turn keeps the turn. */
export function touch(device, now = Date.now()) {
  if (holder?.device === device) holder.alive = now;
}

/** A media download streaming to a device keeps its turn alive until it ends. */
export function streaming(device, res) {
  streams.set(device, (streams.get(device) || 0) + 1);
  res.on('close', () => {
    const n = (streams.get(device) || 1) - 1;
    if (n) streams.set(device, n); else streams.delete(device);
    touch(device);
  });
}

export function queueState(now = Date.now()) {
  tidy(now);
  return { syncing: holder ? 1 : 0, waiting: line.length, typicalSeconds: Math.round(typical() / 1000) };
}
