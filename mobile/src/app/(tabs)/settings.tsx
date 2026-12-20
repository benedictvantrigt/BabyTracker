import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import {
  Alert,
  AppState,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import NightAlarm from '../../../modules/night-alarm';
import TimerNotification from '../../../modules/timer-notification';

import { TabScreen } from '@/components/tab-screen';
import { ThemedText } from '@/components/themed-text';
import { DutyDaysRow } from '@/components/duty-days';
import { PartnerSyncCard } from '@/components/partner-sync-card';
import {
  Button,
  Card,
  DateTimeField,
  Field,
  Segmented,
  Stepper,
  TimeOfDayField,
  ToggleRow,
} from '@/components/ui';
import {
  APP_STORE_REVIEW_URL,
  FEEDBACK_EMAIL,
  PLAY_STORE_URL,
  PRIVACY_POLICY_URL,
} from '@/constants/links';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useAction, useAppData } from '@/data/app-data';
import { isCardOn } from '@/domain/dashboard';
import { demoWeek } from '@/domain/demo-week';
import { feedbackMailto } from '@/domain/feedback';
import {
  MAX_CUSTOM_NAPS,
  SCHEDULE_STAGES,
  addNap,
  copyStage,
  customScheduleProblems,
  customStage,
  scheduleDayEnd,
  fromClockMinute,
  newerAgeStage,
  planDay,
  removeNap,
  SCHEDULE_HEALTH_NOTE,
  setNapTime,
  stageFor,
  toClockMinute,
  type ScheduleStage,
} from '@/domain/sleep-schedule';
import {
  DAY,
  formatClock,
  formatDuration,
  formatMinuteOfDay,
  MINUTE,
  startOfLocalDay,
  toIsoDate,
} from '@/domain/time';
import type { Child, CustomSchedule, Settings } from '@/domain/types';
import { useTheme } from '@/hooks/use-theme';
import { useSync } from '@/sync/app-sync';
import { liveTimerProblem, subscribeLiveTimerProblem } from '@/notifications/live-timers';
import { requestNightAlarms } from '@/notifications/night-alarms';
import {
  getPermissionState,
  requestExactAlarmPermission,
  requestNotificationPermission,
  type PermissionState,
} from '@/notifications/scheduler';

function showError(message: string) {
  Alert.alert('Could not save', message);
}

const formatMinutes = (m: number) => formatDuration(m * MINUTE);

