import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Field } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useAppData } from '@/data/app-data';
import { MAX_PHONE_NAME, cleanPhoneName } from '@/domain/phone-name';
import { formatClock, formatDate, startOfLocalDay } from '@/domain/time';
import { useTheme } from '@/hooks/use-theme';
import { DEFAULT_RELAY_URL, phoneName, useSync } from '@/sync/app-sync';
import type { FamilyDevice } from '@/sync/engine';

export function PartnerSyncCard() {
  const sync = useSync();
  const { settings } = useAppData();
  const { status } = sync;
  const theme = useTheme();
  const [relayUrl, setRelayUrl] = useState(DEFAULT_RELAY_URL);
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<FamilyDevice[] | null>(null);
  const [safetyCode, setSafetyCode] = useState<string | null>(null);

  useEffect(() => {
    if (!status.enabled || !status.lastSyncAt) return;
    sync.devices().then(setDevices, () => {});
    sync.safetyCode().then(setSafetyCode, () => {});
    // Refresh the phone count after each successful sync only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.enabled, status.lastSyncAt]);

  const start = async () => {
    setBusy(true);
    try {
      await sync.createFamily(relayUrl.trim());
      router.push('/sync/invite');
    } catch (e) {
      Alert.alert('Could not start sharing', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const leave = () =>
    Alert.alert(
      'Stop syncing on this phone?',
      'This phone keeps what is logged so far but no longer receives your partner’s updates.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Stop syncing', style: 'destructive', onPress: () => sync.leaveFamily() },
      ],
    );

  const remove = (device: FamilyDevice) =>
    Alert.alert(
      `Remove ${device.trusted ? (device.name ?? 'this phone') : 'the unknown phone'}?`,
      'It stops receiving updates. The other phones switch to a new encryption key, so it cannot read anything logged from now on. What it already has stays on it.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await sync.removeDevice(device.id);
              setDevices(await sync.devices());
              setSafetyCode(await sync.safetyCode());
            } catch (e) {
              Alert.alert('Could not remove', e instanceof Error ? e.message : String(e));
            }
          },
        },
      ],
    );

  const deleteAll = () =>
    Alert.alert(
      'Delete the family?',
      'Removes the family and all its encrypted data from the sync server, and stops syncing on every phone. Each phone keeps what it has logged.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete family',
          style: 'destructive',
          onPress: () =>
            sync
              .deleteFamily()
              .catch((e) =>
                Alert.alert('Could not delete', e instanceof Error ? e.message : String(e)),
              ),
        },
      ],
    );

  if (!status.enabled) {
    return (
      <Card>
        <ThemedText type="smallBold" themeColor="textSecondary">
          PARTNER SYNC
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Log on both phones and see the same timeline. Everything is end-to-end encrypted: the sync
          server only stores data it cannot read.
        </ThemedText>
        <PhoneNameField />
        {!DEFAULT_RELAY_URL && (
          <Field label="Sync server">
            <TextInput
              value={relayUrl}
              onChangeText={setRelayUrl}
              testID="relay-url"
              placeholder="https://…"
              placeholderTextColor={theme.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[styles.input, { color: theme.text, borderColor: theme.border }]}
            />
          </Field>
        )}
        <Button
          label={busy ? 'Starting…' : 'Share with my partner'}
          variant="primary"
          disabled={busy || !/^https?:\/\/.+/.test(relayUrl.trim())}
          onPress={start}
        />
        <Button label="Join my partner" onPress={() => router.push('/sync/join')} />
      </Card>
    );
  }

  const state = status.syncing
    ? 'Syncing…'
    : status.error
      ? status.error
      : status.lastSyncAt
        ? `Synced at ${formatClock(status.lastSyncAt)}`
        : 'Not synced yet';

  const unknown = devices?.filter((d) => !d.trusted) ?? [];

  return (
    <Card>
      <ThemedText type="smallBold" themeColor="textSecondary">
        PARTNER SYNC
      </ThemedText>
      <ThemedText testID="sync-status" style={status.error ? { color: theme.danger } : undefined}>
        {state}
      </ThemedText>
      {devices !== null && devices.length === 1 && (
        <ThemedText type="small" themeColor="textSecondary">
          Only this phone so far
        </ThemedText>
      )}
      {devices !== null &&
        devices.length > 1 &&
        devices.map((d) => (
          <View key={d.id} style={styles.device} testID="family-device">
            <View style={styles.grow}>
              <ThemedText style={d.trusted ? undefined : { color: theme.danger }}>
                {!d.trusted
                  ? 'Unknown phone'
                  : d.thisPhone
                    ? `${phoneName(settings.phoneName)} (this phone)`
                    : (d.name ?? 'Phone')}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {d.lastSeenAt
                  ? `Last synced ${lastSeen(d.lastSeenAt)}`
                  : `Added ${formatDate(d.createdAt)}`}
              </ThemedText>
            </View>
            {!d.thisPhone && <Button label="Remove" variant="danger" onPress={() => remove(d)} />}
          </View>
        ))}
      <PhoneNameField />
      {unknown.length > 0 && (
        <ThemedText type="small" style={{ color: theme.danger }} testID="unknown-phone-warning">
          The sync server lists a phone that none of your phones added. It gets no encryption key
          from this phone and cannot read your log. Remove it; if it keeps coming back, stop syncing
          and start a new family.
        </ThemedText>
      )}
      {safetyCode && devices !== null && devices.length > 1 && (
        <ThemedText type="small" themeColor="textSecondary" testID="safety-code">
          Safety code: {safetyCode}. It is the same on each of your phones when they trust the same
          phones; compare it with your partner.
        </ThemedText>
      )}
      <ThemedText type="small" themeColor="textSecondary" testID="reminder-delivery">
        {status.push
          ? 'Reminders arrive by push from the sync server, so they follow your partner’s logging even while this app is closed.'
          : 'Reminders are scheduled on this phone. Push is not available in this build, so they update when the app syncs.'}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" testID="relay-retention">
        A family whose phones don’t sync for 12 months is deleted from the sync server, and a phone
        that doesn’t sync for 90 days stops getting reminders by push until it syncs again. Your
        phones keep everything they logged.
      </ThemedText>
      <Button
        label="Invite partner"
        variant="primary"
        icon={{ ios: 'qrcode', android: 'qr_code' }}
        onPress={() => router.push('/sync/invite')}
      />
      <Button label="Sync now" disabled={status.syncing} onPress={() => sync.syncNow()} />
      <Button label="Stop syncing on this phone" variant="danger" onPress={leave} />
      <Button label="Delete family" variant="danger" onPress={deleteAll} />
    </Card>
  );
}

/**
 * This phone's name for the other phones (#135). Saved when typing ends; empty brings back
 * the phone's own name. The other phones see it after the next sync.
 */
export function PhoneNameField() {
  const { repo, settings } = useAppData();
  const theme = useTheme();
  const [draft, setDraft] = useState(settings.phoneName);
  const save = () => {
    const name = cleanPhoneName(draft);
    setDraft(name);
    if (name !== settings.phoneName) repo.updateSettings({ phoneName: name }).catch(() => {});
  };
  return (
    <Field label="This phone’s name">
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onBlur={save}
        onSubmitEditing={save}
        testID="phone-name"
        placeholder={phoneName('')}
        placeholderTextColor={theme.textSecondary}
        maxLength={MAX_PHONE_NAME}
        returnKeyType="done"
        autoCorrect={false}
        style={[styles.input, { color: theme.text, borderColor: theme.border }]}
      />
    </Field>
  );
}

function lastSeen(ms: number): string {
  return startOfLocalDay(ms) === startOfLocalDay(Date.now())
    ? `at ${formatClock(ms)}`
    : `on ${formatDate(ms)}`;
}

const styles = StyleSheet.create({
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  grow: {
    flex: 1,
  },
  input: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    minHeight: 48,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
});
