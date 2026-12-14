import type { Repo } from '@/db/repo';
import { DAY } from '@/domain/time';
import { MORNING_DAYS, morningTimersFor, withoutName } from '@/notifications/live-timer-content';
import { activityPropsJson } from '@/notifications/live-timers';
import { liveStartToken } from '@/notifications/live-start';

import type { SyncEngine } from './engine';

/** What this phone last handed the relay, so the same list goes out once. */
let published: string | null = null;

/** The morning timers as the relay takes them: when, until when, and the Live Activity props. */
export async function morningsFor(repo: Repo, now: number) {
  const [settings, children] = await Promise.all([repo.getSettings(), repo.listChildren()]);
  const child = children.find((c) => c.id === settings.activeChildId) ?? children[0];
  if (!child) return [];
  const entries = await repo.listEntries(child.id, now - 2 * DAY);
  return morningTimersFor(entries, child, settings, now, MORNING_DAYS).flatMap((t) => {
    const props = activityPropsJson(withoutName(t));
    return props && t.until != null ? [{ at: t.start, until: t.until, props }] : [];
  });
}

/**
 * iPhone: hands the relay the awake timer for the coming day starts (#108). iOS lets only a
 * push start a Live Activity while the app is not running, so the relay starts it at the day
 * start by this phone's push-to-start token. Nothing to do on Android (an alarm there) or
 * without a token (Live Activities off, iOS before 17.2). Sent only when the list changed.
 */
export async function publishMornings(repo: Repo, engine: SyncEngine, now = Date.now()) {
  if (!liveStartToken()) return;
  const mornings = await morningsFor(repo, now);
  const key = JSON.stringify([engine.client.familyId, engine.client.deviceId, mornings]);
  if (key === published) return;
  try {
    await engine.client.setMornings(mornings);
    published = key;
  } catch {
    // Offline, or a relay from before #108: the next sync tries again.
  }
}
