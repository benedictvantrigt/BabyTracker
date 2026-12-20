import { DEFAULT_DASHBOARD, type DashboardLayout } from './dashboard';
import type { Weekday } from './duty-days';

// Every record is an immutable-id row with timestamps and a soft-delete marker,
// so the Phase 2 sync layer can replicate it as a last-writer-wins change log.

export type EntryKind =
  'feeding' | 'sleep' | 'diaper' | 'tummy' | 'pumping' | 'temperature' | 'growth';

export type FeedingType = 'breast_milk' | 'formula' | 'fortified' | 'solid';
export type FeedingMethod = 'left' | 'right' | 'both' | 'bottle' | 'self';

export interface FeedingData {
  type: FeedingType;
  method: FeedingMethod;
  /** Millilitres; only meaningful for bottle feeds. */
  amount?: number;
}

export interface SleepData {
  nap: boolean;
}

export type DiaperColor = 'black' | 'brown' | 'green' | 'yellow';

export interface DiaperData {
  wet: boolean;
  solid: boolean;
  color?: DiaperColor;
}

/** Tummy time is a timer with nothing else to record. */
export type TummyData = Record<string, never>;

export type PumpingSide = 'left' | 'right' | 'both';

export interface PumpingData {
  side: PumpingSide;
  /** Millilitres. */
  amount?: number;
}

export type TemperatureSite = 'armpit' | 'rectal' | 'ear' | 'forehead';

export interface TemperatureData {
  /** Degrees Celsius, to one decimal. */
  celsius: number;
  site?: TemperatureSite;
}

/** One measurement session; at least one of the three is set. */
export interface GrowthData {
  weightGrams?: number;
  lengthCm?: number;
  headCm?: number;
}

export interface EntryDataMap {
  feeding: FeedingData;
  sleep: SleepData;
  diaper: DiaperData;
  tummy: TummyData;
  pumping: PumpingData;
  temperature: TemperatureData;
  growth: GrowthData;
}

