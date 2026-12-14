import type { LiveTimer } from './live-timer-content';

/**
 * Shows each running timer as a live, self-updating timer outside the app and removes the rest.
 * Returns false when the platform cannot, so the caller shows plain notifications instead.
 * Platform versions: `live-timers.android.ts`, `live-timers.ios.tsx`. This file is `.tsx` on
 * purpose: Metro tries every platform for `.ts` before any for `.tsx`, so a `live-timers.ts`
 * here was picked over `live-timers.ios.tsx` and iPhones never started a Live Activity (#49).
 */
export async function syncLiveTimers(_timers: LiveTimer[], _channelId: string): Promise<boolean> {
  return false;
}

/**
 * Posts these timers at their start with the app closed (#108). Android only
 * (`live-timers.android.ts`); an iPhone gets its morning timer by a push from the relay.
 */
export async function scheduleLiveTimers(_timers: LiveTimer[], _channelId: string): Promise<void> {}

/**
 * A timer as the props of an iPhone Live Activity, as JSON: for the relay to start it by push
 * (#108). iPhone only (`live-timers.ios.tsx`); null elsewhere.
 */
export function activityPropsJson(_t: LiveTimer): string | null {
  return null;
}

/**
 * Why the last attempt to show live timers failed, as the system said it; null when it worked
 * or was not tried. Shown in Settings, so a refusal can be seen and fixed (#49).
 */
export function liveTimerProblem(): string | null {
  return null;
}

export function subscribeLiveTimerProblem(_listener: () => void): () => void {
  return () => {};
}