export default function SettingsScreen() {
  const { repo, settings, activeChild } = useAppData();
  // With a sleep schedule its bedtime ends the day (#136); the repo already put it in
  // settings.dayEndMinute.
  const [now] = useState(() => Date.now());
  const bedtimeEndsDay = scheduleDayEnd(settings, activeChild, now) !== null;
  const run = useAction(showError);
  const update = (patch: Partial<Settings>) => run(() => repo.updateSettings(patch));
  const sync = useSync();
  // Settings that belong to a Today-screen card are hidden while that card is turned off.
  const sleepOn = isCardOn(settings.dashboardLayout, 'sleep');
  const feedingOn = isCardOn(settings.dashboardLayout, 'feeding');
  const shared = sync.status.enabled;

  return (
    <TabScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ThemedText type="subtitle">Settings</ThemedText>

        {/* At the top, so the screenshot flow reaches it without scrolling (iOS). */}
        {Constants.expoConfig?.extra?.demoData === true && activeChild && (
          <DemoDataCard child={activeChild} settings={settings} />
        )}

        {activeChild && <ChildCard key={activeChild.id} child={activeChild} />}

        <PartnerSyncCard />

        <PermissionsCard />

        {(sleepOn || feedingOn) && (
          <Card testID="settings-daytime">
            <ThemedText type="smallBold" themeColor="textSecondary">
              DAY
            </ThemedText>
            {shared && <SharedNote />}
            <ThemedText type="small" themeColor="textSecondary">
              Sleep starting in this window counts as a nap. Outside it, feeding reminders become
              alarms.
            </ThemedText>
            <View style={styles.row}>
              <ThemedText style={styles.grow}>Day starts</ThemedText>
              <TimeOfDayField
                minute={settings.dayStartMinute}
                onChange={(m) => update({ dayStartMinute: m })}
              />
            </View>
            {bedtimeEndsDay ? (
              <View style={styles.row} testID="day-ends-at-bedtime">
                <ThemedText style={styles.grow}>Day ends</ThemedText>
                <ThemedText themeColor="textSecondary">
                  {`At bedtime, ${formatMinuteOfDay(settings.dayEndMinute)}`}
                </ThemedText>
              </View>
            ) : (
              <View style={styles.row}>
                <ThemedText style={styles.grow}>Day ends</ThemedText>
                <TimeOfDayField
                  minute={settings.dayEndMinute}
                  onChange={(m) => update({ dayEndMinute: m })}
                />
              </View>
            )}
            {bedtimeEndsDay && (
              <ThemedText type="small" themeColor="textSecondary">
                The night starts at the sleep schedule’s bedtime. Change it under Sleep.
              </ThemedText>
            )}
          </Card>
        )}

        {sleepOn && (
          <SleepCard child={activeChild} settings={settings} update={update} shared={shared} />
        )}

        {feedingOn && (
          <Card testID="settings-feeding">
            <ThemedText type="smallBold" themeColor="textSecondary">
              FEEDING
            </ThemedText>
            {shared && <SharedNote />}
            <Stepper
              label="Feed every"
              value={settings.feedIntervalMinutes}
              format={formatMinutes}
              step={15}
              min={60}
              max={8 * 60}
              onChange={(v) => update({ feedIntervalMinutes: v })}
            />
            <ToggleRow
              label="Reflux timer"
              description="After each milk feed: how long to keep the baby upright, on the Today screen and the lock screen"
              value={settings.refluxTimer}
              testID="toggle-reflux-timer"
              onChange={(v) => update({ refluxTimer: v })}
            />
            {settings.refluxTimer && (
              <Stepper
                label="Keep upright"
                value={settings.refluxMinutes}
                format={formatMinutes}
                step={5}
                min={5}
                max={90}
                onChange={(v) => update({ refluxMinutes: v })}
              />
            )}
          </Card>
        )}

        <ThisPhoneCard
          settings={settings}
          update={update}
          shared={shared}
          sleepOn={sleepOn}
          feedingOn={feedingOn}
        />

        <SupportCard />

        <AboutCard />
      </ScrollView>
    </TabScreen>
  );
}

/** Under the heading of a card whose settings partner sync shares. */
function SharedNote() {
  return (
    <ThemedText type="small" themeColor="textSecondary">
      Shared with your partner’s phone.
    </ThemedText>
  );
}

/**
 * Everything that is this phone's own choice, never synced: which reminders it shows and on
 * which days, how it records, and what it shows on the lock screen.
 */
function ThisPhoneCard({
  settings,
  update,
  shared,
  sleepOn,
  feedingOn,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  shared: boolean;
  sleepOn: boolean;
  feedingOn: boolean;
}) {
  const ringLikeAlarm = feedingOn && settings.feedAlarmNight && NightAlarm?.isAvailable();
  return (
    <Card testID="settings-this-phone">
      <ThemedText type="smallBold" themeColor="textSecondary">
        THIS PHONE
      </ThemedText>
      {shared && (
        <ThemedText type="small" themeColor="textSecondary">
          Not shared: your partner’s phone has its own.
        </ThemedText>
      )}
      <DutyDaysRow days={settings.dutyDays} onChange={(d) => update({ dutyDays: d })} />
      {sleepOn && (
        <ToggleRow
          label="Nap reminders"
          description="Before naps and bedtime, and when a nap should end"
          value={settings.napReminders}
          testID="toggle-nap-reminders"
          onChange={(v) => update({ napReminders: v })}
        />
      )}
      {feedingOn && (
        <ToggleRow
          label="Daytime feed reminder"
          description="Notification when a feed is due during the day"
          value={settings.feedRemindersDay}
          testID="toggle-feed-day"
          onChange={(v) => update({ feedRemindersDay: v })}
        />
      )}
      {feedingOn && (
        <ToggleRow
          label="Night feed alarm"
          description="Alarm when a feed is due at night"
          value={settings.feedAlarmNight}
          testID="toggle-feed-night"
          onChange={(v) => update({ feedAlarmNight: v })}
        />
      )}
      {ringLikeAlarm && (
        <ToggleRow
          label="Ring like an alarm clock"
          description={
            NightAlarm?.authorizationState() === 'denied'
              ? 'Not allowed: turn on Alarms for Napchime in the iPhone Settings app'
              : 'Night feeds ring as an alarm, also in silent mode and Focus'
          }
          value={settings.nightFeedAlarmKit}
          testID="toggle-night-alarmkit"
          onChange={(v) => {
            update({ nightFeedAlarmKit: v });
            if (v) requestNightAlarms();
          }}
        />
      )}
      {feedingOn && (
        <ToggleRow
          label="Time feeds"
          description={
            settings.feedTimer
              ? 'Left and Right start a timer'
              : 'Left and Right log the feed now, without a length'
          }
          value={settings.feedTimer}
          testID="toggle-feed-timer"
          onChange={(v) => update({ feedTimer: v })}
        />
      )}
      {sleepOn && (
        <ToggleRow
          label="Lock-screen sleep timer"
          description="While the baby sleeps: until when the nap or night should last"
          value={settings.sleepTimer}
          onChange={(v) => update({ sleepTimer: v })}
          testID="toggle-sleep-timer"
        />
      )}
      {sleepOn && (
        <ToggleRow
          label="Lock-screen awake timer"
          description="During the day: time awake, counting down to the next nap or bedtime"
          value={settings.awakeTimer}
          onChange={(v) => update({ awakeTimer: v })}
          testID="toggle-awake-timer"
        />
      )}
    </Card>
  );
}

