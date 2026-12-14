/// <reference types="jest" />
/// <reference types="node" />
import { nodeDb } from '@/db/node-db';
import { Repo } from '@/db/repo';
import { migrate } from '@/db/schema';

import type { SyncEngine } from '../engine';
import { publishMornings } from '../mornings';

let mockToken: string | null = 'ab'.repeat(32);
jest.mock('@/notifications/live-start', () => ({ liveStartToken: () => mockToken }));
jest.mock('@/notifications/live-timers', () => ({
  activityPropsJson: (t: { title: string; start: number }) =>
    JSON.stringify({ title: t.title, start: t.start }),
}));

async function setup() {
  const db = nodeDb();
  await migrate(db);
  // Monday 26 Oct 2026, 20:00: the next day starts are Tuesday to Thursday 07:00.
  const now = new Date(2026, 9, 26, 20, 0).getTime();
  const repo = new Repo(db, { uuid: () => Math.random().toString(36).slice(2), now: () => now });
  await repo.addChild('Micky', null);
  await repo.updateSettings({ nightSleep: false, sleepSchedule: false });
  const setMornings = jest.fn(async () => ({ ok: true }));
  const engine = { client: { familyId: 'f', deviceId: 'd', setMornings } } as unknown as SyncEngine;
  return { repo, engine, setMornings, now };
}

describe('publishMornings (#108)', () => {
  beforeEach(() => {
    mockToken = 'ab'.repeat(32);
  });

  it('hands the relay the coming day starts without the name, once per change', async () => {
    const { repo, engine, setMornings, now } = await setup();
    await publishMornings(repo, engine, now);
    expect(setMornings).toHaveBeenCalledTimes(1);
    const [mornings] = setMornings.mock.calls[0] as unknown as [
      { at: number; until: number; props: string }[],
    ];
    expect(mornings.map((m) => new Date(m.at).getDate())).toEqual([27, 28, 29]);
    expect(mornings.every((m) => new Date(m.at).getHours() === 7)).toBe(true);
    expect(mornings.some((m) => m.props.includes('Micky'))).toBe(false);

    await publishMornings(repo, engine, now);
    expect(setMornings).toHaveBeenCalledTimes(1);

    await repo.updateSettings({ awakeTimer: false });
    await publishMornings(repo, engine, now);
    expect(setMornings).toHaveBeenCalledTimes(2);
    expect(setMornings.mock.calls[1]).toEqual([[]]);
  });

  it('sends nothing without a push-to-start mockToken', async () => {
    mockToken = null;
    const { repo, engine, setMornings, now } = await setup();
    await publishMornings(repo, engine, now);
    expect(setMornings).not.toHaveBeenCalled();
  });
});
