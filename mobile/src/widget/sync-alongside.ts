/**
 * After a widget or lock-screen tap wrote something, the app may have only seconds before iOS
 * suspends it (about 25 here: WidgetWakeModule). Refreshing the lock-screen timers can take
 * longer than that (each Live Activity call may wait seconds), so sending the change to the
 * partner phones waited behind it and was cut off: a nap started from the lock screen reached
 * them only when the app next ran, 10+ minutes later. So the sync starts first and runs
 * alongside the refresh; a failure in either does not stop the other.
 */
export async function syncAlongside(
  sync: () => Promise<unknown>,
  refresh: () => Promise<unknown>,
): Promise<void> {
  const sent = Promise.resolve()
    .then(sync)
    .catch(() => {});
  // Started only after the sync has made its first request.
  await Promise.resolve();
  await Promise.all([sent, refresh().catch(() => {})]);
}
