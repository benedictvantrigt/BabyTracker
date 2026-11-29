/// <reference types="jest" />
import { demoWeek } from '../demo-week';
import { validateEntry } from '../entries';
import { stageFor } from '../sleep-schedule';
import { sleepPlanFor } from '../../notifications/live-timer-content';
import { DAY } from '../time';
import type { Entry } from '../types';

import { at, entry, settings } from './fixtures';

const toEntries = (now: number) =>
  demoWeek(now, settings).entries.map((e) => entry(e.kind, e.start, e.end, e.data as never));

describe('demoWeek', () => {
  it('fills a week for a four-month-old that the app accepts', () => {
    const now = at(12, 40);
    const week = demoWeek(now, settings);
    expect(stageFor({ birthDate: week.birthDate }, settings, now)?.stage.id).toBe('m4');
    expect(week.entries.length).toBeGreaterThan(80);
    expect(week.entries[0].start).toBeGreaterThan(now - 8 * DAY);
    for (const e of week.entries) expect(validateEntry(e, now)).toBeNull();
    // Oldest first.
    const starts = week.entries.map((e) => e.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it('never overlaps two sleeps', () => {
    const sleeps = toEntries(at(12, 40))
      .filter((e) => e.kind === 'sleep')
      .sort((a, b) => a.start - b.start);
    for (let i = 1; i < sleeps.length; i++) {
      expect(sleeps[i].start).toBeGreaterThanOrEqual(sleeps[i - 1].end!);
    }
  });

  it('leaves the midday nap running at lunchtime, with a planned end', () => {
    const now = at(12, 40);
    const entries: Entry[] = toEntries(now);
    const running = entries.filter((e) => e.end === null);
    expect(running).toHaveLength(1);
    expect(running[0]).toMatchObject({ kind: 'sleep', data: { nap: true } });
    const child = { birthDate: demoWeek(now, settings).birthDate, dueDate: null };
    const plan = sleepPlanFor(entries, child, settings, now);
    expect(plan?.text).toMatch(/^Nap until /);
  });

  it('gives the same week on every run', () => {
    expect(demoWeek(at(12, 40), settings)).toEqual(demoWeek(at(12, 40), settings));
  });
});
