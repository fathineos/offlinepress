// The night's hours, the rests a site gets after refusing us, the downloads an hour, counting requests.
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ownData } from './lib.mjs';

ownData({ MEDIA_GAP_SECONDS: '0', MEDIA_PER_HOUR: '2', MEDIA_REQUEST_PER_HOUR: '3', MEDIA_PAUSE_HOURS: '6', BREAKER_TRIPS: '2', BREAKER_MAX_HOURS: '20', CRAWL_PER_HOUR: '6', CRAWL_NIGHT_PER_HOUR: '30' });
const { config } = await import('../../server/config.js');
const { parseHours, nightStart, mediaDue, crawlRate } = await import('../../server/night.js');
const { Breaker, isRefusal } = await import('../../server/breaker.js');
const { mediaMay, mediaTurn, mediaSite, mediaHeld, mediaRunStarts } = await import('../../server/throttle.js');
const T = await import('../../server/traffic.js');
const { dayStart, ymd } = await import('../../server/util.js');
const { turn } = await import('../../server/turns.js');

const HOUR = 3600e3;
const at = (iso) => Date.parse(iso);
const clock = (now) => mock.timers.enable({ apis: ['Date'], now });
afterEach(() => mock.timers.reset());

test('MEDIA_HOURS: hours, off, and mistakes', () => {
  assert.deepEqual(parseHours('2-7'), [2, 7]);
  assert.deepEqual(parseHours('22-6'), [22, 6]);
  assert.equal(parseHours('0'), null);
  for (const bad of ['', '7', '2-25', '3-3', 'night']) assert.throws(() => parseHours(bad), /MEDIA_HOURS/, bad);
});

test('the night is in Greek time, winter and summer, also over midnight', () => {
  assert.equal(nightStart([2, 7], at('2026-01-15T00:30:00Z')), at('2026-01-15T00:00:00Z')); // 02:30
  assert.equal(nightStart([2, 7], at('2026-01-15T05:00:00Z')), null); // 07:00
  assert.equal(nightStart([2, 7], at('2026-07-15T00:30:00Z')), at('2026-07-14T23:00:00Z')); // 03:30
  assert.equal(nightStart([22, 6], at('2026-01-15T01:00:00Z')), at('2026-01-14T20:00:00Z')); // 03:00
  assert.equal(nightStart([22, 6], at('2026-01-15T12:00:00Z')), null);
});

test('one media run a night, and another each hour while the limits hold some back', () => {
  const now = at('2026-01-15T03:00:00Z'); // 05:00
  assert.equal(mediaDue([2, 7], now - 20 * HOUR, false, now), true);
  assert.equal(mediaDue([2, 7], now - 2 * HOUR, false, now), false);
  assert.equal(mediaDue([2, 7], now - 2 * HOUR, true, now), true);
  assert.equal(mediaDue([2, 7], now - 0.5 * HOUR, true, now), false);
  assert.equal(mediaDue([2, 7], 0, true, at('2026-01-15T12:00:00Z')), false);
});

test('the crawl is faster at night, and off when it is off', () => {
  const was = [config.mediaHours, config.crawlPerHour];
  config.mediaHours = '2-7';
  const night = at('2026-01-15T03:00:00Z'), noon = at('2026-01-15T10:00:00Z');
  try {
    assert.deepEqual([crawlRate(night), crawlRate(noon)], [30, 6]);
    config.crawlPerHour = 0;
    assert.equal(crawlRate(night), 0);
  } finally { [config.mediaHours, config.crawlPerHour] = was; }
});

test('days are Greek days, whatever the clocks did', () => {
  assert.equal(ymd(at('2026-01-14T22:30:00Z')), '2026-01-15');
  assert.equal(dayStart(at('2026-01-15T10:00:00Z')), at('2026-01-14T22:00:00Z'));
  assert.equal(dayStart(at('2026-03-30T10:00:00Z')), at('2026-03-29T21:00:00Z'));
  assert.equal(dayStart(at('2026-03-30T10:00:00Z'), 1), at('2026-03-28T22:00:00Z')); // the 29th had 23 hours
});

