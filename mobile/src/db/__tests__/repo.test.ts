/// <reference types="jest" />
/// <reference types="node" />
import { nodeDb } from '../node-db';
import { Repo, ValidationError } from '../repo';
import { SCHEMA_VERSION, migrate } from '../schema';
import type { Settings } from '@/domain/types';

const memoryDb = () => nodeDb();

async function setup() {
  const db = memoryDb();
  await migrate(db);
  let clock = new Date(2026, 9, 26, 12, 0).getTime();
  let n = 0;
  const repo = new Repo(db, { uuid: () => `id-${++n}`, now: () => clock });
  const child = await repo.addChild(' Micky ', '2026-08-01');
  return {
    db,
    repo,
    child,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

describe('Repo', () => {
  it('migrates idempotently', async () => {
    const db = memoryDb();
    await migrate(db);
    await migrate(db);
    const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
    expect(row?.user_version).toBe(SCHEMA_VERSION);
  });

  it('creates the first child as the active child', async () => {
    const { repo, child } = await setup();
    expect(child.name).toBe('Micky');
    expect((await repo.getSettings()).activeChildId).toBe(child.id);
    await expect(repo.addChild('  ', null)).rejects.toBeInstanceOf(ValidationError);
  });

  it('stores a due date for a baby born early', async () => {
    const { repo, child } = await setup();
    expect(child.dueDate).toBeNull();
    await repo.updateChild(child.id, {
      name: 'Micky',
      birthDate: '2026-08-01',
      dueDate: '2026-09-01',
    });
    const [stored] = await repo.listChildren();
    expect(stored).toMatchObject({ birthDate: '2026-08-01', dueDate: '2026-09-01' });
  });

  it('round-trips entries and lists running timers regardless of age', async () => {
    const { repo, child, now, advance } = await setup();
    const sleep = await repo.startTimer(child.id, 'sleep', { nap: true });
    advance(3 * 60 * 60_000);
    const diaper = await repo.addEntry(child.id, {
      kind: 'diaper',
      start: now(),
      end: now(),
      data: { wet: true, solid: false, color: 'yellow' },
      notes: '  ok ',
    });

    const listed = await repo.listEntries(child.id, now() - 60_000);
    expect(listed.map((e) => e.id)).toEqual([diaper.id, sleep.id]);
    expect(listed[0]).toMatchObject({
      data: { wet: true, solid: false, color: 'yellow' },
      notes: 'ok',
    });
    expect(listed[1].end).toBeNull();
  });

  it('stores tags, keeps them when an edit leaves them out, and lists them by use', async () => {
    const { repo, child, now, advance } = await setup();
    const diaper = (tags?: string[]) =>
      ({
        kind: 'diaper',
        start: now(),
        end: now(),
        data: { wet: true, solid: false },
        tags,
      }) as const;
    const a = await repo.addEntry(child.id, diaper(['#Teething', ' teething ', '', 'Daycare']));
    expect(a.tags).toEqual(['Teething', 'Daycare']);
    expect((await repo.getEntry(a.id))?.tags).toEqual(['Teething', 'Daycare']);

    advance(60_000);
    await repo.updateEntry(a.id, { ...diaper(), notes: 'edited' });
    expect((await repo.getEntry(a.id))?.tags).toEqual(['Teething', 'Daycare']);
    await repo.updateEntry(a.id, diaper(['daycare']));
    expect((await repo.getEntry(a.id))?.tags).toEqual(['daycare']);

    advance(60_000);
    await repo.addEntry(child.id, diaper(['grandma']));
    await repo.addEntry(child.id, diaper(['grandma']));
    advance(60_000);
    await repo.addEntry(child.id, diaper(['Daycare', 'grandma']));
    const deleted = await repo.addEntry(child.id, diaper(['gone']));
    await repo.deleteEntry(deleted.id);
    expect(await repo.listTags(child.id)).toEqual(['grandma', 'Daycare']);
  });

  it('accepts entries from phones without tags', async () => {
    const { repo, child, now } = await setup();
    const row = {
      id: 'remote-1',
      childId: child.id,
      kind: 'diaper',
      start: now(),
      end: now(),
      data: { wet: true, solid: false },
      notes: '',
      createdAt: now(),
      updatedAt: now(),
      deletedAt: null,
    };
    await repo.applyRemote([{ type: 'entry', row: row as never }], 1);
    expect((await repo.getEntry('remote-1'))?.tags).toEqual([]);
  });

  it('switching sides stops the running feed and starts a new one', async () => {
    const { repo, child, advance, now } = await setup();
    const left = await repo.startTimer(child.id, 'feeding', {
      type: 'breast_milk',
      method: 'left',
    });
    advance(10 * 60_000);
    const right = await repo.startTimer(child.id, 'feeding', {
      type: 'breast_milk',
      method: 'right',
    });
    expect((await repo.getEntry(left.id))?.end).toBe(now());
    expect((await repo.getEntry(right.id))?.end).toBeNull();

    advance(5 * 60_000);
    expect(await repo.stopEntry(right.id)).toBe('stopped');
    expect(await repo.stopEntry(right.id)).toBe(false);
    expect((await repo.getEntry(right.id))?.end).toBe(now());
  });

  it('discards a sleep stopped within 30 seconds, and syncs that as a delete (#89)', async () => {
    const { repo, child, now, advance } = await setup();
    await repo.startSync({ familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 }, false, [
      { id: 'me', addedBy: null },
    ]);
    const earlier = await repo.startTimer(child.id, 'sleep', { nap: true });
    advance(45 * 60_000);
    expect(await repo.stopEntry(earlier.id)).toBe('stopped');
    const woke = now();

    advance(60 * 60_000);
    const misTap = await repo.startTimer(child.id, 'sleep', { nap: true });
    advance(29_000);
    expect(await repo.sleepDiscardedSince(child.id, now() - 5_000)).toBe(false);
    expect(await repo.stopEntry(misTap.id)).toBe('discarded');
    expect(await repo.stopEntry(misTap.id)).toBe(false);

    const stored = await repo.getEntry(misTap.id);
    expect(stored?.deletedAt).toBe(now());
    expect(stored?.end).toBe(now());
    // The earlier sleep is the last one again, so "awake since" falls back to its end.
    const sleeps = (await repo.listEntries(child.id, 0)).filter((e) => e.kind === 'sleep');
    expect(sleeps.map((e) => e.id)).toEqual([earlier.id]);
    expect(sleeps[0].end).toBe(woke);
    // The partner gets the deleted row.
    const outbox = await repo.outboxBatch(100);
    const last = JSON.parse(outbox[outbox.length - 1].body);
    expect(last.row.id).toBe(misTap.id);
    expect(last.row.deletedAt).toBe(now());

    expect(await repo.sleepDiscardedSince(child.id, now() - 5_000)).toBe(true);
    advance(6_000);
    expect(await repo.sleepDiscardedSince(child.id, now() - 5_000)).toBe(false);
  });

  it('keeps a sleep of 30 seconds or more, and short feeds and tummy time (#89)', async () => {
    const { repo, child, advance } = await setup();
    const sleep = await repo.startTimer(child.id, 'sleep', { nap: true });
    advance(30_000);
    expect(await repo.stopEntry(sleep.id)).toBe('stopped');
    const feed = await repo.startTimer(child.id, 'feeding', {
      type: 'breast_milk',
      method: 'left',
    });
    advance(5_000);
    expect(await repo.stopEntry(feed.id)).toBe('stopped');
    const tummy = await repo.startTimer(child.id, 'tummy', {});
    advance(5_000);
    expect(await repo.stopEntry(tummy.id)).toBe('stopped');
    expect((await repo.listEntries(child.id, 0)).length).toBe(3);
  });

  it('starts a timer at a given earlier time, never a later one', async () => {
    const { repo, child, advance, now } = await setup();
    const tapped = now();
    advance(20_000);
    const sleep = await repo.startTimer(child.id, 'sleep', { nap: true }, tapped);
    expect(sleep.start).toBe(tapped);
    const later = await repo.startTimer(child.id, 'sleep', { nap: true }, now() + 60_000);
    expect(later.start).toBe(now());
    expect((await repo.getEntry(sleep.id))?.end).toBe(now());
  });

  it('rereads as a remote change, so sync does not push again', async () => {
    const { repo } = await setup();
    const listener = jest.fn();
    repo.subscribe(listener);
    repo.reread();
    expect(listener).toHaveBeenCalledWith({ remote: true });
  });

  it('soft-deletes and restores, notifying subscribers', async () => {
    const { repo, child, now } = await setup();
    const listener = jest.fn();
    repo.subscribe(listener);
    const e = await repo.addEntry(child.id, {
      kind: 'diaper',
      start: now(),
      end: now(),
      data: { wet: true, solid: true },
    });
    await repo.deleteEntry(e.id);
    expect(await repo.listEntries(child.id, 0)).toEqual([]);
    expect((await repo.getEntry(e.id))?.deletedAt).toBe(now());
    await repo.restoreEntry(e.id);
    expect(await repo.listEntries(child.id, 0)).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid edits', async () => {
    const { repo, child, now } = await setup();
    const e = await repo.addEntry(child.id, {
      kind: 'sleep',
      start: now() - 60_000,
      end: now(),
      data: { nap: true },
    });
    await expect(
      repo.updateEntry(e.id, {
        kind: 'sleep',
        start: now(),
        end: now() - 60_000,
        data: { nap: true },
      }),
    ).rejects.toThrow(/before the start/);
  });

  it('stores settings over defaults', async () => {
    const { repo } = await setup();
    await repo.updateSettings({ awakeWindowMinutes: 105, feedAlarmNight: false });
    const s = await repo.getSettings();
    expect(s.awakeWindowMinutes).toBe(105);
    expect(s.feedAlarmNight).toBe(false);
    expect(s.feedIntervalMinutes).toBe(240);
  });

  it('ends the day at the schedule\'s bedtime but syncs the stored "Day ends" (#136)', async () => {
    const { repo } = await setup();
    await repo.startSync({ familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 }, false, [
      { id: 'me', addedBy: null },
    ]);
    // Born 1 Aug, so 12 weeks on 26 Oct: that stage goes to bed at 19:00.
    expect((await repo.getSettings()).dayEndMinute).toBe(19 * 60);
    await repo.updateSettings({ sleepSchedule: false });
    expect((await repo.getSettings()).dayEndMinute).toBe(19 * 60 + 30);
    await repo.updateSettings({ sleepSchedule: true, napLeadMinutes: 20 });
    const sent = (await repo.outboxBatch(100))
      .map((r) => JSON.parse(r.body))
      .filter((b) => b.type === 'settings');
    expect(sent[sent.length - 1].row.values.dayEndMinute).toBe(19 * 60 + 30);
  });

  it('stores the dashboard layout and drops unknown cards', async () => {
    const { repo } = await setup();
    expect((await repo.getSettings()).dashboardLayout).toEqual({
      order: ['timers', 'sleep', 'feeding', 'diaper', 'records', 'today'],
      off: [],
    });
    const layout = {
      order: ['today', 'records', 'diaper', 'feeding', 'sleep', 'timers'],
      off: ['feeding'],
    } as const;
    await repo.updateSettings({ dashboardLayout: { order: [...layout.order], off: ['feeding'] } });
    expect((await repo.getSettings()).dashboardLayout).toEqual(layout);
    await repo.updateSettings({
      dashboardLayout: { order: ['diaper', 'weather'], off: ['weather'] } as never,
    });
    expect((await repo.getSettings()).dashboardLayout).toEqual({
      order: ['diaper', 'timers', 'sleep', 'feeding', 'records', 'today'],
      off: [],
    });
  });

  it('migrates the layout stored by 0.5 and older', async () => {
    const { db, repo } = await setup();
    await db.runAsync('INSERT INTO settings (key, value) VALUES (?, ?)', [
      'dashboardCards',
      JSON.stringify(['diaper', 'sleep']),
    ]);
    expect((await repo.getSettings()).dashboardLayout).toEqual({
      order: ['diaper', 'sleep', 'timers', 'feeding', 'records', 'today'],
      off: ['timers', 'feeding', 'records', 'today'],
    });
    // Once a new layout is saved it wins over the old key.
    await repo.updateSettings({ dashboardLayout: { order: ['sleep'], off: [] } });
    expect((await repo.getSettings()).dashboardLayout.off).toEqual([]);
  });

  // Runs the migrations from `version` on over settings an older version left behind.
  async function upgrade(version: number, settings: Record<string, unknown>) {
    const { db, repo } = await setup();
    for (const [key, value] of Object.entries(settings)) {
      await db.runAsync('INSERT INTO settings (key, value) VALUES (?, ?)', [
        key,
        JSON.stringify(value),
      ]);
    }
    await db.execAsync(`PRAGMA user_version = ${version}`);
    await migrate(db);
    const rows = await db.getAllAsync<{ key: string }>('SELECT key FROM settings', []);
    return { settings: await repo.getSettings(), keys: rows.map((r) => r.key) };
  }
  const switches = (s: Settings) => [s.napReminders, s.feedRemindersDay, s.feedAlarmNight];
  const HERE_KEYS = ['napRemindersHere', 'feedRemindersHere', 'remindersOnThisPhone'];

  describe('upgrading from 0.13: duty days replace the "reminders on this phone" switches', () => {
    it('takes a phone with both switched off off duty', async () => {
      const { settings, keys } = await upgrade(5, {
        napRemindersHere: false,
        feedRemindersHere: false,
        dutyDays: [1, 2],
      });
      expect(settings.dutyDays).toEqual([]);
      expect(switches(settings)).toEqual([true, false, true]);
      expect(keys.filter((k) => HERE_KEYS.includes(k))).toEqual([]);
    });

    it('does the same for the single switch of 0.11 and older', async () => {
      const { settings } = await upgrade(5, { remindersOnThisPhone: false });
      expect(settings.dutyDays).toEqual([]);
      expect(switches(settings)).toEqual([true, false, true]);
    });

    it('turns the feed reminders off on a phone that only had those off', async () => {
      const { settings, keys } = await upgrade(5, { feedRemindersHere: false, dutyDays: [3] });
      expect(settings.dutyDays).toEqual([3]);
      expect(switches(settings)).toEqual([true, false, false]);
      expect(keys.filter((k) => HERE_KEYS.includes(k))).toEqual([]);
    });

    it('leaves a phone with the switches on alone', async () => {
      const { settings } = await upgrade(5, { napRemindersHere: true, dutyDays: [0, 6] });
      expect(settings.dutyDays).toEqual([0, 6]);
      expect(switches(settings)).toEqual([true, false, true]);
    });
  });

  describe('upgrading from 0.14.0: the reminder switches are per phone', () => {
    it('turns nap reminders off on a phone that had them off here', async () => {
      const { settings, keys } = await upgrade(6, {
        napRemindersHere: false,
        feedRemindersDay: true,
      });
      expect(switches(settings)).toEqual([false, true, true]);
      expect(keys).not.toContain('napRemindersHere');
    });

    it('keeps what this phone had', async () => {
      const { settings } = await upgrade(6, { napReminders: false, feedAlarmNight: false });
      expect(switches(settings)).toEqual([false, false, false]);
    });
  });

  it('keeps the reminder switches on this phone only', async () => {
    const { repo } = await setup();
    const state = { familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 };
    await repo.startSync(state, false, [{ id: 'me', addedBy: null }]);
    const before = await repo.outboxBatch(100);
    await repo.updateSettings({ napReminders: false, feedAlarmNight: false });
    expect(await repo.outboxBatch(100)).toEqual(before);
  });

  it('keeps the phone name on this phone: it goes out as the device label (#135)', async () => {
    const { repo } = await setup();
    const state = { familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 };
    await repo.startSync(state, false, [{ id: 'me', addedBy: null }]);
    const before = await repo.outboxBatch(100);
    await repo.updateSettings({ phoneName: 'Dad’s iPhone' });
    expect(await repo.outboxBatch(100)).toEqual(before);
    expect((await repo.getSettings()).phoneName).toBe('Dad’s iPhone');
  });

  it('shares night sleep with the partner phones', async () => {
    const { repo } = await setup();
    const state = { familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 };
    await repo.startSync(state, false, [{ id: 'me', addedBy: null }]);
    const before = await repo.outboxBatch(100);
    await repo.updateSettings({ nightSleep: false });
    const after = await repo.outboxBatch(100);
    expect(after.length).toBe(before.length + 1);
    expect(JSON.parse(after[after.length - 1].body).row.values.nightSleep).toBe(false);
  });

  it('shares the own sleep schedule, also with phones that do not know it yet', async () => {
    const { repo, advance, now } = await setup();
    const state = { familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 };
    await repo.startSync(state, false, [{ id: 'me', addedBy: null }]);
    const custom = { naps: [{ start: 600, end: 660 }], bedtime: 1140, ageStage: 'm4' };
    await repo.updateSettings({ useCustomSchedule: true, customSchedule: custom });
    const out = await repo.outboxBatch(100);
    const values = JSON.parse(out[out.length - 1].body).row.values;
    expect(values).toMatchObject({ useCustomSchedule: true, customSchedule: custom });

    // A partner phone changes the schedule.
    advance(1000);
    const theirs = { ...custom, bedtime: 1170 };
    await repo.applyRemote(
      [
        {
          type: 'settings',
          row: { id: 'family', updatedAt: now(), values: { ...values, customSchedule: theirs } },
        },
      ],
      1,
    );
    expect((await repo.getSettings()).customSchedule).toEqual(theirs);

    // A phone on an older version sends the shared settings without the own schedule.
    advance(1000);
    const { useCustomSchedule: _u, customSchedule: _c, ...older } = values;
    await repo.applyRemote(
      [
        {
          type: 'settings',
          row: { id: 'family', updatedAt: now(), values: { ...older, napLeadMinutes: 20 } },
        },
      ],
      2,
    );
    expect(await repo.getSettings()).toMatchObject({
      napLeadMinutes: 20,
      useCustomSchedule: true,
      customSchedule: theirs,
    });
  });

  it('keeps the duty days on this phone only', async () => {
    const { repo } = await setup();
    expect((await repo.getSettings()).dutyDays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const outboxBefore = await repo.outboxBatch(10);
    await repo.updateSettings({ dutyDays: [1, 3, 5] });
    expect((await repo.getSettings()).dutyDays).toEqual([1, 3, 5]);
    expect(await repo.outboxBatch(10)).toEqual(outboxBefore);
    await repo.updateSettings({ dutyDays: [] });
    expect((await repo.getSettings()).dutyDays).toEqual([]);
  });

  it('keeps a layout per home-screen widget on this phone only', async () => {
    const { repo } = await setup();
    const full = { rows: ['feeding', 'sleep', 'diaper'], showInfo: true };
    expect(await repo.getWidgetLayout(7)).toEqual(full);
    const outboxBefore = await repo.outboxBatch(10);
    await repo.setWidgetLayout(7, { rows: ['sleep'], showInfo: false });
    expect(await repo.getWidgetLayout(7)).toEqual({ rows: ['sleep'], showInfo: false });
    expect(await repo.getWidgetLayout(8)).toEqual(full);
    // Not part of the settings, and nothing to send to the partner's phone.
    expect(await repo.getSettings()).not.toHaveProperty('widgetLayout:7');
    expect(await repo.outboxBatch(10)).toEqual(outboxBefore);
    await repo.deleteWidgetLayout(7);
    expect(await repo.getWidgetLayout(7)).toEqual(full);
  });

  describe('family members (#41)', () => {
    const state = { familyId: 'f', relayUrl: 'https://relay.example', lastSeq: 0 };

    it('starts with the given members and announces them', async () => {
      const { repo } = await setup();
      await repo.startSync(state, true, [{ id: 'me', addedBy: 'inviter' }]);
      expect((await repo.listMembers()).map((m) => [m.id, m.addedBy])).toEqual([['me', 'inviter']]);
      const bodies = (await repo.outboxBatch(10)).map((o) => JSON.parse(o.body));
      expect(bodies).toEqual([{ type: 'member', row: expect.objectContaining({ id: 'me' }) }]);
    });

    it('keeps a removed phone removed, whatever copy arrives later', async () => {
      const { repo, now, advance } = await setup();
      await repo.startSync(state, true, [{ id: 'me', addedBy: null }]);
      const ghost = { id: 'x', addedBy: 'me', updatedAt: now(), removedAt: null };
      await repo.applyRemote([{ type: 'member', row: ghost }], 1);
      expect((await repo.listMembers()).find((m) => m.id === 'x')?.removedAt).toBeNull();

      advance(1000);
      await repo.removeMember('x');
      advance(1000);
      // A newer copy without the removal (e.g. replayed) does not bring it back.
      await repo.applyRemote([{ type: 'member', row: { ...ghost, updatedAt: now() } }], 2);
      expect((await repo.listMembers()).find((m) => m.id === 'x')?.removedAt).not.toBeNull();
    });

    it('puts members in the snapshot and forgets them when sync stops', async () => {
      const { repo } = await setup();
      await repo.startSync(state, false, [{ id: 'me', addedBy: null }]);
      await repo.ackOutbox(Number.MAX_SAFE_INTEGER);
      await repo.enqueueSnapshot();
      const types = (await repo.outboxBatch(100)).map((o) => JSON.parse(o.body).type);
      expect(types).toContain('member');
      await repo.stopSync();
      expect(await repo.listMembers()).toEqual([]);
    });
  });
});
