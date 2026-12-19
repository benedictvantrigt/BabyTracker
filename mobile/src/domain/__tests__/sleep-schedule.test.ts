/// <reference types="jest" />
import { computeReminders } from '../reminders';
import type { CustomSchedule } from '../types';
import {
  SCHEDULE_STAGES,
  addNap,
  copyStage,
  customScheduleProblems,
  customStage,
  fromClockMinute,
  latestNapEndOf,
  newerAgeStage,
  normalizeCustomSchedule,
  removeNap,
  scheduleDayEnd,
  setNapTime,
  toClockMinute,
  isNewStage,
  planDay,
  scheduleStatus,
  slotLabel,
  stageFor,
  totalSleepTarget,
} from '../sleep-schedule';
import { HOUR, MINUTE } from '../time';

import { at, entry, kid, settings } from './fixtures';

// at() is 26 Oct 2026; a baby born 20 Jun 2026 is 4 months old then.
const fourMonths = kid('Micky', '2026-06-20');
const tenMonths = kid('Micky', '2025-12-20');

const night = entry('sleep', at(19, 0, -1), at(7), { nap: false });
const nap = (h: number, m: number, endH: number | null, endM = 0) =>
  entry('sleep', at(h, m), endH === null ? null : at(endH, endM), { nap: true });

describe('stageFor', () => {
  it('picks the stage for the age', () => {
    expect(stageFor(kid('M', '2026-10-01'), settings, at(12))?.stage.id).toBe('w3');
    expect(stageFor(fourMonths, settings, at(12))?.stage.id).toBe('m4');
    expect(stageFor(tenMonths, settings, at(12))?.stage.id).toBe('m8');
    expect(stageFor(kid('M', '2020-01-01'), settings, at(12))?.stage.id).toBe('y3');
  });

  it('moves to the 4-month stage at 16 weeks', () => {
    expect(stageFor(kid('M', '2026-07-06'), settings, at(12))?.stage.id).toBe('m4');
    expect(stageFor(kid('M', '2026-07-07'), settings, at(12))?.stage.id).toBe('w12');
  });

  it('counts from the due date for a baby born early', () => {
    const early = kid('M', '2026-09-01', '2026-10-01');
    expect(stageFor(early, settings, at(12))?.stage.id).toBe('w3');
    // Before the due date: the newborn stage.
    expect(stageFor(kid('M', '2026-10-20', '2026-11-20'), settings, at(12))?.stage.id).toBe('w0');
  });

  it('uses a stage picked by hand, and has none without age or pick', () => {
    const picked = stageFor(fourMonths, { scheduleStage: 'm7' }, at(12));
    expect(picked).toMatchObject({ manual: true, since: null });
    expect(picked?.stage.id).toBe('m7');
    expect(stageFor(kid('M'), settings, at(12))).toBeNull();
    expect(stageFor(kid('M'), { scheduleStage: 'm6' }, at(12))?.stage.id).toBe('m6');
  });

  it('has stages in age order with naps inside the day', () => {
    for (const s of SCHEDULE_STAGES) {
      for (const n of s.naps) {
        expect(n.end).toBeGreaterThan(n.start);
        expect(n.end).toBeLessThanOrEqual(17 * 60);
      }
      expect(s.bedtime).toBeGreaterThanOrEqual(18 * 60);
    }
  });
});

describe('planDay', () => {
  it('places the stage on the day and shifts it with the day start', () => {
    const stage = SCHEDULE_STAGES.find((s) => s.id === 'm4')!;
    const plan = planDay(stage, settings, at(12));
    expect(plan.naps.map((n) => [n.startAt, n.endAt])).toEqual([
      [at(9), at(10)],
      [at(12), at(14)],
      [at(16, 15), at(17)],
    ]);
    expect(plan.bedtimeAt).toBe(at(19));
    const later = planDay(stage, { dayStartMinute: 7 * 60 + 30 }, at(12));
    expect(later.naps[0].startAt).toBe(at(9, 30));
    expect(later.bedtimeAt).toBe(at(19, 30));
  });
});

