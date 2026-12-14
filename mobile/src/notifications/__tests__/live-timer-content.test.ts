/// <reference types="jest" />
import { formatClock } from '@/domain/time';
import { at, entry, kid, settings } from '@/domain/__tests__/fixtures';
import type { Weekday } from '@/domain/duty-days';

import {
  activitySubtitle,
  awakeTimerFor,
  liveTimerFor,
  morningTimersFor,
  refluxTimerFor,
  sleepPlanFor,
  timerPalette,
  timerProgress,
  withoutName,
} from '../live-timer-content';

describe('liveTimerFor', () => {
  it('names a running sleep after the child', () => {
    const nap = entry('sleep', at(13, 5), null, { nap: true });
    expect(liveTimerFor(nap, 'Micky')).toEqual({
      id: nap.id,
      kind: 'sleep',
      title: 'Micky is asleep',
      text: `Sleep timer running since ${formatClock(at(13, 5))}`,
      start: at(13, 5),
      action: 'wake',
    });
  });

  it('names a running feed after its side', () => {
    const feed = entry('feeding', at(9), null, { type: 'breast_milk', method: 'left' });
    expect(liveTimerFor(feed, 'Micky')).toMatchObject({
      kind: 'feeding',
      title: 'Feeding · Left',
      start: at(9),
      action: 'stopFeeding',
    });
  });
});

describe('awakeTimerFor', () => {
  // Day window 07:00–19:30 by default.
  const plain = { ...settings, sleepSchedule: false, awakeWindowMinutes: 105 };
  const noKid = kid('Micky');
  const fourMonths = kid('Micky', '2026-06-20');

  it('counts down from waking to the end of the awake window', () => {
    const nap = entry('sleep', at(9), at(10, 12), { nap: true });
    expect(awakeTimerFor([nap], noKid, plain, at(10, 30))).toEqual({
      id: `awake-${at(10, 12)}-${at(11, 57)}`,
      kind: 'awake',
      title: `Micky awake since ${formatClock(at(10, 12))}`,
      text: `Nap at ${formatClock(at(11, 57))}`,
      start: at(10, 12),
      countdownTo: at(11, 57),
      until: at(19, 30),
      action: 'sleep',
    });
  });

  it('keeps counting once the nap is overdue', () => {
    const nap = entry('sleep', at(9), at(10, 12), { nap: true });
    expect(awakeTimerFor([nap], noKid, plain, at(12, 30))?.countdownTo).toBe(at(11, 57));
  });

  it('follows the schedule when it is on: the next planned nap, then bedtime', () => {
    const night = entry('sleep', at(19, 0, -1), at(7), { nap: false });
    const nap1 = entry('sleep', at(9, 5), at(10), { nap: true });
    expect(awakeTimerFor([night, nap1], fourMonths, settings, at(11))).toMatchObject({
      text: `Nap 2 of 3 at ${formatClock(at(12))}`,
      countdownTo: at(12),
    });
    const nap3 = entry('sleep', at(16, 15), at(17), { nap: true });
    expect(awakeTimerFor([night, nap1, nap3], fourMonths, settings, at(17, 30))).toMatchObject({
      text: `Bed at ${formatClock(at(19))}`,
      countdownTo: at(19),
    });
  });

  it('uses the awake window when the schedule has no age to go on', () => {
    const nap = entry('sleep', at(9), at(10), { nap: true });
    expect(awakeTimerFor([nap], noKid, settings, at(10, 30))?.countdownTo).toBe(at(11, 30));
  });

  it('counts a wake-up shortly before the day starts as the morning', () => {
    const night = entry('sleep', at(19, 0, -1), at(6, 30), { nap: false });
    expect(awakeTimerFor([night], noKid, plain, at(7, 15))?.start).toBe(at(6, 30));
  });

  it('is off while asleep, at night, after a night waking, or when switched off', () => {
    const nap = entry('sleep', at(9), at(10), { nap: true });
    expect(awakeTimerFor([nap], noKid, { ...plain, awakeTimer: false }, at(10, 30))).toBeNull();
    expect(
      awakeTimerFor([nap, entry('sleep', at(11), null, { nap: true })], noKid, plain, at(11, 30)),
    ).toBeNull();
    const evening = entry('sleep', at(17), at(18), { nap: true });
    expect(awakeTimerFor([evening], noKid, plain, at(20))).toBeNull();
    const waking = entry('sleep', at(19, 0, -1), at(3), { nap: false });
    expect(awakeTimerFor([waking], noKid, plain, at(7, 30))).toBeNull();
    expect(awakeTimerFor([], noKid, plain, at(10))).toBeNull();
  });

  it('counts the morning from the day start when tracking day sleep only', () => {
    const dayOnly = { ...plain, nightSleep: false };
    const evening = entry('sleep', at(17, 0, -1), at(18, 0, -1), { nap: true });
    expect(awakeTimerFor([evening], noKid, dayOnly, at(7, 30))).toMatchObject({
      start: at(7),
      countdownTo: at(8, 45),
    });
    expect(awakeTimerFor([], noKid, dayOnly, at(7, 30))?.start).toBe(at(7));
    expect(awakeTimerFor([evening], noKid, dayOnly, at(5))).toBeNull();
  });
});