interface EntryBase<K extends EntryKind> {
  id: string;
  childId: string;
  kind: K;
  /** Epoch ms. */
  start: number;
  /** Epoch ms; `null` means the timer is still running. Instant entries use `end === start`. */
  end: number | null;
  data: EntryDataMap[K];
  notes: string;
  /** Free-form labels, e.g. "teething"; see `normalizeTags`. */
  tags: string[];
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export type FeedingEntry = EntryBase<'feeding'>;
export type SleepEntry = EntryBase<'sleep'>;
export type DiaperEntry = EntryBase<'diaper'>;
export type TummyEntry = EntryBase<'tummy'>;
export type PumpingEntry = EntryBase<'pumping'>;
export type TemperatureEntry = EntryBase<'temperature'>;
export type GrowthEntry = EntryBase<'growth'>;
export type Entry =
  | FeedingEntry
  | SleepEntry
  | DiaperEntry
  | TummyEntry
  | PumpingEntry
  | TemperatureEntry
  | GrowthEntry;

export type EntryOf<K extends EntryKind> = Extract<Entry, { kind: K }>;

/** Fields a caller provides when creating or editing an entry. */
export type EntryInput<K extends EntryKind = EntryKind> = {
  [P in K]: {
    kind: P;
    start: number;
    end: number | null;
    data: EntryDataMap[P];
    notes?: string;
    /** Left out when editing: the entry keeps its tags. */
    tags?: string[];
  };
}[K];

export interface Child {
  id: string;
  name: string;
  /** ISO date (YYYY-MM-DD) or null when unknown. */
  birthDate: string | null;
  /** ISO due date for a baby born early; the sleep schedule counts age from it. */
  dueDate: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

/**
 * A day schedule the family set up themselves (#126). Times are minutes for a day that
 * starts at 07:00, like the built-in stages, so a different day start shifts it as well.
 */
export interface CustomSchedule {
  /** Naps in time order, as in-bed times. */
  naps: { start: number; end: number }[];
  bedtime: number;
  /**
   * The age-based stage when the schedule was made, or '' when the age was unknown. Once
   * the baby reaches a different stage, Settings points it out.
   */
  ageStage: string;
}

export interface Settings {
  activeChildId: string | null;
  /** Follow the age-based day schedule for naps and bedtime (else the awake window). */
  sleepSchedule: boolean;
  /** Schedule stage id picked by hand, or '' to follow the child's age. */
  scheduleStage: string;
  /** Follow the family's own schedule (`customSchedule`) instead of the age schedule. */
  useCustomSchedule: boolean;
  /** The family's own schedule; kept when switching back to the age schedule. */
  customSchedule: CustomSchedule | null;
  /** Minutes before a planned nap or bedtime that the reminder fires. */
  napLeadMinutes: number;
  /** Minutes awake after a sleep before the nap reminder fires (without the schedule). */
  awakeWindowMinutes: number;
  /** Minutes after the start of the last feed before the next one is due. */
  feedIntervalMinutes: number;
  /** Daytime window, as minutes after local midnight. Outside it is "night". */
  dayStartMinute: number;
  dayEndMinute: number;
  /** Nap, wake and bedtime reminders on this phone (per phone since 0.14.1, not synced). */
  napReminders: boolean;
  /** Feed reminders during the day on this phone (per phone since 0.14.1, not synced). */
  feedRemindersDay: boolean;
  /** Feed alarms at night on this phone (per phone since 0.14.1, not synced). */
  feedAlarmNight: boolean;
  /** Today-screen cards: display order and which are turned off (per phone). */
  dashboardLayout: DashboardLayout;
  /**
   * Left and Right on the Feeding card start a timer; when off they log the feed at one
   * moment, without a length (per phone, not synced).
   */
  feedTimer: boolean;
  /**
   * Days of the week this phone is on duty (per phone, not synced): only then does it show
   * reminders and running-timer notifications. A day runs from day start to day start.
   */
  dutyDays: Weekday[];
  /** Whether this phone shows the awake timer outside the app (per phone, not synced). */
  awakeTimer: boolean;
  /**
   * Whether this phone shows a running sleep timer outside the app: notification, Live
   * Activity or Live Update (per phone, not synced).
   */
  sleepTimer: boolean;
  /**
   * Whether the family tracks night sleep (shared since 0.14: it decides what either phone
   * can record). When off it tracks day sleep only: no sleep timer starts at night, the morning counts from the day start, and
   * the Today screen leaves out night totals. Night entries already logged stay.
   */
  nightSleep: boolean;
  /**
   * iPhone with iOS 26+: the night feed reminder rings as an AlarmKit alarm, also in silent
   * mode and Focus (per phone, not synced). Elsewhere the setting has no effect.
   */
  nightFeedAlarmKit: boolean;
  /**
   * This phone's name in partner sync (#135, per phone, not synced as a setting: it goes to
   * the other phones as the sealed device label). Empty: the phone's own device name.
   */
  phoneName: string;
  /** Reflux timer (#93): keep the baby upright for a while after each milk feed. */
  refluxTimer: boolean;
  /** How long the baby stays upright after a feed, in minutes. */
  refluxMinutes: number;
}

/** Reminder rules shared by the phones of a family; the rest of Settings is per phone. */
export const SHARED_SETTINGS = [
  'sleepSchedule',
  'scheduleStage',
  'useCustomSchedule',
  'customSchedule',
  'napLeadMinutes',
  'awakeWindowMinutes',
  'feedIntervalMinutes',
  'dayStartMinute',
  'dayEndMinute',
  'refluxTimer',
  'refluxMinutes',
  'nightSleep',
] as const satisfies readonly (keyof Settings)[];

export type SharedSettings = Pick<Settings, (typeof SHARED_SETTINGS)[number]>;

export const DEFAULT_SETTINGS: Settings = {
  activeChildId: null,
  sleepSchedule: true,
  scheduleStage: '',
  useCustomSchedule: false,
  customSchedule: null,
  napLeadMinutes: 15,
  awakeWindowMinutes: 90,
  feedIntervalMinutes: 240,
  dayStartMinute: 7 * 60,
  dayEndMinute: 19 * 60 + 30,
  napReminders: true,
  feedRemindersDay: false,
  feedAlarmNight: true,
  dashboardLayout: DEFAULT_DASHBOARD,
  feedTimer: true,
  dutyDays: [0, 1, 2, 3, 4, 5, 6],
  awakeTimer: true,
  sleepTimer: true,
  nightSleep: true,
  nightFeedAlarmKit: true,
  refluxTimer: false,
  refluxMinutes: 30,
  phoneName: '',
};