/** Feedback and a store rating (#105). A tip jar follows once the store products exist. */
function SupportCard() {
  const rateApp = () => {
    const ios = Platform.OS === 'ios';
    const url = ios ? APP_STORE_REVIEW_URL : PLAY_STORE_URL;
    Linking.openURL(url).catch(() =>
      Alert.alert(ios ? 'Could not open the App Store' : 'Could not open Google Play', url),
    );
  };

  const sendFeedback = () => {
    const url = feedbackMailto(FEEDBACK_EMAIL, {
      version: Constants.expoConfig?.version ?? null,
      platform: Platform.OS,
      osVersion: Device.osVersion,
      model: Device.modelName,
    });
    Linking.openURL(url).catch(() =>
      Alert.alert('No email app found', `Send your feedback to ${FEEDBACK_EMAIL}.`),
    );
  };
  return (
    <Card testID="settings-support">
      <ThemedText type="smallBold" themeColor="textSecondary">
        SUPPORT NAPCHIME
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Missing something, or did something go wrong? We read every message.
      </ThemedText>
      <Button label="Send feedback" onPress={sendFeedback} />
      {(Platform.OS === 'ios' || Platform.OS === 'android') && (
        <Button label="Rate Napchime" onPress={rateApp} />
      )}
    </Card>
  );
}

/**
 * Acceptance app only: fills the baby's last week with made-up entries, for store screenshots
 * and demos. The store build never shows it.
 */
function DemoDataCard({ child, settings }: { child: Child; settings: Settings }) {
  const { repo } = useAppData();
  const run = useAction(showError);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const fill = async () => {
    setState('busy');
    const ok = await run(async () => {
      const week = demoWeek(Date.now(), settings);
      await repo.updateChild(child.id, { ...child, birthDate: week.birthDate, dueDate: null });
      for (const e of week.entries) await repo.addEntry(child.id, e);
    });
    setState(ok ? 'done' : 'idle');
  };
  return (
    <Card testID="settings-demo">
      <ThemedText type="smallBold" themeColor="textSecondary">
        DEMO DATA
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Acceptance app only: makes the baby four months old and fills the last week with made-up
        feeds, sleeps and diapers.
      </ThemedText>
      {state === 'done' ? (
        <ThemedText testID="demo-data-done">Demo week added</ThemedText>
      ) : (
        <Button
          label={state === 'busy' ? 'Adding…' : 'Fill with demo data'}
          disabled={state === 'busy'}
          onPress={fill}
        />
      )}
    </Card>
  );
}

/** App version and the privacy policy, which both stores require to be reachable in the app. */
function AboutCard() {
  return (
    <Card testID="settings-about">
      <ThemedText type="smallBold" themeColor="textSecondary">
        ABOUT
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {`Napchime ${Constants.expoConfig?.version ?? ''}`.trim()}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" testID="about-health-note">
        {SCHEDULE_HEALTH_NOTE}
      </ThemedText>
      <Button
        label="Privacy policy"
        onPress={() =>
          Linking.openURL(PRIVACY_POLICY_URL).catch(() =>
            Alert.alert('Could not open the privacy policy', PRIVACY_POLICY_URL),
          )
        }
      />
    </Card>
  );
}

