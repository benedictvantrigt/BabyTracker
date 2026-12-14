/**
 * The morning awake timer (#108): at the day start an iPhone should show "awake since 07:00",
 * counting down to the first nap, without the app being opened. iOS lets only a push start a
 * Live Activity from the background, so each iPhone hands the relay the timers for its coming
 * day starts, and the relay's alarm starts them by push-to-start at those times.
 *
 * Like the partner timers of #98, the content is not end-to-end encrypted: iOS draws it before
 * the app runs. The phone leaves the baby's name out; what remains (the day start, the first
 * nap's time) is what the relay already sees as reminder times. The app replaces it with the
 * full timer once it runs.
 */

/** One morning timer: when to start it, until when it is current, and its props as JSON. */
export interface MorningTimer {
  /** The day start, in milliseconds since the epoch. */
  at: number;
  /** The day end: the timer is out of date after it. */
  until: number;
  /** TimerActivityProps (mobile/src/notifications/live-timers.ios.tsx) as JSON. */
  props: string;
}

/** The phone sends the next few day starts, so a day without opening the app still has one. */
export const MAX_MORNINGS = 7;
const MAX_AHEAD_MS = 8 * 24 * 60 * 60_000;
const MAX_PROPS_BYTES = 2048;
/** A morning timer that could not go out this long after its time is dropped, not sent late. */
export const MORNING_LATE_MS = 30 * 60_000;

const TEXT_PROPS = new Set(['title', 'subtitle', 'icon', 'action', 'actionLabel']);
const NUMBER_PROPS = new Set(['start', 'progressFrom', 'progressTo']);
const PALETTE_PROPS = new Set(['light', 'dark']);

function validProps(props: unknown): props is string {
  if (typeof props !== 'string' || props.length > MAX_PROPS_BYTES) return false;
  let value: unknown;
  try {
    value = JSON.parse(props);
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  for (const [key, v] of Object.entries(value)) {
    if (TEXT_PROPS.has(key)) {
      if (typeof v !== 'string' || v.length > 80) return false;
    } else if (NUMBER_PROPS.has(key)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    } else if (PALETTE_PROPS.has(key)) {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
      if (!Object.values(v).every((c) => typeof c === 'string' && /^#[0-9A-Fa-f]{6}$/.test(c))) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * The morning timers a phone sent, the past ones left out; null when the list is unusable.
 * An empty list clears them (the awake timer switched off, or not on duty).
 */
export function parseMornings(value: unknown, now: number): MorningTimer[] | null {
  if (!Array.isArray(value) || value.length > MAX_MORNINGS) return null;
  const out: MorningTimer[] = [];
  for (const m of value) {
    if (typeof m !== 'object' || m === null) return null;
    const { at, until, props } = m as Record<string, unknown>;
    if (typeof at !== 'number' || !Number.isInteger(at) || at > now + MAX_AHEAD_MS) return null;
    if (typeof until !== 'number' || !Number.isInteger(until) || until <= at) return null;
    if (!validProps(props)) return null;
    if (at > now) out.push({ at, until, props });
  }
  const times = new Set(out.map((m) => m.at));
  if (times.size !== out.length) return null;
  return out.sort((a, b) => a.at - b.at);
}

/** Whether a due morning timer still goes out at `now`, or is too late for it. */
export function morningStillCurrent(m: Pick<MorningTimer, 'at' | 'until'>, now: number): boolean {
  return now < m.until && now - m.at < MORNING_LATE_MS;
}