describe('scheduleStatus', () => {
  it('tracks slept naps, the next nap and day sleep', () => {
    const entries = [night, nap(9, 5, 10)];
    const status = scheduleStatus(entries, fourMonths, settings, at(11))!;
    expect(status.slots.map((s) => s.status)).toEqual(['done', 'upcoming', 'upcoming']);
    expect(status.next).toMatchObject({ index: 2, startAt: at(12), endAt: at(14) });
    expect(status.current).toBeNull();
    expect(status.daySleptMs).toBe(55 * MINUTE);
    expect(status.advice).toBeNull();
  });

  it('adds the night that ended this morning to the day total', () => {
    // Night from 19:00 with a wake-up 02:00–02:30, then a nap 09:05–10:00.
    const entries = [
      entry('sleep', at(19, 0, -1), at(2), { nap: false }),
      entry('sleep', at(2, 30), at(7), { nap: false }),
      nap(9, 5, 10),
      // The previous day's nap and an afternoon nap two days ago do not count.
      entry('sleep', at(12, 0, -1), at(14, 0, -1), { nap: true }),
    ];
    const status = scheduleStatus(entries, fourMonths, settings, at(11))!;
    expect(status.nightSleptMs).toBe(11.5 * HOUR);
    expect(status.daySleptMs).toBe(55 * MINUTE);
    expect(status.totalSleptMs).toBe(11.5 * HOUR + 55 * MINUTE);
  });

  it('counts a running night up to now, and tonight toward tomorrow', () => {
    const running = entry('sleep', at(19, 0, -1), null, { nap: false });
    const status = scheduleStatus([running], fourMonths, settings, at(5))!;
    expect(status.nightSleptMs).toBe(10 * HOUR);
    expect(status.totalSleptMs).toBe(10 * HOUR);
    const tonight = entry('sleep', at(19), null, { nap: false });
    const evening = scheduleStatus([night, nap(9, 0, 10), tonight], fourMonths, settings, at(21))!;
    expect(evening.totalSleptMs).toBe(13 * HOUR);
  });

  it('counts sleep after the latest nap end as day sleep when it ends by bedtime', () => {
    // 4 months: latest nap end 17:00, bedtime 19:00. A short nap, then an extra hour.
    const late = [night, nap(16, 15, 16, 22), nap(17, 5, 18, 5)];
    const status = scheduleStatus(late, fourMonths, settings, at(18, 30))!;
    expect(status.daySleptMs).toBe(67 * MINUTE);
    expect(status.totalSleptMs).toBe(12 * HOUR + 67 * MINUTE);
    // Running on to after 19:30, it is the night and counts toward tomorrow.
    const into = scheduleStatus([night, nap(18, 0, null)], fourMonths, settings, at(20))!;
    expect(into.daySleptMs).toBe(0);
    // Next morning the evening nap is not part of last night.
    const yesterday = [
      entry('sleep', at(17, 5, -1), at(18, 5, -1), { nap: true }),
      entry('sleep', at(19, 0, -1), at(7), { nap: false }),
    ];
    expect(scheduleStatus(yesterday, fourMonths, settings, at(8))!.nightSleptMs).toBe(12 * HOUR);
  });

  it('gives the target for the whole day', () => {
    const m4 = SCHEDULE_STAGES.find((s) => s.id === 'm4')!;
    expect(totalSleepTarget(m4)).toEqual([16 * 60, 16 * 60]);
    expect(totalSleepTarget(SCHEDULE_STAGES[0])).toEqual([330 + 780, 450 + 780]);
  });

  it('gives the planned end of a running nap', () => {
    const status = scheduleStatus([night, nap(12, 5, null)], fourMonths, settings, at(12, 30))!;
    expect(status.current).toMatchObject({ endAt: at(14), startedAt: at(12, 5) });
    expect(status.current?.slot?.index).toBe(2);
    expect(status.slots[1].status).toBe('sleeping');
    expect(status.next).toBeNull();
  });

  it('caps an unplanned nap at 2.5 hours and at 17:00', () => {
    const status = scheduleStatus([night, nap(10, 30, null)], fourMonths, settings, at(10, 40))!;
    expect(status.current).toMatchObject({ slot: null, endAt: at(13) });
    const late = scheduleStatus([night, nap(16, 50, null)], fourMonths, settings, at(17, 20))!;
    expect(late.advice).toEqual({ kind: 'wake-overdue', since: at(17) });
  });

  it('treats sleep from 17:00 as the night, also when logged as a nap', () => {
    const evening = scheduleStatus([night, nap(18, 40, null)], fourMonths, settings, at(19))!;
    expect(evening.current).toBeNull();
    expect(evening.advice).toBeNull();
    expect(evening.morningAt).toBe(at(7, 0, 1));
    expect(computeReminders([night, nap(18, 40, null)], settings, fourMonths, at(19))).toEqual([]);
    const early = scheduleStatus([], fourMonths, settings, at(5))!;
    expect(early.morningAt).toBe(at(7));
  });

  it('advises resettling after waking early from a planned nap', () => {
    const status = scheduleStatus([night, nap(12, 0, 12, 40)], fourMonths, settings, at(12, 45))!;
    expect(status.advice).toEqual({ kind: 'resettle', until: at(14) });
  });

  it('advises a catch-up nap after a missed or short midday nap', () => {
    const short = scheduleStatus([night, nap(12, 30, 13)], tenMonths, settings, at(15))!;
    expect(short.slots[1].status).toBe('short');
    expect(short.advice).toEqual({ kind: 'catch-up', from: at(16), to: at(17) });

    expect(slotLabel(short.slots[1])).toBe('30m of 2h 00m');

    const missed = scheduleStatus([night, nap(9, 15, 10)], tenMonths, settings, at(14, 45))!;
    expect(missed.slots[1].status).toBe('missed');
    expect(slotLabel(missed.slots[1])).toBe('missed');
    expect(missed.advice).toEqual({ kind: 'catch-up', from: at(16), to: at(17) });

    expect(scheduleStatus([night], tenMonths, settings, at(17, 30))!.advice).toBeNull();
  });

  it('gives no catch-up advice while a planned nap is left, or nothing is logged today', () => {
    // Three naps: the late-afternoon nap is the catch-up.
    const threeNaps = scheduleStatus([night, nap(9, 0, 10)], fourMonths, settings, at(14, 30))!;
    expect(threeNaps.slots[1].status).toBe('missed');
    expect(threeNaps.advice).toBeNull();
    expect(scheduleStatus([], tenMonths, settings, at(15))!.advice).toBeNull();
  });

  it('flags a nap running past its planned end', () => {
    const status = scheduleStatus([night, nap(12, 0, null)], fourMonths, settings, at(14, 10))!;
    expect(status.advice).toEqual({ kind: 'wake-overdue', since: at(14) });
  });
});