function SleepCard({
  child,
  settings,
  update,
  shared,
}: {
  child: Child | null;
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  /** Partner sync is on: these settings are shared with the partner's phone. */
  shared: boolean;
}) {
  const [now] = useState(() => Date.now());
  const ageStage = child ? stageFor(child, { scheduleStage: '' }, now) : null;
  // The age schedule, or the stage picked by hand: what an own schedule starts from.
  const baseStage = child ? stageFor(child, { scheduleStage: settings.scheduleStage }, now) : null;
  const stage = stageFor(child ?? { birthDate: null }, settings, now);
  const picked = SCHEDULE_STAGES.findIndex((s) => s.id === settings.scheduleStage);
  const plan = stage ? planDay(stage.stage, settings, now) : null;
  const useSchedule = settings.sleepSchedule && plan !== null;
  const own = settings.sleepSchedule && settings.useCustomSchedule;
  const mode = !settings.sleepSchedule ? 'window' : own ? 'custom' : 'schedule';

  const pickMode = (v: 'schedule' | 'custom' | 'window') => {
    if (v === 'window') update({ sleepSchedule: false });
    else if (v === 'schedule') update({ sleepSchedule: true, useCustomSchedule: false });
    else
      update({
        sleepSchedule: true,
        useCustomSchedule: true,
        // The first time: a copy of the schedule in use now, to adjust.
        customSchedule:
          settings.customSchedule ??
          (baseStage
            ? copyStage(baseStage.stage, ageStage?.stage.id ?? '')
            : { naps: [], bedtime: 19 * 60, ageStage: '' }),
      });
  };

  return (
    <Card testID="settings-sleep">
      <ThemedText type="smallBold" themeColor="textSecondary">
        SLEEP
      </ThemedText>
      {shared && <SharedNote />}
      <ThemedText>Plan naps by</ThemedText>
      <Segmented
        options={[
          { value: 'schedule', label: 'Age schedule' },
          { value: 'custom', label: 'Own schedule' },
          { value: 'window', label: 'Awake window' },
        ]}
        value={mode}
        onChange={pickMode}
      />
      {mode === 'schedule' && (
        <>
          <Stepper
            label="Stage"
            value={picked}
            format={(i) =>
              i < 0
                ? ageStage
                  ? `Auto: ${ageStage.stage.label}`
                  : 'Auto'
                : SCHEDULE_STAGES[i].label
            }
            step={1}
            min={-1}
            max={SCHEDULE_STAGES.length - 1}
            onChange={(i) => update({ scheduleStage: i < 0 ? '' : SCHEDULE_STAGES[i].id })}
          />
          {plan ? (
            <ThemedText type="small" themeColor="textSecondary" testID="schedule-summary">
              {`Naps ${plan.naps.map((n) => `${formatClock(n.startAt)}–${formatClock(n.endAt)}`).join(', ')} · bed ${formatClock(plan.bedtimeAt)}`}
            </ThemedText>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              Set the date of birth, or pick a stage, to use the schedule.
            </ThemedText>
          )}
          <ThemedText type="small" themeColor="textSecondary" testID="schedule-health-note">
            {SCHEDULE_HEALTH_NOTE}
          </ThemedText>
        </>
      )}
      {mode === 'custom' && settings.customSchedule && (
        <OwnSchedule
          custom={settings.customSchedule}
          settings={settings}
          newer={child ? newerAgeStage(settings.customSchedule, child, now) : null}
          baseStage={baseStage?.stage ?? null}
          ageStageId={ageStage?.stage.id ?? ''}
          onChange={(customSchedule) => update({ customSchedule })}
        />
      )}
      {mode === 'window' && (
        <ThemedText type="small" themeColor="textSecondary">
          A nap is due once the baby has been awake this long.
        </ThemedText>
      )}
      {!useSchedule && (
        <Stepper
          label="Awake window"
          value={settings.awakeWindowMinutes}
          format={formatMinutes}
          step={15}
          min={30}
          max={6 * 60}
          onChange={(v) => update({ awakeWindowMinutes: v })}
        />
      )}
      <ToggleRow
        label="Record night sleep"
        description={
          settings.nightSleep
            ? 'Sleep is timed day and night'
            : 'Only naps are timed: at night no timers run, the bedtime reminder stays'
        }
        value={settings.nightSleep}
        onChange={(v) => update({ nightSleep: v })}
        testID="toggle-night-sleep"
      />
      {useSchedule && (
        <Stepper
          label="Remind before nap"
          value={settings.napLeadMinutes}
          format={formatMinutes}
          step={5}
          min={0}
          max={60}
          onChange={(v) => update({ napLeadMinutes: v })}
        />
      )}
    </Card>
  );
}

