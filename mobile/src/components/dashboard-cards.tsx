import { router } from 'expo-router';
import { useState, type ComponentType, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Icon, KIND_ICON } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useLatestEntry } from '@/data/app-data';
import type { Repo } from '@/db/repo';
import type { DashboardCardId } from '@/domain/dashboard';
import {
  KIND_LABEL,
  entryTitle,
  feedingLabel,
  growthLabel,
  isNapStart,
  latest,
  runningEntries,
  summarizeDay,
  temperatureLabel,
} from '@/domain/entries';
import { isUntrackedNight, lastWake, nextDayStart } from '@/domain/night-sleep';
import { refluxWindow } from '@/domain/reflux';
import { nextFeedAt, nextNapAt } from '@/domain/reminders';
import {
  isNewStage,
  SCHEDULE_HEALTH_NOTE,
  scheduleStatus,
  slotLabel,
  totalSleepTarget,
  type ScheduleStatus,
  type SleepAdvice,
} from '@/domain/sleep-schedule';
import { MINUTE, formatAgo, formatClock, formatDuration, formatStopwatch } from '@/domain/time';
import type { Child, DiaperData, Entry, FeedingMethod, Settings } from '@/domain/types';
import { useTheme } from '@/hooks/use-theme';

/** Everything a dashboard card needs; computed once per render of the Today screen. */
export interface DashboardCardProps {
  child: Child;
  settings: Settings;
  entries: Entry[];
  now: number;
  repo: Repo;
  /** Runs a write, showing an alert on failure. */
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  /** Offers an undo for a just-created entry. */
  logged: (entry: Entry, message: string) => void;
  /** Shows a short note without an undo. */
  notify: (message: string) => void;
}

/** Shown when a sleep is stopped too soon to keep (#89). */
export const TOO_SHORT_NOTE = 'Too short, not saved';

export const DASHBOARD_CARD_COMPONENTS: Record<
  DashboardCardId,
  ComponentType<DashboardCardProps>
> = {
  timers: TimersCard,
  sleep: SleepCard,
  feeding: FeedingCard,
  diaper: DiaperCard,
  records: RecordsCard,
  today: TodayCard,
};

function TimersCard({ entries, now, repo, run, notify }: DashboardCardProps) {
  const running = runningEntries(entries);
  if (running.length === 0) return null;
  return (
    <>
      {running.map((e) => (
        <RunningTimer
          key={e.id}
          entry={e}
          now={now}
          onStop={() =>
            run(async () => {
              if ((await repo.stopEntry(e.id)) === 'discarded') notify(TOO_SHORT_NOTE);
            })
          }
        />
      ))}
    </>
  );
}