describe('schedule reminders', () => {
  it('reminds before the next nap and bedtime while awake', () => {
    const reminders = computeReminders([night, nap(9, 0, 10)], settings, fourMonths, at(11));
    expect(reminders).toEqual([
      expect.objectContaining({ id: 'nap', fireAt: at(11, 45), alarm: false }),
      expect.objectContaining({ id: 'bed', fireAt: at(18, 45) }),
    ]);
    expect(reminders[0].body).toBe('Nap 2 of 3: in bed 12:00–14:00.');
  });

  it('reminds at the planned end of a running nap only', () => {
    const reminders = computeReminders([night, nap(12, 0, null)], settings, fourMonths, at(12, 30));
    expect(reminders).toEqual([expect.objectContaining({ id: 'wake', fireAt: at(14) })]);
  });

  it('after bedtime, reminds about the next morning', () => {
    const reminders = computeReminders([night], settings, fourMonths, at(20));
    expect(reminders).toEqual([expect.objectContaining({ id: 'nap', fireAt: at(8, 45, 1) })]);
  });

  it('honours the lead time and the nap reminder switch', () => {
    const lead = computeReminders([night], { ...settings, napLeadMinutes: 30 }, fourMonths, at(8));
    expect(lead[0].fireAt).toBe(at(8, 30));
    expect(
      computeReminders([night], { ...settings, napReminders: false }, fourMonths, at(8)),
    ).toEqual([]);
  });

  it('falls back to the awake window with the schedule off or no age', () => {
    const entries = [nap(10, 0, 11)];
    const off = computeReminders(
      entries,
      { ...settings, sleepSchedule: false },
      fourMonths,
      at(11),
    );
    expect(off).toEqual([expect.objectContaining({ id: 'nap', fireAt: at(12, 30) })]);
    const noAge = computeReminders(entries, settings, kid('M'), at(11));
    expect(noAge).toEqual([expect.objectContaining({ id: 'nap', fireAt: at(12, 30) })]);
  });
});

