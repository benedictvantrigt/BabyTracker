import { KIND_LABEL, entryTitle } from '@/domain/entries';
import { isOnDuty } from '@/domain/duty-days';
import { MORNING_SLACK, lastWake, nextDayStart } from '@/domain/night-sleep';
import { scheduleStatus } from '@/domain/sleep-schedule';
import { DAY, MINUTE, atMinuteOfDay, formatClock, isDaytime } from '@/domain/time';
import { Colors } from '@/constants/theme';
import type { RefluxWindow } from '@/domain/reflux';
import type { Child, Entry, Settings } from '@/domain/types';

/**
 * The button on a timer outside the app (#97): Wake on the sleep timer, Sleep on the awake
 * timer, Stop on a feeding timer. The tap runs without opening the app.
 */
export type TimerAction = 'wake' | 'sleep' | 'stopFeeding';

export const TIMER_ACTION_LABEL: Record<TimerAction, string> = {
  wake: 'Wake',
  sleep: 'Sleep',
  stopFeeding: 'Stop',
};

export function isTimerAction(value: unknown): value is TimerAction {
  return typeof value === 'string' && value in TIMER_ACTION_LABEL;
}

/** What a running timer shows outside the app: notification, Live Activity or Live Update. */
export interface LiveTimer {
  id: string;
  /**
   * 'awake' is the time between sleeps, counting down to the next nap or bedtime; 'reflux' the
   * upright time after a feed (#93), counting down.
   */
  kind: 'sleep' | 'feeding' | 'awake' | 'reflux';
  title: string;
  text: string;
  /** When the timer started, in milliseconds since the epoch. */
  start: number;
  /**
   * For a countdown: the time it counts down to. Once that has passed it counts on, so
   * the clock shows how long the nap is overdue.
   */
  countdownTo?: number;
  /**
   * For a sleep timer that counts up: until when the sleep is planned to last. Like
   * `countdownTo`, it is where the progress bar on the lock screen ends.
   */
  plannedEnd?: number;
  /** When the timer goes stale and should disappear even if the app does not run (day end). */
  until?: number;
  /** Its button, if any. */
  action?: TimerAction;
}

/**
 * The line under the title on an iPhone Live Activity: what a countdown counts to, until when
 * a sleep should last (#110), else when the timer started.
 */
export function activitySubtitle(t: LiveTimer): string {
  return t.countdownTo != null || t.plannedEnd != null
    ? t.text
    : `Started ${formatClock(t.start)}`;
}

/** Until when the running sleep should last: the text the timer shows, and that time. */
export interface SleepPlan {
  text: string;
  endAt: number;
}

/**
 * A running timer outside the app. For sleep, `sleepPlan` (from `sleepPlanFor`) says until
 * when the baby should sleep; without it the text says when the timer started.
 */
export function liveTimerFor(
  entry: Entry,
  childName: string,
  sleepPlan?: SleepPlan | null,
): LiveTimer {
  const plan = entry.kind === 'sleep' ? sleepPlan : null;
  return {
    id: entry.id,
    kind: entry.kind === 'sleep' ? 'sleep' : 'feeding',
    title: entry.kind === 'sleep' ? `${childName} is asleep` : entryTitle(entry),
    text: plan
      ? plan.text
      : `${KIND_LABEL[entry.kind]} timer running since ${formatClock(entry.start)}`,
    start: entry.start,
    ...(plan ? { plannedEnd: plan.endAt } : {}),
    action: entry.kind === 'sleep' ? 'wake' : 'stopFeeding',
  };
}

/**
 * Until when the running sleep should last, as the Today screen says it: a nap until its
 * planned end, a night until the day starts. A nap needs the age schedule for its end. Null
 * while awake, or once a nap's planned end has passed (the timer then just counts on).
 */