function SleepCard({ child, settings, entries, now, repo, run, logged }: DashboardCardProps) {
  const theme = useTheme();
  const sleeping = runningEntries(entries).find((e) => e.kind === 'sleep');
  const woke = lastWake(entries, settings, now);
  // Day sleep only on this phone: at night no sleep timer runs and no awake time counts.
  const untrackedNight = !sleeping && isUntrackedNight(settings, now);
  const schedule = settings.sleepSchedule ? scheduleStatus(entries, child, settings, now) : null;
  const napAt = schedule ? null : nextNapAt(entries, settings, now);
  const startSleep = () =>
    run(async () => {
      const e = await repo.startTimer(child.id, 'sleep', {
        nap: isNapStart(Date.now(), settings),
      });
      logged(e, 'Sleep started');
    });

  return (
    <KindCard kind="sleep" onAdd={() => router.push('/entry/sleep')}>
      {schedule && isNewStage(schedule.stage, now) && (
        <ThemedText type="small" style={{ color: theme.sleep }} testID="schedule-new-stage">
          New schedule: {schedule.stage.stage.label}, {schedule.plan.naps.length} naps a day
        </ThemedText>
      )}
      <ThemedText testID="sleep-status">
        {sleeping
          ? `Asleep since ${formatClock(sleeping.start)}`
          : untrackedNight
            ? 'Night · not tracked on this phone'
            : woke !== null
              ? `Awake ${formatDuration(now - woke)} (since ${formatClock(woke)})`
              : 'No sleep logged yet'}
      </ThemedText>
      {untrackedNight ? (
        <ThemedText type="small" themeColor="textSecondary" testID="schedule-next">
          {`Day starts at ${formatClock(nextDayStart(settings, now))}`}
        </ThemedText>
      ) : schedule ? (
        <ScheduleLines schedule={schedule} sleeping={!!sleeping} now={now} />
      ) : (
        !sleeping &&
        napAt && (
          <ThemedText type="small" themeColor="textSecondary">
            {napAt > now
              ? `Nap due at ${formatClock(napAt)}`
              : `Nap was due ${formatAgo(napAt, now)}`}
          </ThemedText>
        )
      )}
      {!sleeping && !untrackedNight && (
        <Button label="Start sleep" variant="primary" color={theme.sleep} onPress={startSleep} />
      )}
      {schedule && <DayPlan schedule={schedule} now={now} night={settings.nightSleep} />}
      {schedule && (
        <ThemedText type="small" themeColor="textSecondary" testID="sleep-total">
          {settings.nightSleep
            ? `Sleep today ${formatDuration(schedule.totalSleptMs)} of ${formatTarget(totalSleepTarget(schedule.stage.stage))}`
            : `Day sleep today ${formatDuration(schedule.daySleptMs)} of ${formatTarget(schedule.stage.stage.daySleep)}`}
        </ThemedText>
      )}
    </KindCard>
  );
}

/** Where the day stands: the nap running now or the next one, and advice when off plan. */
function ScheduleLines({
  schedule,
  sleeping,
  now,
}: {
  schedule: ScheduleStatus;
  sleeping: boolean;
  now: number;
}) {
  const theme = useTheme();
  const naps = schedule.plan.naps.length;
  const { current, next } = schedule;
  let line: string;
  if (current) {
    const which = current.slot ? `Nap ${current.slot.index} of ${naps}` : 'Extra nap';
    line =
      current.endAt > now
        ? `${which} · until ${formatClock(current.endAt)} · ${formatDuration(current.endAt - now)} left`
        : `${which} · planned until ${formatClock(current.endAt)}`;
  } else if (sleeping) {
    line = `Night · day starts at ${formatClock(schedule.morningAt)}`;
  } else if (next) {
    line =
      next.startAt > now
        ? `Nap ${next.index} of ${naps} at ${formatClock(next.startAt)} · in ${formatDuration(next.startAt - now)}`
        : `Nap ${next.index} of ${naps} was due at ${formatClock(next.startAt)}`;
  } else if (schedule.plan.bedtimeAt > now) {
    line = `Bed at ${formatClock(schedule.plan.bedtimeAt)} · in ${formatDuration(schedule.plan.bedtimeAt - now)}`;
  } else {
    line = `Bedtime was ${formatClock(schedule.plan.bedtimeAt)}`;
  }
  return (
    <>
      <ThemedText type="small" themeColor="textSecondary" testID="schedule-next">
        {line}
      </ThemedText>
      {schedule.advice && (
        <ThemedText type="small" style={{ color: theme.sleep }} testID="schedule-advice">
          {adviceText(schedule.advice)}
        </ThemedText>
      )}
    </>
  );
}

function adviceText(advice: SleepAdvice): string {
  switch (advice.kind) {
    case 'resettle':
      return `Woke early: try to settle again; the nap runs until ${formatClock(advice.until)}.`;
    case 'catch-up':
      return `Midday nap missed or too short: catch up with one long or two short naps between ${formatClock(advice.from)} and ${formatClock(advice.to)}.`;
    case 'wake-overdue':
      return `Time to wake up: the nap was planned until ${formatClock(advice.since)}.`;
  }
}

/**
 * Today's planned naps and bedtime with what was slept, and day sleep against the target.
 * Night sleep and its target only when this phone tracks the night.
 */
