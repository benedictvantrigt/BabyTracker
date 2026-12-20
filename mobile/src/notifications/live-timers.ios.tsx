import {
  Button,
  HStack,
  Image,
  type ImageProps,
  ProgressView,
  Spacer,
  Text,
  VStack,
} from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  buttonStyle,
  controlSize,
  font,
  foregroundStyle,
  frame,
  labelsHidden,
  monospacedDigit,
  padding,
  progressViewStyle,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity } from 'expo-widgets';

import {
  TIMER_ACTION_LABEL,
  activitySubtitle,
  timerPalette,
  timerProgress,
  type LiveTimer,
  type TimerPalette,
} from './live-timer-content';
import { errorText, reportLiveTimers, withTimeout } from './timer-report';

/** How long to wait for iOS to update or end a Live Activity. */
const ANSWER_MS = 5000;

type TimerActivityProps = {
  title: string;
  subtitle: string;
  /**
   * The timer's reference time, in milliseconds since the epoch: the start of a running timer
   * (counting up), or the nap time for the awake timer (counting down, then up once passed).
   */
  start: number;
  icon: NonNullable<ImageProps['systemName']>;
  /** Colours for the lock screen in light and dark mode. */
  light: TimerPalette;
  dark: TimerPalette;
  /**
   * The progress bar, from the start to the planned end, in milliseconds since the epoch; both
   * 0 for none (UserDefaults drop a null).
   */
  progressFrom: number;
  progressTo: number;
  /**
   * The button (#97): the action its tap carries out in the app (home-widget-sync.ios.ts), and
   * its label. Empty for none: the props go through UserDefaults, which drop a null.
   */
  action: string;
  actionLabel: string;
};

const ICON: Record<LiveTimer['kind'], TimerActivityProps['icon']> = {
  feeding: 'waterbottle.fill',
  sleep: 'moon.zzz.fill',
  awake: 'sun.max.fill',
  reflux: 'figure.stand',
};

// Runs inside the widget extension, not the app: it may only use its props and the Expo UI
// components and modifiers, which the extension provides under these names.
const TimerActivity = createLiveActivity<TimerActivityProps>('TimerActivity', (props, env) => {
  'widget';
  const started = new Date(props.start);
  // The lock screen follows the phone's light or dark mode; the Dynamic Island is always dark.
  const banner = env.colorScheme === 'dark' ? props.dark : props.light;
  const island = props.dark;
  const timer = (size: number, color: string) => (
    <Text
      date={started}
      dateStyle="timer"
      modifiers={[font({ size, weight: 'semibold' }), monospacedDigit(), foregroundStyle(color)]}
    />
  );
  const icon = (size: number, color: string) => (
    <Image systemName={props.icon} size={size} color={color} />
  );
  // Filled on the lock screen, tinted in the Dynamic Island.
  const button = (c: TimerPalette, filled: boolean) =>
    props.action ? (
      <Button
        target={props.action}
        label={props.actionLabel}
        modifiers={[
          buttonStyle(filled ? 'borderedProminent' : 'bordered'),
          tint(c.button),
          ...(filled ? [foregroundStyle(c.buttonText)] : []),
          controlSize('small'),
        ]}
      />
    ) : null;
  // Fills up from the start to the planned end on its own, then stays full.
  const progress = (c: TimerPalette) =>
    props.progressTo > props.progressFrom ? (
      <ProgressView
        timerInterval={{ lower: new Date(props.progressFrom), upper: new Date(props.progressTo) }}
        countsDown={false}
        modifiers={[progressViewStyle('linear'), tint(c.accent), labelsHidden()]}
      />
    ) : null;
  // Past its stale date (#125): only the awake timer has one, the day end. iOS keeps a stale
  // Live Activity on screen until the app ends it, so instead of counting on into the night
  // it says the day is over, without a clock, button or bar.
  if (env.isStale) {
    const quiet = (c: TimerPalette, size: number | null) => (
      <HStack spacing={10}>
        {size !== null && <Image systemName="moon.stars.fill" size={size} color={c.accent} />}
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle(c.title)]}>
            Day ended
          </Text>
          <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(c.accent)]}>
            The awake timer is off for the night
          </Text>
        </VStack>
        <Spacer />
      </HStack>
    );
    return {
      banner: (
        <VStack modifiers={[padding({ all: 16 }), activityBackgroundTint(banner.background)]}>
          {quiet(banner, 24)}
        </VStack>
      ),
      compactLeading: <Image systemName="moon.stars.fill" size={16} color={island.accent} />,
      compactTrailing: <Text modifiers={[foregroundStyle(island.clock)]}>Night</Text>,
      minimal: <Image systemName="moon.stars.fill" size={14} color={island.accent} />,
      expandedLeading: <Image systemName="moon.stars.fill" size={22} color={island.accent} />,
      expandedTrailing: <Spacer />,
      expandedBottom: quiet(island, null),
    };
  }
  return {
    banner: (
      <VStack
        spacing={10}
        modifiers={[padding({ all: 16 }), activityBackgroundTint(banner.background)]}>
        <HStack spacing={12}>
          {icon(28, banner.accent)}
          <VStack alignment="leading" spacing={2}>
            <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle(banner.title)]}>
              {props.title}
            </Text>
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(banner.accent)]}>
              {props.subtitle}
            </Text>
          </VStack>
          <Spacer />
          <VStack alignment="trailing" spacing={6}>
            {timer(34, banner.clock)}
            {button(banner, true)}
          </VStack>
        </HStack>
        {progress(banner)}
      </VStack>
    ),
    compactLeading: icon(16, island.accent),
    compactTrailing: (
      <Text
        date={started}
        dateStyle="timer"
        modifiers={[
          monospacedDigit(),
          foregroundStyle(island.clock),
          frame({ width: 56, alignment: 'trailing' }),
        ]}
      />
    ),
    minimal: icon(14, island.accent),
    expandedLeading: (
      <HStack spacing={8}>
        {icon(22, island.accent)}
        <Text modifiers={[font({ textStyle: 'headline' })]}>{props.title}</Text>
      </HStack>
    ),
    expandedTrailing: timer(28, island.clock),
    expandedBottom: (
      <VStack spacing={8}>
        <HStack>
          <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(island.accent)]}>
            {props.subtitle}
          </Text>
          <Spacer />
          {button(island, false)}
        </HStack>
        {progress(island)}
      </VStack>
    ),
  };
});