export function sleepPlanFor(
  entries: Entry[],
  child: Pick<Child, 'birthDate' | 'dueDate'>,
  settings: Settings,
  now: number,
): SleepPlan | null {
  const live = entries.filter((e) => e.deletedAt === null);
  const running = live.find((e) => e.kind === 'sleep' && e.end === null);
  if (!running || running.kind !== 'sleep') return null;
  const schedule = settings.sleepSchedule ? scheduleStatus(live, child, settings, now) : null;
  if (!schedule) {
    // Without the schedule a nap has no planned length; a night lasts until the day start.
    if (running.data.nap) return null;
    const today = atMinuteOfDay(now, settings.dayStartMinute);
    return until('Night', now < today ? today : today + DAY);
  }
  if (schedule.current) {
    const { endAt } = schedule.current;
    if (endAt <= now) return null;
    return until('Nap', endAt);
  }
  if (!running.data.nap) {
    return until('Night', schedule.morningAt);
  }
  return null;
}

function until(what: 'Nap' | 'Night', endAt: number): SleepPlan {
  return { text: `${what} until ${formatClock(endAt)}`, endAt };
}

/**
 * The awake timer: from the end of the last sleep until the next nap, during the day. The
 * nap time comes from the age-based schedule when it is on (the next planned nap, or bedtime
 * after the last one), else from the awake window. Past that time it keeps counting.
 * Null while asleep, at night, after a night waking, or when switched off on this phone.
 * A phone that tracks day sleep only counts the morning from the day start.
 */
export function awakeTimerFor(
  entries: Entry[],
  child: Pick<Child, 'name' | 'birthDate' | 'dueDate'>,
  settings: Settings,
  now: number,
): LiveTimer | null {
  if (!settings.awakeTimer) return null;
  const live = entries.filter((e) => e.deletedAt === null);
  if (live.some((e) => e.kind === 'sleep' && e.end === null)) return null;
  const { dayStartMinute, dayEndMinute } = settings;
  if (!isDaytime(now, dayStartMinute, dayEndMinute)) return null;
  const woke = lastWake(live, settings, now);
  if (woke === null) return null;
  const dayStart = atMinuteOfDay(now, dayStartMinute);
  const dayEnd = atMinuteOfDay(now, dayEndMinute);
  // Woke today, during the day or shortly before it starts (not a night waking).
  if (woke < dayStart - MORNING_SLACK || woke >= dayEnd) return null;

  let target: number;
  let text: string;
  const schedule = settings.sleepSchedule ? scheduleStatus(live, child, settings, now) : null;
  if (schedule) {
    const naps = schedule.plan.naps.length;
    if (schedule.next) {
      target = schedule.next.startAt;
      text = `Nap ${schedule.next.index} of ${naps} at ${formatClock(target)}`;
    } else {
      target = schedule.plan.bedtimeAt;
      text = `Bed at ${formatClock(target)}`;
    }
  } else {
    target = woke + settings.awakeWindowMinutes * MINUTE;
    text = `Nap at ${formatClock(target)}`;
  }

  return {
    id: `awake-${woke}-${target}`,
    kind: 'awake',
    title: `${child.name} awake since ${formatClock(woke)}`,
    text,
    start: woke,
    countdownTo: target,
    until: dayEnd,
    action: 'sleep',
  };
}

/** How many day starts ahead the morning awake timer is set, for days the app is not opened. */
export const MORNING_DAYS = 3;

/**
 * The awake timer as it will show at each of the next `days` day starts (#108), if nothing is
 * logged before then: on a phone that tracks day sleep only, the morning counts from the day
 * start. Left out on a day this phone is not on duty, and when there is no such timer (the
 * awake timer is off here, the night is tracked, or a sleep is running: the wake-up then
 * starts the timer itself). The phone shows it at those times without the app running:
 * Android by an alarm, iPhone by a push from the relay.
 */
export function morningTimersFor(
  entries: Entry[],
  child: Pick<Child, 'name' | 'birthDate' | 'dueDate'>,
  settings: Settings,
  now: number,
  days = 1,
): LiveTimer[] {
  const timers: LiveTimer[] = [];
  let at = nextDayStart(settings, now);
  for (let d = 0; d < days; d++) {
    if (isOnDuty(settings, at)) {
      const timer = awakeTimerFor(entries, child, settings, at);
      if (timer) timers.push(timer);
    }
    // Noon of the next day, then its day start: a daylight saving shift can't skip a day.
    at = atMinuteOfDay(atMinuteOfDay(at, 12 * 60) + DAY, settings.dayStartMinute);
  }
  return timers;
}