describe('isNewStage', () => {
  it('flags an age-based stage for its first days only', () => {
    const born = kid('M', '2026-07-06'); // 16 weeks on 26 Oct
    const stage = stageFor(born, settings, at(12))!;
    expect(stage.stage.id).toBe('m4');
    expect(isNewStage(stage, at(12))).toBe(true);
    expect(isNewStage(stage, at(12) + 3 * 24 * HOUR)).toBe(false);
    expect(isNewStage(stageFor(born, { scheduleStage: 'm4' }, at(12))!, at(12))).toBe(false);
  });
});

describe('own schedule (#126)', () => {
  const m4 = SCHEDULE_STAGES.find((s) => s.id === 'm4')!;
  const own = (custom: CustomSchedule) => ({
    ...settings,
    useCustomSchedule: true,
    customSchedule: custom,
  });
  const twoNaps: CustomSchedule = {
    naps: [
      { start: 9 * 60 + 30, end: 10 * 60 + 30 },
      { start: 13 * 60, end: 15 * 60 },
    ],
    bedtime: 19 * 60 + 30,
    ageStage: 'm4',
  };

  it('starts as a copy of a stage, with targets from its times', () => {
    const copy = copyStage(m4, 'm4');
    expect(copy).toEqual({ naps: m4.naps, bedtime: m4.bedtime, ageStage: 'm4' });
    expect(copy.naps).not.toBe(m4.naps);
    const stage = customStage(copy);
    // From the times (1h + 2h + 45m), not the guide's figure for the stage.
    expect(stage.daySleep).toEqual([225, 225]);
    expect(stage.nightSleepHours).toBe(12);
    expect(customStage(twoNaps)).toMatchObject({ daySleep: [180, 180], nightSleepHours: 11.5 });
    expect(totalSleepTarget(customStage(twoNaps))).toEqual([870, 870]);
  });

  it('is used when switched on, also without an age', () => {
    const info = stageFor(fourMonths, own(twoNaps), at(12))!;
    expect(info).toMatchObject({ manual: true, custom: true, since: null });
    expect(info.stage.id).toBe('custom');
    expect(stageFor(kid('M'), own(twoNaps), at(12))?.stage.naps).toHaveLength(2);
    // Switched off, or missing: the age schedule.
    expect(
      stageFor(fourMonths, { ...own(twoNaps), useCustomSchedule: false }, at(12))?.stage.id,
    ).toBe('m4');
    expect(stageFor(fourMonths, { ...settings, useCustomSchedule: true }, at(12))?.stage.id).toBe(
      'm4',
    );
    expect(isNewStage(info, at(12))).toBe(false);
  });

  it('plans the day, nap reminders and bedtime from it, shifted by the day start', () => {
    const status = scheduleStatus([night], fourMonths, own(twoNaps), at(8))!;
    expect(status.next).toMatchObject({ index: 1, startAt: at(9, 30), endAt: at(10, 30) });
    expect(status.plan.bedtimeAt).toBe(at(19, 30));
    const reminders = computeReminders([night], own(twoNaps), fourMonths, at(8));
    expect(reminders.map((r) => [r.id, r.fireAt])).toEqual([
      ['nap', at(9, 15)],
      ['bed', at(19, 15)],
    ]);
    expect(reminders[0].body).toBe('Nap 1 of 2: in bed 09:30–10:30.');
    const later = scheduleStatus(
      [night],
      fourMonths,
      { ...own(twoNaps), dayStartMinute: 8 * 60 },
      at(8),
    )!;
    expect(later.next?.startAt).toBe(at(10, 30));
  });

  it('counts a planned nap after 17:00 as a nap, not the night', () => {
    const late: CustomSchedule = {
      naps: [{ start: 17 * 60 + 15, end: 18 * 60 }],
      bedtime: 20 * 60,
      ageStage: '',
    };
    expect(latestNapEndOf(customStage(late))).toBe(18 * 60);
    expect(latestNapEndOf(m4)).toBe(17 * 60);
    const status = scheduleStatus([nap(17, 15, 18)], fourMonths, own(late), at(18, 30))!;
    expect(status.slots[0]).toMatchObject({ status: 'done', sleptMs: 45 * MINUTE });
    const running = scheduleStatus([nap(17, 20, null)], fourMonths, own(late), at(17, 30))!;
    expect(running.current).toMatchObject({ endAt: at(18) });
  });

  it('edits nap times, keeping naps in order and at least 15 minutes long', () => {
    const later = setNapTime(twoNaps, 0, 'start', 14 * 60);
    expect(later.naps).toEqual([
      { start: 13 * 60, end: 15 * 60 },
      { start: 14 * 60, end: 14 * 60 + 15 },
    ]);
    expect(setNapTime(twoNaps, 1, 'end', 12 * 60).naps[1]).toEqual({
      start: 11 * 60 + 45,
      end: 12 * 60,
    });
    expect(customScheduleProblems(later)).toEqual(['Nap 2 starts before nap 1 ends.']);
    expect(customScheduleProblems({ ...twoNaps, bedtime: 14 * 60 })).toEqual([
      'Nap 2 ends after bedtime.',
    ]);
    expect(customScheduleProblems(twoNaps)).toEqual([]);
  });

  it('adds and removes naps, up to five', () => {
    const three = addNap(twoNaps);
    expect(three.naps[2]).toEqual({ start: 16 * 60 + 30, end: 17 * 60 + 30 });
    expect(addNap({ ...twoNaps, naps: [] }).naps).toEqual([{ start: 9 * 60, end: 10 * 60 }]);
    let five = twoNaps;
    for (let i = 0; i < 5; i++) five = addNap(five);
    expect(five.naps).toHaveLength(5);
    expect(removeNap(twoNaps, 0).naps).toEqual([twoNaps.naps[1]]);
  });

  it('converts between clock times and schedule times', () => {
    const s = { dayStartMinute: 7 * 60 + 30 };
    expect(toClockMinute(s, 9 * 60)).toBe(9 * 60 + 30);
    expect(fromClockMinute(s, 9 * 60 + 30)).toBe(9 * 60);
    // A clock time before the day start is late in the evening, after midnight.
    expect(fromClockMinute(s, 30)).toBe(24 * 60);
    expect(toClockMinute(s, 24 * 60)).toBe(30);
  });

  it('cleans up a stored or synced schedule', () => {
    expect(normalizeCustomSchedule(null)).toBeNull();
    expect(normalizeCustomSchedule({ naps: 'x', bedtime: 1 })).toBeNull();
    expect(
      normalizeCustomSchedule({
        naps: [{ start: 800, end: 900 }, { start: 600, end: 650 }, { start: 5, end: 1 }, null],
        bedtime: 1140,
      }),
    ).toEqual({
      naps: [
        { start: 600, end: 650 },
        { start: 800, end: 900 },
      ],
      bedtime: 1140,
      ageStage: '',
    });
  });

  it('points out a newer age stage than the one it was made for', () => {
    expect(newerAgeStage(twoNaps, fourMonths, at(12))).toBeNull();
    expect(newerAgeStage({ ...twoNaps, ageStage: 'w12' }, fourMonths, at(12))?.id).toBe('m4');
    expect(newerAgeStage({ ...twoNaps, ageStage: '' }, fourMonths, at(12))).toBeNull();
    expect(newerAgeStage({ ...twoNaps, ageStage: 'w12' }, kid('M'), at(12))).toBeNull();
  });
});

