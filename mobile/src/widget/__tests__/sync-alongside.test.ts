import { syncAlongside } from '../sync-alongside';

describe('syncAlongside', () => {
  it('starts the sync first and does not wait for the refresh to send', async () => {
    const order: string[] = [];
    let finishRefresh = () => {};
    const done = syncAlongside(
      async () => {
        order.push('sync');
      },
      () => {
        order.push('refresh');
        return new Promise<void>((resolve) => (finishRefresh = resolve));
      },
    );
    await new Promise((r) => setTimeout(r, 0));
    // The sync is done while the refresh still runs.
    expect(order).toEqual(['sync', 'refresh']);
    finishRefresh();
    await done;
  });

  it('keeps going when either part fails', async () => {
    const refresh = jest.fn(() => Promise.resolve());
    await expect(syncAlongside(() => Promise.reject(new Error('offline')), refresh)).resolves.toBe(
      undefined,
    );
    expect(refresh).toHaveBeenCalled();
    const sync = jest.fn(() => Promise.resolve());
    await expect(syncAlongside(sync, () => Promise.reject(new Error('busy')))).resolves.toBe(
      undefined,
    );
    expect(sync).toHaveBeenCalled();
  });
});
