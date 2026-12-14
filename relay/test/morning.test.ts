import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_MORNINGS, morningStillCurrent, parseMornings } from '../src/morning.ts';

const now = Date.UTC(2026, 11, 14, 20, 0);
const HOUR = 60 * 60_000;
const props = JSON.stringify({
  title: 'Awake since 07:00',
  subtitle: 'Nap 1 of 3 at 09:15',
  start: now + 13 * HOUR,
  icon: 'sun.max.fill',
  light: { background: '#FFF2DD', title: '#4A2C06' },
  dark: { background: '#4A2C06', title: '#FFFFFF' },
  progressFrom: now + 11 * HOUR,
  progressTo: now + 13 * HOUR,
  action: 'sleep',
  actionLabel: 'Sleep',
});
const morning = (at: number, p = props) => ({ at, until: at + 12 * HOUR, props: p });

test('parses morning timers, sorted, the past ones left out', () => {
  const tomorrow = now + 11 * HOUR;
  const list = parseMornings([morning(tomorrow + 24 * HOUR), morning(tomorrow), morning(now - HOUR)], now);
  assert.deepEqual(
    list?.map((m) => m.at),
    [tomorrow, tomorrow + 24 * HOUR],
  );
  assert.deepEqual(parseMornings([], now), []);
});

test('refuses unusable lists', () => {
  const at = now + HOUR;
  assert.equal(parseMornings(null, now), null);
  assert.equal(parseMornings({}, now), null);
  assert.equal(parseMornings(Array.from({ length: MAX_MORNINGS + 1 }, (_, i) => morning(at + i * 24 * HOUR)), now), null);
  assert.equal(parseMornings([morning(at), morning(at)], now), null);
  assert.equal(parseMornings([{ at, until: at, props }], now), null);
  assert.equal(parseMornings([morning(now + 9 * 24 * HOUR)], now), null);
  assert.equal(parseMornings([morning(at, 'not json')], now), null);
  assert.equal(parseMornings([morning(at, JSON.stringify({ title: 'x', extra: 1 }))], now), null);
  assert.equal(parseMornings([morning(at, JSON.stringify({ title: 'x'.repeat(81) }))], now), null);
  assert.equal(parseMornings([morning(at, JSON.stringify({ light: { background: 'red' } }))], now), null);
  assert.equal(parseMornings([morning(at, JSON.stringify({ start: 'soon' }))], now), null);
});

test('a due morning timer goes out until it is half an hour late or the day ended', () => {
  const at = now;
  assert.equal(morningStillCurrent({ at, until: at + 12 * HOUR }, at), true);
  assert.equal(morningStillCurrent({ at, until: at + 12 * HOUR }, at + 29 * 60_000), true);
  assert.equal(morningStillCurrent({ at, until: at + 12 * HOUR }, at + 30 * 60_000), false);
  assert.equal(morningStillCurrent({ at, until: at + 10 * 60_000 }, at + 10 * 60_000), false);
});
