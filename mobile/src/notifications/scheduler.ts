import * as Notifications from 'expo-notifications';
import { AndroidAudioContentType, AndroidAudioUsage, AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

import { LIVE_TIMER_KINDS } from '@/domain/entries';
import type { Reminder } from '@/domain/reminders';
import type { Entry } from '@/domain/types';

import { liveTimerFor, type LiveTimer, type SleepPlan } from './live-timer-content';
import { scheduleLiveTimers, syncLiveTimers } from './live-timers';

const CHANNEL_REMINDERS = 'reminders';
const CHANNEL_ALARMS = 'alarms';
/**
 * Default importance, so a running timer has an icon in the status bar (a low-importance
 * channel files it under "Silent" without one); no sound or vibration. A channel's
 * importance cannot be raised after it is created, hence a new id; 'timers' was the old one.
 */
const CHANNEL_TIMERS = 'live-timers';
const OLD_CHANNEL_TIMERS = 'timers';

const REMINDER_PREFIX = 'reminder-';
const TIMER_PREFIX = 'timer-';

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    // Timer notifications mirror what is already on screen; don't pop them up.
    const isTimer = notification.request.identifier.startsWith(TIMER_PREFIX);
    return {
      shouldShowBanner: !isTimer,
      shouldShowList: true,
      shouldPlaySound: !isTimer,
      shouldSetBadge: false,
    };
  },
});

export async function setupNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL_REMINDERS, {
    name: 'Reminders',
    description: 'Nap and daytime feeding reminders',
    importance: AndroidImportance.HIGH,
  });
  await Notifications.setNotificationChannelAsync(CHANNEL_ALARMS, {
    name: 'Night feeding alarm',
    description: 'Wakes you when a night feed is due',
    importance: AndroidImportance.MAX,
    vibrationPattern: [0, 600, 400, 600, 400, 600],
    bypassDnd: true,
    audioAttributes: {
      usage: AndroidAudioUsage.ALARM,
      contentType: AndroidAudioContentType.SONIFICATION,
    },
  });
  await Notifications.setNotificationChannelAsync(CHANNEL_TIMERS, {
    name: 'Running timers',
    description: 'Running sleep and feeding timers, and the time awake until the next nap',
    importance: AndroidImportance.DEFAULT,
    sound: null,
    enableVibrate: false,
    showBadge: false,
  });
  await Notifications.deleteNotificationChannelAsync(OLD_CHANNEL_TIMERS);
}

export interface PermissionState {
  notifications: boolean;
  /** Android 12+: exact alarms need a user-granted permission (denied by default on Android 14+). */
  exactAlarms: boolean;
}

export async function getPermissionState(): Promise<PermissionState> {
  const notifications = (await Notifications.getPermissionsAsync()).granted;
  let exactAlarms = true;
  if (Platform.OS === 'android') {
    exactAlarms = (await Notifications.getExactAlarmPermissionsAsync()).granted;
  }
  return { notifications, exactAlarms };
}

export async function requestNotificationPermission(): Promise<boolean> {
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Opens the system screen for "Alarms & reminders"; resolves when the user returns. */
export async function requestExactAlarmPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  return (await Notifications.requestExactAlarmPermissionsAsync()).granted;
}

/**
 * The morning awake timers (#108), shown at their day start with the app closed. Android posts
 * them by an alarm; an iPhone gets them by a push from the relay (sync/mornings.ts).
 */
export async function scheduleMorningTimers(timers: LiveTimer[]): Promise<void> {
  await scheduleLiveTimers(timers, CHANNEL_TIMERS);
}

/**
 * Replaces all pending reminders with `reminders` and shows each running timer, and the awake
 * timer if any, outside the app: as a live timer where the platform has one, otherwise as an
 * ongoing notification. Idempotent; call after every change.
 */
export async function syncNotifications(
  reminders: Reminder[],
  running: Entry[],
  childName: string,
  /** Timers that are no log entry: the awake timer, the reflux timer. */
  others: LiveTimer[] = [],
  /** Until when the running sleep should last (`sleepPlanFor`). */
  sleepPlan: SleepPlan | null = null,
  /** When the sleep timer should disappear on its own (day end, day sleep only). */
  sleepUntil: number | null = null,
): Promise<void> {
  // Tummy time stays in the app: the lock-screen styles exist for sleep and feeding only.
  const timers = running
    .filter((e) => LIVE_TIMER_KINDS.includes(e.kind))
    .map((e) => ({
      ...liveTimerFor(e, childName, sleepPlan),
      ...(e.kind === 'sleep' && sleepUntil != null ? { until: sleepUntil } : {}),
    }));
  timers.push(...others);
  // Live Activities need no notification permission, so these go first.
  const live = await syncLiveTimers(timers, CHANNEL_TIMERS).catch(() => false);
  if (!(await Notifications.getPermissionsAsync()).granted) return;

  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    scheduled
      .filter((n) => n.identifier.startsWith(REMINDER_PREFIX))
      .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
  );
  for (const r of reminders) {
    await Notifications.scheduleNotificationAsync({
      identifier: REMINDER_PREFIX + r.id,
      content: {
        title: r.title,
        body: r.body,
        priority: r.alarm
          ? Notifications.AndroidNotificationPriority.MAX
          : Notifications.AndroidNotificationPriority.HIGH,
        interruptionLevel: r.alarm ? 'timeSensitive' : 'active',
        data: { reminder: r.id },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: r.fireAt,
        channelId: r.alarm ? CHANNEL_ALARMS : CHANNEL_REMINDERS,
        delivery: r.alarm ? 'alarmClock' : 'bestEffort',
      },
    });
  }

  // Plain notifications for running timers, only where live timers are not available.
  const plain = live ? [] : timers;
  const runningIds = new Set(plain.map((t) => TIMER_PREFIX + t.id));
  const presented = await Notifications.getPresentedNotificationsAsync();
  const presentedIds = new Set(presented.map((n) => n.request.identifier));
  await Promise.all(
    [...presentedIds]
      .filter((id) => id.startsWith(TIMER_PREFIX) && !runningIds.has(id))
      .map((id) => Notifications.dismissNotificationAsync(id)),
  );
  for (const t of plain) {
    const identifier = TIMER_PREFIX + t.id;
    if (presentedIds.has(identifier)) continue;
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: {
        title: t.title,
        body: t.text,
        sticky: true,
        autoDismiss: false,
        sound: false,
        priority: Notifications.AndroidNotificationPriority.LOW,
        data: { entryId: t.id },
      },
      trigger: { channelId: CHANNEL_TIMERS },
    });
  }
}

/** Shows a reminder the sync server pushed (already due), replacing one with the same tag. */
export async function presentPushedReminder(
  tag: string,
  reminder: { title: string; body: string; alarm: boolean },
): Promise<void> {
  if (!(await Notifications.getPermissionsAsync()).granted) return;
  await Notifications.scheduleNotificationAsync({
    identifier: `pushed-${tag}`,
    content: {
      title: reminder.title,
      body: reminder.body,
      priority: reminder.alarm
        ? Notifications.AndroidNotificationPriority.MAX
        : Notifications.AndroidNotificationPriority.HIGH,
      interruptionLevel: reminder.alarm ? 'timeSensitive' : 'active',
      data: { reminder: tag },
    },
    trigger: { channelId: reminder.alarm ? CHANNEL_ALARMS : CHANNEL_REMINDERS },
  });
}