describe('morningTimersFor (#108)', () => {
  // Day window 07:00–19:30; 26 Oct 2026 is a Monday.
  const dayOnly = { ...settings, sleepSchedule: false, awakeWindowMinutes: 105, nightSleep: false };
  const noKid = kid('Micky');
  const evening = entry('sleep', at(17), at(18), { nap: true });

  it('is the awake timer from each coming day start, as it will show then', () => {
    const timers = morningTimersFor([evening], noKid, dayOnly, at(20), 3);
    expect(timers.map((t) => [t.start, t.countdownTo, t.until])).toEqual([
      [at(7, 0, 1), at(8, 45, 1), at(19, 30, 1)],
      [at(7, 0, 2), at(8, 45, 2), at(19, 30, 2)],
      [at(7, 0, 3), at(8, 45, 3), at(19, 30, 3)],
    ]);
    // The same timer the phone computes once the day has started, so it updates in place.
    expect(timers[0]).toEqual(awakeTimerFor([evening], noKid, dayOnly, at(7, 30, 1)));
    // Before today's day start, the first one is today's.
    expect(morningTimersFor([], noKid, dayOnly, at(6))[0]?.start).toBe(at(7));
  });

  it('follows the age schedule for the first nap', () => {
    const fourMonths = kid('Micky', '2026-06-20');
    const [timer] = morningTimersFor([evening], fourMonths, { ...dayOnly, sleepSchedule: true }, at(20));
    expect(timer.start).toBe(at(7, 0, 1));
    expect(timer.text).toMatch(/^Nap 1 of \d at /);
  });

  it('skips days this phone is not on duty', () => {
    const noWednesday = { ...dayOnly, dutyDays: [0, 1, 2, 4, 5, 6] as Weekday[] };
    expect(morningTimersFor([], noKid, noWednesday, at(20), 3).map((t) => t.start)).toEqual([
      at(7, 0, 1),
      at(7, 0, 3),
    ]);
  });

  it('is none with the awake timer off, a tracked night or a running sleep', () => {
    expect(morningTimersFor([evening], noKid, { ...dayOnly, awakeTimer: false }, at(20), 3)).toEqual([]);
    // With the night tracked, stopping the night sleep starts the awake timer.
    expect(morningTimersFor([evening], noKid, { ...dayOnly, nightSleep: true }, at(20), 3)).toEqual([]);
    const running = entry('sleep', at(19, 45), null, { nap: false });
    expect(morningTimersFor([evening, running], noKid, dayOnly, at(20), 3)).toEqual([]);
  });

  it('leaves the name out of what the relay sees', () => {
    const [timer] = morningTimersFor([], noKid, dayOnly, at(20));
    expect(timer.title).toContain('Micky');
    expect(withoutName(timer).title).toBe(`Awake since ${formatClock(at(7, 0, 1))}`);
    expect(JSON.stringify(withoutName(timer))).not.toContain('Micky');
  });
});

const sleepPlanText = (...args: Parameters<typeof sleepPlanFor>) =>
  sleepPlanFor(...args)?.text ?? null;

describe('sleepPlanFor', () => {
  const fourMonths = kid('Micky', '2026-06-20');
  const plain = { ...settings, sleepSchedule: false };

  it('says until when a nap is planned, from the schedule', () => {
    const night = entry('sleep', at(19, 0, -1), at(7), { nap: false });
    const nap = entry('sleep', at(9, 5), null, { nap: true });
    const plan = sleepPlanFor([night, nap], fourMonths, settings, at(9, 30));
    expect(plan?.text).toBe(`Nap until ${formatClock(plan!.endAt)}`);
    // The sleep timer then shows just that, on an iPhone Live Activity too (#110), and its
    // progress bar runs until then.
    const timer = liveTimerFor(nap, 'Micky', plan);
    expect(timer.text).toBe(plan!.text);
    expect(activitySubtitle(timer)).toBe(plan!.text);
    expect(timerProgress(timer)).toEqual({ from: at(9, 5), to: plan!.endAt });
  });

  it('says when a sleep or feed started on a Live Activity when there is no planned end', () => {
    const nap = entry('sleep', at(9, 5), null, { nap: true });
    const started = `Started ${formatClock(at(9, 5))}`;
    expect(activitySubtitle(liveTimerFor(nap, 'Micky', null))).toBe(started);
    const feed = entry('feeding', at(9, 5), null, { type: 'breast_milk', method: 'left' });
    const plan = { text: 'Nap until 10:00', endAt: at(10) };
    expect(activitySubtitle(liveTimerFor(feed, 'Micky', plan))).toBe(started);
  });

  it('says a night lasts until the day starts, also without the schedule', () => {
    const night = entry('sleep', at(20), null, { nap: false });
    expect(sleepPlanText([night], kid('Micky'), plain, at(22))).toBe(
      `Night until ${formatClock(at(7, 0, 1))}`,
    );
    expect(sleepPlanText([night], fourMonths, settings, at(22))).toMatch(/^Night until /);
  });

  it('is empty for a nap without the schedule, or while awake', () => {
    const nap = entry('sleep', at(9, 5), null, { nap: true });
    expect(sleepPlanText([nap], fourMonths, plain, at(9, 30))).toBeNull();
    expect(sleepPlanText([], fourMonths, settings, at(9, 30))).toBeNull();
  });
});

describe('timer look on the lock screen', () => {
  it('gives countdowns and planned sleep a progress bar, a feeding timer none', () => {
    const feed = entry('feeding', at(9), null, { type: 'breast_milk', method: 'left' });
    expect(timerProgress(liveTimerFor(feed, 'Micky'))).toBeNull();
    const nap = entry('sleep', at(9), null, { nap: true });
    expect(timerProgress(liveTimerFor(nap, 'Micky'))).toBeNull();
    const reflux = refluxTimerFor({ feedId: 'f', start: at(9), until: at(9, 30) }, 'Micky');
    expect(timerProgress(reflux)).toEqual({ from: at(9), to: at(9, 30) });
  });

  it('colours reflux like feeding and the awake timer apart from sleep', () => {
    expect(timerPalette('reflux', 'dark')).toEqual(timerPalette('feeding', 'dark'));
    expect(timerPalette('awake', 'light').background).not.toBe(
      timerPalette('sleep', 'light').background,
    );
  });
});