/** Editor for the family's own sleep schedule (#126): naps, bedtime, and the targets. */
function OwnSchedule({
  custom,
  settings,
  newer,
  baseStage,
  ageStageId,
  onChange,
}: {
  custom: CustomSchedule;
  settings: Settings;
  /** A newer age stage than the one the schedule was made for. */
  newer: ScheduleStage | null;
  /** The age schedule (or stage picked by hand) to start over from. */
  baseStage: ScheduleStage | null;
  ageStageId: string;
  onChange: (custom: CustomSchedule) => void;
}) {
  const theme = useTheme();
  const clock = (minute: number) => toClockMinute(settings, minute);
  const fromClock = (m: number) => fromClockMinute(settings, m);
  const targets = customStage(custom);
  const problems = customScheduleProblems(custom);
  const at = (minute: number) => {
    const d = new Date();
    d.setHours(0, clock(minute), 0, 0);
    return formatClock(d.getTime());
  };
  const startOver = (from: ScheduleStage) =>
    Alert.alert(
      `Start over from ${from.label}?`,
      'Your own naps and bedtime are replaced by those of the age schedule.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Start over', onPress: () => onChange(copyStage(from, ageStageId)) },
      ],
    );

  return (
    <View style={styles.own} testID="own-schedule">
      {newer && (
        <View style={styles.own} testID="own-schedule-newer">
          <ThemedText type="small" style={{ color: theme.sleep }}>
            {`New age stage: ${newer.label}, ${newer.naps.length} naps (${newer.naps.map((n) => at(n.start)).join(', ')}) and bed at ${at(newer.bedtime)}. Your own schedule stays until you change it.`}
          </ThemedText>
          <View style={styles.row}>
            <Button
              label="Keep mine"
              style={styles.grow}
              onPress={() => onChange({ ...custom, ageStage: newer.id })}
            />
            <Button label="Start over" style={styles.grow} onPress={() => startOver(newer)} />
          </View>
        </View>
      )}
      {custom.naps.map((n, i) => (
        <View key={i} style={[styles.row, styles.napRow]} testID={`own-nap-${i + 1}`}>
          <ThemedText type="small" style={styles.napLabel}>{`${i + 1}.`}</ThemedText>
          <TimeOfDayField
            minute={clock(n.start)}
            onChange={(m) => onChange(setNapTime(custom, i, 'start', fromClock(m)))}
          />
          <ThemedText>–</ThemedText>
          <TimeOfDayField
            minute={clock(n.end)}
            onChange={(m) => onChange(setNapTime(custom, i, 'end', fromClock(m)))}
          />
          <View style={styles.grow} />
          <Button
            label="−"
            accessibilityLabel={`Remove nap ${i + 1}`}
            onPress={() => onChange(removeNap(custom, i))}
          />
        </View>
      ))}
      {custom.naps.length < MAX_CUSTOM_NAPS && (
        <Button
          label="Add nap"
          icon={{ ios: 'plus', android: 'add' }}
          onPress={() => onChange(addNap(custom))}
        />
      )}
      <View style={styles.row}>
        <ThemedText style={styles.grow}>Bedtime</ThemedText>
        <TimeOfDayField
          minute={clock(custom.bedtime)}
          onChange={(m) => onChange({ ...custom, bedtime: fromClock(m) })}
        />
      </View>
      <ThemedText type="small" themeColor="textSecondary" testID="own-schedule-targets">
        {`Sleep per day: ${formatDuration(targets.daySleep[0] * MINUTE)} in naps · ${formatDuration(targets.nightSleepHours * 60 * MINUTE)} at night, until the day starts`}
      </ThemedText>
      {problems.map((p) => (
        <ThemedText key={p} type="small" style={{ color: theme.danger }}>
          {p}
        </ThemedText>
      ))}
      {baseStage && !newer && (
        <Button label={`Start over from ${baseStage.label}`} onPress={() => startOver(baseStage)} />
      )}
    </View>
  );
}

