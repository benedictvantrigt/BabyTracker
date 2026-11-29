import { planDay, stageFor } from './sleep-schedule';
import { DAY, MINUTE, toIsoDate } from './time';
import type { EntryInput, FeedingMethod, Settings } from './types';

// A made-up week for a four-month-old, for store screenshots and demos. Only the
// acceptance app offers it (Settings, "Fill with demo data"). The days follow the app's own
// schedule for the baby's age, with a few minutes' wobble so they look lived-in, and stop at
// `now`: a sleep that is still going at `now` is left running.

export interface DemoWeek {
  /** Makes the baby four months old (18 weeks). */
  birthDate: string;
  /** Oldest first. */
  entries: EntryInput[];
}

const DAYS = 7;
const AGE_WEEKS = 18;

/** The same wobble on every run for a given day, so tests can rely on it. */
function wobble(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return (min: number, max: number) => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return Math.round(min + (s / 0xffffffff) * (max - min)) * MINUTE;
  };
}

/** Local time `hour:minute` on the day `dayOffset` days from the day of `now`. */
function clock(now: number, dayOffset: number, hour: number, minute = 0): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, hour, minute).getTime();
}

export function demoWeek(now: number, settings: Pick<Settings, 'dayStartMinute'>): DemoWeek {
  const birthDate = toIsoDate(now - AGE_WEEKS * 7 * DAY);
  const stage = stageFor({ birthDate }, { scheduleStage: '' }, now)!.stage;
  const startHour = Math.floor(settings.dayStartMinute / 60);
  const startMinute = settings.dayStartMinute % 60;
  const all: EntryInput[] = [];
  let side: FeedingMethod = 'left';
  const breast = (start: number, length: number, notes?: string): EntryInput => {
    side = side === 'left' ? 'right' : 'left';
    return {
      kind: 'feeding',
      start,
      end: start + length,
      data: { type: 'breast_milk', method: side },
      ...(notes ? { notes } : {}),
    };
  };
  const diaper = (at: number, solid: boolean): EntryInput => ({
    kind: 'diaper',
    start: at,
    end: at,
    data: solid ? { wet: true, solid: true, color: 'yellow' } : { wet: true, solid: false },
  });

  // Day 0 is today; each day runs from the night sleep that ends that morning to bedtime.
  for (let day = 1 - DAYS; day <= 0; day++) {
    const w = wobble(day + 100);
    const plan = planDay(stage, settings, clock(now, day, 12));
    const wake = clock(now, day, startHour, startMinute) + w(-10, 15);
    const bedtimeBefore = planDay(stage, settings, clock(now, day - 1, 12)).bedtimeAt + w(0, 20);
    all.push({ kind: 'sleep', start: bedtimeBefore, end: wake, data: { nap: false } });
    // Two night feeds: late evening and early morning.
    all.push(breast(clock(now, day - 1, 22, 40) + w(0, 30), w(10, 16)));
    all.push(breast(clock(now, day, 3, 20) + w(0, 40), w(9, 14)));

    all.push(breast(wake + w(3, 10), w(12, 18)));
    all.push(diaper(wake + w(25, 35), day % 2 === 0));
    plan.naps.forEach((slot, i) => {
      const start = slot.startAt + w(0, 10);
      const end = Math.max(start + 20 * MINUTE, slot.endAt - w(0, 20));
      all.push({ kind: 'sleep', start, end, data: { nap: true } });
      // A feed after every nap, and a diaper after it.
      const feed = end + w(5, 12);
      const note = day === -2 && i === 0 ? 'Very sleepy, fell asleep at the breast' : undefined;
      all.push(breast(feed, w(11, 17), note));
      all.push(diaper(feed + w(20, 30), i === 1 && day % 3 !== 0));
      if (i === 0) {
        const tummy = feed + w(35, 45);
        all.push({ kind: 'tummy', start: tummy, end: tummy + w(8, 12), data: {} });
      }
    });
    // A bottle of expressed milk before bed.
    const bottle = plan.bedtimeAt - w(30, 40);
    all.push({
      kind: 'feeding',
      start: bottle,
      end: bottle + w(10, 14),
      data: { type: 'breast_milk', method: 'bottle', amount: 150 },
    });
    if (day === -3) {
      const weighed = clock(now, day, 11, 10);
      all.push({
        kind: 'growth',
        start: weighed,
        end: weighed,
        data: { weightGrams: 6450, lengthCm: 63.5, headCm: 41 },
        notes: 'Check-up at the clinic',
      });
    }
  }

  // Up to now: what has not started yet is left out; a sleep still going keeps running.
  const entries: EntryInput[] = [];
  for (const e of all.sort((a, b) => a.start - b.start)) {
    if (e.start > now - MINUTE) continue;
    if (e.end !== null && e.end > now) {
      if (e.kind === 'sleep') entries.push({ ...e, end: null });
      continue;
    }
    entries.push(e);
  }
  return { birthDate, entries };
}