describe('scheduleDayEnd (#136)', () => {
  it("ends the day at the age schedule's bedtime, shifted with the day start", () => {
    // The 4-month stage goes to bed at 19:00 for a day that starts at 07:00.
    expect(scheduleDayEnd(settings, fourMonths, at(12))).toBe(19 * 60);
    expect(scheduleDayEnd({ ...settings, dayStartMinute: 7 * 60 + 30 }, fourMonths, at(12))).toBe(
      19 * 60 + 30,
    );
  });

  it("follows the own schedule's bedtime", () => {
    const customSchedule: CustomSchedule = {
      naps: [{ start: 9 * 60, end: 10 * 60 }],
      bedtime: 18 * 60 + 45,
      ageStage: '',
    };
    expect(
      scheduleDayEnd({ ...settings, useCustomSchedule: true, customSchedule }, fourMonths, at(12)),
    ).toBe(18 * 60 + 45);
  });

  it('leaves the day end to "Day ends" without a schedule', () => {
    expect(scheduleDayEnd({ ...settings, sleepSchedule: false }, fourMonths, at(12))).toBeNull();
    expect(scheduleDayEnd(settings, null, at(12))).toBeNull();
    expect(scheduleDayEnd(settings, kid('M', null), at(12))).toBeNull();
    const sleepOff = {
      ...settings.dashboardLayout,
      off: ['sleep'],
    } as typeof settings.dashboardLayout;
    expect(
      scheduleDayEnd({ ...settings, dashboardLayout: sleepOff }, fourMonths, at(12)),
    ).toBeNull();
  });
});