function propsFor(t: LiveTimer): TimerActivityProps {
  const progress = timerProgress(t);
  return {
    title: t.title,
    subtitle: activitySubtitle(t),
    // SwiftUI's timer style counts down to a future date and up from a past one.
    start: t.countdownTo ?? t.start,
    icon: ICON[t.kind],
    light: timerPalette(t.kind, 'light'),
    dark: timerPalette(t.kind, 'dark'),
    progressFrom: progress?.from ?? 0,
    progressTo: progress?.to ?? 0,
    action: t.action ?? '',
    actionLabel: t.action ? TIMER_ACTION_LABEL[t.action] : '',
  };
}

/** A timer as Live Activity props, as JSON: for the relay to start it by push (#108). */
export function activityPropsJson(t: LiveTimer): string | null {
  return JSON.stringify(propsFor(t));
}

/** Android only: an iPhone gets its morning timer by a push from the relay (#108). */
export async function scheduleLiveTimers(_timers: LiveTimer[], _channelId: string): Promise<void> {}

let shown = '';
let problem: string | null = null;

export function liveTimerProblem(): string | null {
  return problem;
}

const listeners = new Set<() => void>();

/** For Settings: the refusal often arrives after the screen drew, as the app comes to the front. */
export function subscribeLiveTimerProblem(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setProblem(next: string | null) {
  if (next === problem) return;
  problem = next;
  listeners.forEach((l) => l());
}

/**
 * Live Activities on the lock screen and in the Dynamic Island, one per running timer and one for
 * the awake timer. The timer text counts on its own, so an activity only changes when a timer
 * starts or stops. Activities
 * are interchangeable: existing ones are updated to the current timers, extra ones end.
 */
export async function syncLiveTimers(timers: LiveTimer[], _channelId: string): Promise<boolean> {
  try {
    const sorted = timers.slice().sort((a, b) => a.start - b.start);
    const wanted = sorted.map(propsFor);
    const activities = TimerActivity.getInstances();
    const signature = JSON.stringify(wanted);
    if (signature === shown && activities.length === wanted.length) {
      reportLiveTimers(
        `${count(wanted.length, 'timer')}, unchanged; iOS shows ${count(activities.length, 'Live Activity')}`,
      );
      return true;
    }

    reportLiveTimers(
      `updating ${count(wanted.length, 'timer')}; iOS had ${count(activities.length, 'Live Activity')}`,
    );
    let replaced = 0;
    for (let i = 0; i < Math.max(activities.length, wanted.length); i++) {
      const activity = activities[i];
      const props = wanted[i];
      // The awake timer goes stale at the end of the day if the app has not removed it.
      const until = sorted[i]?.until;
      const stale = until != null ? new Date(until) : undefined;
      if (activity && props) {
        try {
          const update = activity.update(props, stale);
          await withTimeout(update, ANSWER_MS, 'Updating the Live Activity');
        } catch {
          // One iOS no longer answers for: replace it.
          await withTimeout(activity.end('immediate'), ANSWER_MS, 'Ending').catch(() => {});
          TimerActivity.start(props, undefined, stale);
          replaced++;
        }
      } else if (activity) {
        await withTimeout(activity.end('immediate'), ANSWER_MS, 'Ending the Live Activity');
      } else if (props) {
        TimerActivity.start(props, undefined, stale);
      }
    }
    shown = signature;
    reportLiveTimers(
      `${count(wanted.length, 'timer')}; iOS shows ` +
        count(TimerActivity.getInstances().length, 'Live Activity') +
        (replaced ? `; replaced ${replaced} that did not answer` : ''),
    );
    // Keep a refusal visible after the timer stopped, until one shows.
    if (wanted.length) setProblem(null);
    return true;
  } catch (e) {
    // Live Activities switched off in Settings, or not supported: plain notifications instead.
    shown = '';
    setProblem(errorText(e));
    reportLiveTimers(`iOS refused the Live Activity: ${errorText(e)}`);
    return false;
  }
}

function count(n: number, noun: string): string {
  const plural = noun.endsWith('y') ? `${noun.slice(0, -1)}ies` : `${noun}s`;
  return `${n} ${n === 1 ? noun : plural}`;
}