test('a site that keeps refusing rests, longer each time, and one try decides when it is back', () => {
  clock(at('2026-01-15T10:00:00Z'));
  const b = new Breaker('test', () => 6);
  b.refused('x'); assert.equal(b.may('x', 'source'), null, 'once is not enough');
  b.refused('x'); assert.match(b.may('x', 'source'), /^resting/);
  assert.equal(b.may('y'), null, 'the others go on');
  assert.equal(b.restingFor('source').length, 1);
  mock.timers.tick(6 * HOUR + 1);
  assert.equal(b.may('x'), null, 'the one try');
  assert.match(b.may('x'), /^testing/);
  b.refused('x');
  mock.timers.tick(6 * HOUR + 1); assert.match(b.may('x'), /^resting/, 'twice as long now');
  mock.timers.tick(6 * HOUR); assert.equal(b.may('x'), null);
  b.refused('x');
  mock.timers.tick(20 * HOUR + 1); assert.equal(b.may('x'), null, 'never over the longest rest');
  b.ok('x');
  b.refused('x'); assert.equal(b.may('x'), null, 'afresh once it worked');
});

test('a try that says nothing about the site lets the next one through', () => {
  clock(at('2026-01-15T10:00:00Z'));
  const b = new Breaker('test', () => 1);
  b.refused('x'); b.refused('x');
  mock.timers.tick(HOUR + 1);
  b.may('x'); b.neither('x');
  assert.equal(b.may('x'), null);
});

test('which errors are refusals', () => {
  for (const e of ['audio HTTP 403', 'HTTP Error 429: Too Many Requests', 'Sign in to confirm you’re not a bot']) assert.ok(isRefusal(e), e);
  for (const e of ['audio HTTP 404', 'Private video', 'episode too big', '']) assert.ok(!isRefusal(e), e);
});

test('so many downloads an hour from a site; what people ask for counts apart', async () => {
  clock(at('2026-01-15T10:00:00Z'));
  const url = 'https://cdn1.example.org/a.mp3';
  assert.equal(mediaSite(url), mediaSite('https://cdn2.example.org/b.mp3'));
  mediaRunStarts();
  for (let i = 0; i < 2; i++) (await mediaTurn(url, 'run', 's'))();
  await assert.rejects(mediaTurn('https://cdn2.example.org/b.mp3', 'run', 's'), (e) => e.later === true);
  assert.equal(mediaHeld(), true);
  assert.equal(mediaMay(url, 'request', 's'), null);
  assert.equal(mediaMay('https://example.com/a.mp3', 'run', 's'), null);
  mock.timers.tick(HOUR + 1);
  assert.equal(mediaMay(url, 'run', 's'), null);
});

test('a site that refuses downloads rests, also for what people ask for', async () => {
  clock(at('2026-01-16T10:00:00Z'));
  const url = 'https://refuses.example/a.mp3';
  for (let i = 0; i < 2; i++) (await mediaTurn(url, 'run', 's'))(new Error('audio HTTP 403'));
  await assert.rejects(mediaTurn(url, 'request', 's'), (e) => e.later && /^resting/.test(e.message));
});

test('requests are counted by address, kind and sync, and never refused', () => {
  clock(at('2026-01-17T10:00:00Z'));
  const ask = (ip, path, headers = {}, method = 'GET') => { const res = new EventEmitter(); T.count({ method, headers: { 'x-forwarded-for': ip, 'user-agent': 'Mozilla/5.0', ...headers }, socket: {} }, res, path); return res; };
  for (let i = 0; i < 65; i++) ask('198.51.100.1', '/api/search');
  ask('198.51.100.2', '/api/search', { 'user-agent': 'curl/8' });
  turn('device-aaaa', 'join');
  ask('198.51.100.3', '/api/articles', { 'x-op-device': 'device-aaaa' });
  ask('198.51.100.3', '/img/abc'); // the same phone's pictures, without the device's id
  ask('198.51.100.4', '/img/abc');
  const downloads = [1, 2, 3, 4, 5].map(() => ask('198.51.100.5', '/media/a.mp3'));
  downloads.forEach((r) => r.emit('close'));
  ask('198.51.100.5', '/media/a.mp3');
  const s = T.trafficStats([0, 0, 0].map(() => '2026-01-17')), kind = (k) => s.limits.find((l) => l.kind === k);
  assert.deepEqual([s.all.today, s.sync.today, s.bots.today], [75, 2, 1]);
  assert.deepEqual([kind('search').peak, kind('search').over], [65, 5]);
  assert.deepEqual([kind('media').peak, kind('media').over], [5, 1]);
});

test('addresses: an IPv6 one by its network', () => {
  assert.equal(T.addressOf('198.51.100.1'), '198.51.100.1');
  assert.equal(T.addressOf('::ffff:198.51.100.1'), '198.51.100.1');
  assert.equal(T.addressOf('2001:db8:1:2:aaaa::1'), T.addressOf('2001:db8:1:2:bbbb:1:2:3'));
  assert.notEqual(T.addressOf('2001:db8:1:2::1'), T.addressOf('2001:db8:1:3::1'));
});
