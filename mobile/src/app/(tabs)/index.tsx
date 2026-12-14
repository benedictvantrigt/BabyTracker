import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { TabScreen } from '@/components/tab-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { DASHBOARD_CARD_COMPONENTS, type DashboardCardProps } from '@/components/dashboard-cards';
import { Button, Card, DateTimeField, Field, Icon } from '@/components/ui';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useAction, useAppData, useEntries, useNow } from '@/data/app-data';
import { visibleCards } from '@/domain/dashboard';
import { DAY, formatAge, startOfLocalDay, toIsoDate } from '@/domain/time';
import type { Child, Entry } from '@/domain/types';
import { useTheme } from '@/hooks/use-theme';
import { requestNotificationPermission } from '@/notifications/scheduler';

function showError(message: string) {
  Alert.alert('Could not save', message);
}

export default function TodayScreen() {
  const { activeChild, loaded } = useAppData();
  if (!loaded) return <ThemedView style={styles.fill} />;
  return (
    <TabScreen>
      {activeChild ? (
        <Dashboard child={activeChild} />
      ) : (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <AddChild />
        </ScrollView>
      )}
    </TabScreen>
  );
}

function AddChild() {
  const { repo } = useAppData();
  const run = useAction(showError);
  const theme = useTheme();
  const [name, setName] = useState('');
  const [birth, setBirth] = useState(() => startOfLocalDay(Date.now()));

  return (
    <View style={styles.section}>
      <ThemedText type="subtitle">Welcome</ThemedText>
      <ThemedText themeColor="textSecondary">
        Everything you log stays on this phone. To share it with a partner, turn on Partner sync in
        Settings later, or join your partner below.
      </ThemedText>
      <Card>
        <Field label="Baby's name">
          <TextInput
            value={name}
            onChangeText={setName}
            testID="child-name"
            placeholder="Name"
            placeholderTextColor={theme.textSecondary}
            style={[styles.textInput, { color: theme.text, borderColor: theme.border }]}
            autoFocus
          />
        </Field>
        <Field label="Date of birth">
          <DateTimeField value={birth} onChange={setBirth} dateOnly />
        </Field>
        <Button
          label="Start tracking"
          variant="primary"
          disabled={!name.trim()}
          onPress={async () => {
            if (await run(() => repo.addChild(name, toIsoDate(birth)))) {
              requestNotificationPermission().catch(() => {});
            }
          }}
        />
      </Card>
      <ThemedText themeColor="textSecondary" style={styles.center}>
        Your partner already uses Napchime?
      </ThemedText>
      <Button label="Join your partner" onPress={() => router.push('/sync/join')} />
    </View>
  );
}

interface UndoState {
  message: string;
  /** The entry UNDO deletes; without it the banner is only a note. */
  entryId?: string;
}

function Dashboard({ child }: { child: Child }) {
  const { repo, settings } = useAppData();
  const now = useNow(1000);
  // Yesterday onwards covers "last of each" and today's totals; only changes at midnight.
  const { entries } = useEntries(child.id, startOfLocalDay(now) - DAY);
  const run = useAction(showError);
  const [undo, setUndo] = useState<UndoState | null>(null);

  useEffect(() => {
    if (!undo) return;
    const id = setTimeout(() => setUndo(null), 6000);
    return () => clearTimeout(id);
  }, [undo]);

  const logged = useCallback(
    (entry: Entry, message: string) => setUndo({ entryId: entry.id, message }),
    [],
  );
  // Replaces a "Sleep started" banner too: its UNDO would delete a sleep that is already gone.
  const notify = useCallback((message: string) => setUndo({ message }), []);

  const { textSecondary } = useTheme();
  const cardProps: DashboardCardProps = { child, settings, entries, now, repo, run, logged, notify };
  const cards = visibleCards(settings.dashboardLayout);

  return (
    <View style={styles.fill}>
      <ScrollView contentContainerStyle={[styles.content, styles.section]}>
        <View style={styles.header}>
          <View style={styles.grow}>
            <ThemedText type="subtitle">{child.name}</ThemedText>
            {child.birthDate && (
              <ThemedText themeColor="textSecondary">{formatAge(child.birthDate, now)}</ThemedText>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Customize dashboard"
            testID="customize-dashboard"
            onPress={() => router.push('/dashboard')}
            hitSlop={12}>
            <Icon name={{ ios: 'slider.horizontal.3', android: 'tune' }} color={textSecondary} />
          </Pressable>
        </View>

        {cards.map((id) => {
          const CardComponent = DASHBOARD_CARD_COMPONENTS[id];
          return <CardComponent key={id} {...cardProps} />;
        })}

        {cards.length === 0 && (
          <Card>
            <ThemedText themeColor="textSecondary">All cards are hidden.</ThemedText>
            <Button label="Customize dashboard" onPress={() => router.push('/dashboard')} />
          </Card>
        )}
      </ScrollView>

      {undo && (
        <UndoBanner
          message={undo.message}
          onUndo={
            undo.entryId === undefined
              ? undefined
              : () => {
                  const id = undo.entryId!;
                  setUndo(null);
                  run(() => repo.deleteEntry(id));
                }
          }
        />
      )}
    </View>
  );
}

function UndoBanner({ message, onUndo }: { message: string; onUndo?: () => void }) {
  const theme = useTheme();
  return (
    <View style={[styles.undo, { backgroundColor: theme.text }]} accessibilityLiveRegion="polite">
      <ThemedText style={[styles.grow, { color: theme.background }]}>{message}</ThemedText>
      {onUndo && (
        <Pressable accessibilityRole="button" onPress={onUndo} hitSlop={12}>
          <ThemedText type="smallBold" style={{ color: theme.tint }}>
            UNDO
          </ThemedText>
        </Pressable>
      )}
    </View>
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
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  section: {
    gap: Spacing.three,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  grow: {
    flex: 1,
  },
  textInput: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    minHeight: 48,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  center: {
    textAlign: 'center',
    marginTop: Spacing.three,
  },
  undo: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    // The native tab bar already ends the screen above it; no extra inset here.
    bottom: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderRadius: Spacing.three,
    padding: Spacing.three,
  },
});