function DayPlan({
  schedule,
  now,
  night,
}: {
  schedule: ScheduleStatus;
  now: number;
  night: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { daySleep, nightSleepHours } = schedule.stage.stage;
  const nightTarget: [number, number] = [nightSleepHours * 60, nightSleepHours * 60];
  const guide = schedule.stage.custom ? 'in your schedule' : 'for this age';
  return (
    <View style={styles.plan}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        hitSlop={8}
        testID="schedule-plan">
        <ThemedText type="smallBold" themeColor="textSecondary">
          {`${open ? '▾' : '▸'} Today's plan · ${schedule.stage.stage.label}${schedule.stage.manual && !schedule.stage.custom ? ' (set by hand)' : ''}`}
        </ThemedText>
        {!open && (
          <ThemedText type="small" themeColor="textSecondary">
            {`${schedule.slots.map((n) => formatClock(n.startAt)).join(' · ')} · bed ${formatClock(schedule.plan.bedtimeAt)}`}
          </ThemedText>
        )}
        <ThemedText type="small" themeColor="textSecondary" testID="schedule-guide-sleep">
          {night
            ? `Sleep ${guide}: ${formatTarget(daySleep)} by day · ${formatTarget(nightTarget)} at night`
            : `Day sleep ${guide}: ${formatTarget(daySleep)}`}
        </ThemedText>
      </Pressable>
      {open &&
        schedule.slots.map((slot) => (
          <View key={slot.index} style={styles.planRow}>
            <ThemedText type="small" style={styles.grow}>
              {`Nap ${slot.index}  ${formatClock(slot.startAt)}–${formatClock(slot.endAt)}`}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {slotLabel(slot)}
            </ThemedText>
          </View>
        ))}
      {open && (
        <>
          <View style={styles.planRow}>
            <ThemedText type="small" style={styles.grow}>
              {`Bed  ${formatClock(schedule.plan.bedtimeAt)}`}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {schedule.plan.bedtimeAt <= now ? 'past' : ''}
            </ThemedText>
          </View>
          {night && (
            <ThemedText type="small" themeColor="textSecondary">
              {`Night ${formatDuration(schedule.nightSleptMs)} of ${formatTarget(nightTarget)}`}
            </ThemedText>
          )}
          <ThemedText type="small" themeColor="textSecondary">
            {`Day sleep ${formatDuration(schedule.daySleptMs)} of ${formatTarget(daySleep)}`}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" testID="schedule-health-note">
            {schedule.stage.custom ? HEALTH_NOTE_OWN : SCHEDULE_HEALTH_NOTE}
          </ThemedText>
        </>
      )}
    </View>
  );
}

/** With an own schedule the times are the family's; the targets still come from the age stage. */
const HEALTH_NOTE_OWN =
  'The sleep targets come from the age schedule: general guidance, not medical advice. Ask your doctor or child health nurse if you have concerns.';

/** A target in minutes, or a range of them: "16h", "4h 30m", "15h 30m–17h 30m". */
function formatTarget([min, max]: [number, number]): string {
  const one = (m: number) => (m % 60 === 0 ? `${m / 60}h` : formatDuration(m * MINUTE));
  return min === max ? one(min) : `${one(min)}–${one(max)}`;
}

function FeedingCard({ child, settings, entries, now, repo, run, logged }: DashboardCardProps) {
  const lastFeed = latest(entries, 'feeding');
  const feedAt = nextFeedAt(entries, settings);
  const reflux = refluxWindow(entries, settings, now);
  const startFeed = (method: FeedingMethod) =>
    run(async () => {
      const data = { type: 'breast_milk', method } as const;
      if (settings.feedTimer) {
        const e = await repo.startTimer(child.id, 'feeding', data);
        logged(e, `Feeding (${method}) started`);
      } else {
        const t = Date.now();
        const e = await repo.addEntry(child.id, { kind: 'feeding', start: t, end: t, data });
        logged(e, `Feeding logged: ${method}`);
      }
    });

  return (
    <KindCard kind="feeding" onAdd={() => router.push('/entry/feeding')}>
      <ThemedText>
        {lastFeed
          ? `Last: ${feedingLabel(lastFeed.data)}, ${formatAgo(lastFeed.start, now)}`
          : 'No feeding logged yet'}
      </ThemedText>
      {feedAt && (
        <ThemedText type="small" themeColor="textSecondary">
          Next due at {formatClock(feedAt)}
        </ThemedText>
      )}
      {reflux && (
        <ThemedText type="smallBold" testID="reflux-timer">
          {`Keep upright until ${formatClock(reflux.until)} (${formatDuration(Math.max(reflux.until - now, MINUTE))} left)`}
        </ThemedText>
      )}
      <View style={styles.buttonRow}>
        <Button label="Left" style={styles.grow} onPress={() => startFeed('left')} />
        <Button label="Right" style={styles.grow} onPress={() => startFeed('right')} />
        <Button
          label="Bottle"
          style={styles.grow}
          onPress={() =>
            router.push({
              pathname: '/entry/[kind]',
              params: { kind: 'feeding', method: 'bottle' },
            })
          }
        />
      </View>
    </KindCard>
  );
}

function DiaperCard({ child, entries, now, repo, run, logged }: DashboardCardProps) {
  const lastDiaper = latest(entries, 'diaper');
  const logDiaper = (data: DiaperData, label: string) =>
    run(async () => {
      const t = Date.now();
      const e = await repo.addEntry(child.id, { kind: 'diaper', start: t, end: t, data });
      logged(e, `Diaper logged: ${label}`);
    });

  return (
    <KindCard kind="diaper" onAdd={() => router.push('/entry/diaper')}>
      <ThemedText>
        {lastDiaper
          ? `Last change ${formatAgo(lastDiaper.start, now)}`
          : 'No diaper change logged yet'}
      </ThemedText>
      <View style={styles.buttonRow}>
        <Button
          label="Wet"
          style={styles.grow}
          onPress={() => logDiaper({ wet: true, solid: false }, 'wet')}
        />
        <Button
          label="Solid"
          style={styles.grow}
          onPress={() => logDiaper({ wet: false, solid: true }, 'solid')}
        />
        <Button
          label="Both"
          style={styles.grow}
          onPress={() => logDiaper({ wet: true, solid: true }, 'wet + solid')}
        />
      </View>
    </KindCard>
  );
}

/** Tummy time as a timer; pumping, temperature and growth through the entry form. */
function RecordsCard({ child, entries, now, repo, run, logged }: DashboardCardProps) {
  const theme = useTheme();
  const tummy = runningEntries(entries).find((e) => e.kind === 'tummy');
  const today = summarizeDay(entries, now);
  const temperature = useLatestEntry(child.id, 'temperature');
  const growth = useLatestEntry(child.id, 'growth');
  const toggleTummy = () =>
    run(async () => {
      if (tummy) {
        await repo.stopEntry(tummy.id);
        return;
      }
      const e = await repo.startTimer(child.id, 'tummy', {});
      logged(e, 'Tummy time started');
    });
  const lines = [
    tummy
      ? `Tummy time since ${formatClock(tummy.start)} · ${formatDuration(today.tummyMs)} today`
      : `Tummy time today ${formatDuration(today.tummyMs)}`,
    today.pumpedMl > 0 && `Pumped today ${today.pumpedMl} ml`,
    temperature &&
      `Temperature ${temperatureLabel(temperature.data)} · ${formatAgo(temperature.start, now)}`,
    growth && `Growth ${growthLabel(growth.data)} · ${formatAgo(growth.start, now)}`,
  ].filter((line): line is string => Boolean(line));

  return (
    <Card testID="card-records">
      <ThemedText type="smallBold" themeColor="textSecondary">
        MORE RECORDS
      </ThemedText>
      {lines.map((line) => (
        <ThemedText key={line} type="small">
          {line}
        </ThemedText>
      ))}
      <View style={styles.buttonRow}>
        <Button
          label={tummy ? 'Stop tummy time' : 'Tummy time'}
          variant={tummy ? 'primary' : 'secondary'}
          color={tummy ? theme.tummy : undefined}
          style={styles.grow}
          onPress={toggleTummy}
        />
        <Button label="Pumping" style={styles.grow} onPress={() => router.push('/entry/pumping')} />
      </View>
      <View style={styles.buttonRow}>
        <Button
          label="Temperature"
          style={styles.grow}
          onPress={() => router.push('/entry/temperature')}
        />
        <Button label="Growth" style={styles.grow} onPress={() => router.push('/entry/growth')} />
      </View>
    </Card>
  );
}

/** Totals of the kinds whose cards are on: a card turned off drops out here too (log stays). */
function TodayCard({ entries, now, settings }: DashboardCardProps) {
  const off = settings.dashboardLayout.off;
  const today = summarizeDay(entries, now);
  const stats = [
    !off.includes('feeding') && (
      <Stat
        key="feeding"
        testID="today-feeding"
        label="Feeds"
        value={String(today.feedings)}
        sub={today.bottleMl ? `${today.bottleMl} ml` : undefined}
      />
    ),
    !off.includes('diaper') && (
      <Stat
        key="diaper"
        testID="today-diaper"
        label="Diapers"
        value={String(today.diapers)}
        sub={`${today.wet} wet · ${today.solid} solid`}
      />
    ),
    !off.includes('sleep') && (
      <Stat
        key="sleep"
        testID="today-sleep"
        label="Sleep"
        value={formatDuration(today.sleepMs)}
        sub={`${today.naps} naps`}
      />
    ),
  ].filter(Boolean);
  if (stats.length === 0) return null;
  return (
    <Card testID="card-today">
      <ThemedText type="smallBold" themeColor="textSecondary">
        TODAY
      </ThemedText>
      <View style={styles.statsRow}>{stats}</View>
    </Card>
  );
}

function KindCard({
  kind,
  onAdd,
  children,
}: {
  kind: Entry['kind'];
  onAdd: () => void;
  children: ReactNode;
}) {
  const color = useTheme()[kind];
  return (
    <Card testID={`card-${kind}`}>
      <View style={styles.cardHeader}>
        <Icon name={KIND_ICON[kind]} color={color} />
        <ThemedText type="smallBold" style={[styles.grow, { color }]}>
          {KIND_LABEL[kind].toUpperCase()}
        </ThemedText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Add ${KIND_LABEL[kind]} entry`}
          onPress={onAdd}
          hitSlop={12}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            + Add
          </ThemedText>
        </Pressable>
      </View>
      {children}
    </Card>
  );
}

function RunningTimer({ entry, now, onStop }: { entry: Entry; now: number; onStop: () => void }) {
  const theme = useTheme();
  const color = theme[entry.kind];
  // Only the header opens the entry: a button inside a pressable card would be hidden from
  // screen readers on iOS, so Stop stays a separate control.
  return (
    <Card style={[styles.running, { borderColor: color }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${entryTitle(entry)}`}
        onPress={() =>
          router.push({ pathname: '/entry/[kind]', params: { kind: entry.kind, id: entry.id } })
        }
        style={styles.cardHeader}>
        <Icon name={KIND_ICON[entry.kind]} color={color} />
        <View style={styles.grow}>
          <ThemedText type="smallBold">{entryTitle(entry)}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Since {formatClock(entry.start)}
          </ThemedText>
        </View>
        <ThemedText style={styles.stopwatch}>{formatStopwatch(now - entry.start)}</ThemedText>
      </Pressable>
      <Button
        label="Stop"
        variant="primary"
        color={color}
        icon={{ ios: 'stop.fill', android: 'stop' }}
        onPress={onStop}
      />
    </Card>
  );
}

function Stat({
  label,
  value,
  sub,
  testID,
}: {
  label: string;
  value: string;
  sub?: string;
  testID?: string;
}) {
  return (
    <View style={styles.grow} testID={testID}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type="smallBold" style={styles.statValue}>
        {value}
      </ThemedText>
      {sub && (
        <ThemedText type="small" themeColor="textSecondary">
          {sub}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  grow: {
    flex: 1,
  },
  plan: {
    gap: Spacing.one,
  },
  planRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  running: {
    borderWidth: 2,
  },
  stopwatch: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: 600,
    fontVariant: ['tabular-nums'],
  },
  statsRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  statValue: {
    fontSize: 20,
    lineHeight: 28,
  },
});