/**
 * A morning timer for the relay to start on an iPhone (#108): iOS draws it before the app runs,
 * so it is not end-to-end encrypted and leaves out the baby's name. The app replaces it with
 * the full timer once it runs.
 */
export function withoutName(t: LiveTimer): LiveTimer {
  return { ...t, title: `Awake since ${formatClock(t.start)}` };
}

/** The colour family of a timer outside the app; the reflux timer belongs to feeding. */
function colorKind(kind: LiveTimer['kind']): 'sleep' | 'feeding' | 'awake' {
  return kind === 'reflux' ? 'feeding' : kind;
}

/** Accent color of a timer outside the app: the color of the kind it belongs to. */
export function timerColor(kind: LiveTimer['kind']): string {
  return Colors.light[colorKind(kind)];
}

/**
 * The colours of a Live Activity: a pale tint of the timer's colour in light mode and a deep
 * one in dark mode, instead of the system's black. `track` is the empty part of the progress
 * bar.
 */
export interface TimerPalette {
  background: string;
  title: string;
  accent: string;
  clock: string;
  button: string;
  buttonText: string;
  track: string;
}

type ColorKind = ReturnType<typeof colorKind>;

const PALETTES: Record<ColorKind, Record<'light' | 'dark', TimerPalette>> = {
  sleep: {
    light: {
      background: '#EEEBFF',
      title: '#2B2160',
      accent: '#6E56CF',
      clock: '#4A3AA8',
      button: '#6E56CF',
      buttonText: '#FFFFFF',
      track: '#D9D3FF',
    },
    dark: {
      background: '#2B2160',
      title: '#FFFFFF',
      accent: '#B1A9FF',
      clock: '#E4DFFF',
      button: '#B1A9FF',
      buttonText: '#2B2160',
      track: '#3F3480',
    },
  },
  feeding: {
    light: {
      background: '#FDEAF4',
      title: '#4A1636',
      accent: '#C2348A',
      clock: '#A02672',
      button: '#D6409F',
      buttonText: '#FFFFFF',
      track: '#F7CDE4',
    },
    dark: {
      background: '#4A1636',
      title: '#FFFFFF',
      accent: '#F38CC4',
      clock: '#FFE0F0',
      button: '#F38CC4',
      buttonText: '#4A1636',
      track: '#6A2450',
    },
  },
  awake: {
    light: {
      background: '#FFF2DD',
      title: '#4A2C06',
      accent: '#B26B00',
      clock: '#8F5600',
      button: '#E08A00',
      buttonText: '#FFFFFF',
      track: '#FBDDB0',
    },
    dark: {
      background: '#4A2C06',
      title: '#FFFFFF',
      accent: '#FFC56B',
      clock: '#FFE9C7',
      button: '#FFC56B',
      buttonText: '#4A2C06',
      track: '#6B4410',
    },
  },
};

export function timerPalette(kind: LiveTimer['kind'], scheme: 'light' | 'dark'): TimerPalette {
  return PALETTES[colorKind(kind)][scheme];
}

/**
 * Where the progress bar of a timer runs, or null for none: from its start to the time it
 * counts down to, or to the planned end of a sleep. A feeding timer has no end.
 */
export function timerProgress(t: LiveTimer): { from: number; to: number } | null {
  const to = t.countdownTo ?? t.plannedEnd;
  return to != null && to > t.start ? { from: t.start, to } : null;
}

/** The reflux timer outside the app: counts down the upright time, then goes (#93). */
export function refluxTimerFor(window: RefluxWindow, childName: string): LiveTimer {
  return {
    id: `reflux-${window.feedId}-${window.until}`,
    kind: 'reflux',
    title: `Keep ${childName} upright`,
    text: `Until ${formatClock(window.until)}`,
    start: window.start,
    countdownTo: window.until,
    until: window.until,
  };
}