function ChildCard({ child }: { child: Child }) {
  const { repo } = useAppData();
  const run = useAction(showError);
  const theme = useTheme();
  const [name, setName] = useState(child.name);
  const [birth, setBirth] = useState<number | null>(() => {
    if (!child.birthDate) return null;
    const [y, m, d] = child.birthDate.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  });
  const [due, setDue] = useState<number | null>(() => {
    if (!child.dueDate) return null;
    const [y, m, d] = child.dueDate.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  });
  const [today] = useState(() => startOfLocalDay(Date.now()));
  const birthIso = birth === null ? null : toIsoDate(birth);
  const dueIso = due === null ? null : toIsoDate(due);
  const dirty =
    name.trim() !== child.name || birthIso !== child.birthDate || dueIso !== child.dueDate;

  return (
    <Card>
      <ThemedText type="smallBold" themeColor="textSecondary">
        BABY
      </ThemedText>
      <Field label="Name">
        <TextInput
          value={name}
          onChangeText={setName}
          style={[styles.textInput, { color: theme.text, borderColor: theme.border }]}
        />
      </Field>
      <Field label="Date of birth">
        <DateTimeField value={birth ?? today} onChange={setBirth} dateOnly />
      </Field>
      <ToggleRow
        label="Born early"
        description="The sleep schedule then counts age from the due date"
        value={due !== null}
        onChange={(v) => setDue(v ? (birth ?? today) + 28 * DAY : null)}
        testID="toggle-born-early"
      />
      {due !== null && (
        <Field label="Due date">
          <DateTimeField value={due} onChange={setDue} dateOnly allowFuture />
        </Field>
      )}
      {dirty && (
        <Button
          label="Save"
          variant="primary"
          onPress={() =>
            run(() => repo.updateChild(child.id, { name, birthDate: birthIso, dueDate: dueIso }))
          }
        />
      )}
    </Card>
  );
}

function PermissionsCard() {
  const [state, setState] = useState<PermissionState | null>(null);
  const refresh = useCallback(() => {
    getPermissionState().then(setState, () => {});
  }, []);

  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    return () => sub.remove();
  }, [refresh]);

  // Android 16+: timers show as Live Updates unless the user turned that off (#51).
  const liveUpdatesOff =
    Platform.OS === 'android' && TimerNotification?.canPostPromoted?.() === false;
  // iPhone: why iOS refused the Live Activity for a running timer (#49).
  const liveProblem = useSyncExternalStore(subscribeLiveTimerProblem, liveTimerProblem);

  if (!state || (state.notifications && state.exactAlarms && !liveUpdatesOff && !liveProblem)) {
    return null;
  }

  return (
    <Card>
      <ThemedText type="smallBold" themeColor="textSecondary">
        PERMISSIONS
      </ThemedText>
      {!state.notifications && (
        <>
          <ThemedText type="small">
            Reminders and timers need permission to show notifications.
          </ThemedText>
          <Button
            label="Allow notifications"
            variant="primary"
            onPress={() => requestNotificationPermission().then(refresh)}
          />
        </>
      )}
      {Platform.OS === 'android' && !state.exactAlarms && (
        <>
          <ThemedText type="small">
            Without “Alarms & reminders” access, Android may deliver reminders several minutes late.
          </ThemedText>
          <Button
            label="Allow exact alarms"
            onPress={() =>
              requestExactAlarmPermission()
                .then(refresh)
                .catch((e: Error) => Alert.alert('Not available in this build', e.message))
            }
          />
        </>
      )}
      {liveUpdatesOff && state.notifications && (
        <>
          <ThemedText type="small">
            Live Updates are off for Napchime, so running timers don’t show in the status bar or as
            a card on the lock screen.
          </ThemedText>
          <Button
            label="Allow Live Updates"
            onPress={() => TimerNotification?.openPromotedSettings()}
          />
        </>
      )}
      {liveProblem && (
        <>
          <ThemedText type="small">
            iOS did not show the running timer as a Live Activity, so it shows as a notification.
            Check that Live Activities are on for Napchime. iOS said: {liveProblem}
          </ThemedText>
          <Button label="Open iPhone Settings" onPress={() => Linking.openSettings()} />
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  content: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three,
    paddingBottom: BottomTabInset + Spacing.four,
    gap: Spacing.three,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
  },
  grow: {
    flex: 1,
  },
  own: {
    gap: Spacing.two,
  },
  napRow: {
    gap: Spacing.two,
  },
  napLabel: {
    minWidth: 16,
  },
  textInput: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    minHeight: 48,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
});
