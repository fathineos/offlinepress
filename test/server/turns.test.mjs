// One device syncs at a time; the others wait in line. The time is passed in.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

let turns, n = 0;
beforeEach(async () => { turns = await import(`../../server/turns.js?${++n}`); }); // an empty line each time
const T = 1_800_000_000_000, s = (x) => T + x * 1000;

test('the first device goes, the next ones wait in the order they came', () => {
  const { turn } = turns;
  assert.equal(turn('a', 'join', T).state, 'go');
  assert.deepEqual([turn('b', 'join', s(1)).position, turn('c', 'join', s(2)).position], [1, 2]);
  assert.deepEqual(turn('a', 'done', s(10)), { state: 'done' });
  assert.equal(turn('c', 'join', s(11)).state, 'queued', 'not before the one ahead');
  assert.equal(turn('b', 'join', s(12)).state, 'go');
  assert.equal(turn('c', 'join', s(13)).position, 1);
});

test('asking again keeps the place, and leaving gives it up', () => {
  const { turn } = turns;
  turn('a', 'join', T); turn('b', 'join', T); turn('c', 'join', T);
  assert.equal(turn('b', 'join', s(5)).position, 1);
  turn('b', 'leave', s(6));
  assert.equal(turn('c', 'join', s(7)).position, 1);
});

test('a syncing device that goes quiet loses its turn, and is told so', () => {
  const { turn } = turns;
  turn('a', 'join', T);
  for (let t = 0; t <= 110; t += 10) turn('b', 'join', s(t));
  assert.equal(turn('b', 'join', s(119)).state, 'queued');
  assert.equal(turn('b', 'join', s(121)).state, 'go');
  assert.equal(turn('a', 'beat', s(122)).state, 'lost');
});

test('a device that says it is alive, or is downloading, keeps its turn', () => {
  const { turn, streaming, touch, holdsTurn } = turns;
  turn('a', 'join', T);
  turn('a', 'beat', s(100));
  assert.ok(holdsTurn('a', s(200)));
  touch('a', s(210));
  assert.ok(holdsTurn('a', s(320)));
  const res = new EventEmitter();
  streaming('a', res); // a long video
  assert.ok(holdsTurn('a', s(3000)));
  assert.equal(turn('b', 'join', s(3000)).state, 'queued');
});

test('a waiting device that stops asking leaves the line', () => {
  const { turn } = turns;
  turn('a', 'join', T); turn('b', 'join', T); turn('c', 'join', T);
  turn('c', 'join', s(25));
  assert.equal(turn('c', 'join', s(31)).position, 1);
});

test('the wait is worked out from what the devices say they need', () => {
  const { turn } = turns;
  turn('a', 'join', T, { eta: 60 });
  assert.equal(turn('b', 'join', T, { eta: 30 }).waitSeconds, 60);
  assert.equal(turn('c', 'join', T).waitSeconds, 90);
  turn('a', 'beat', s(10), { left: 20 });
  assert.equal(turn('b', 'join', s(15), { eta: 30 }).waitSeconds, 15);
});

test('with no estimate, from how long syncs usually take', () => {
  const { turn, queueState } = turns;
  assert.equal(queueState(T).typicalSeconds, 120);
  [10, 40, 50].forEach((len, i) => { turn('a', 'join', s(i * 100)); turn('a', 'done', s(i * 100 + len)); });
  assert.equal(queueState(s(400)).typicalSeconds, 40);
  turn('a', 'join', s(400)); turn('a', 'leave', s(401)); // given up: says nothing about the length
  assert.equal(queueState(s(402)).typicalSeconds, 40);
});
