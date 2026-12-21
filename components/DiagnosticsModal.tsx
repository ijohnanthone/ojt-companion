import { router } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { deleteSetting, getPendingOutboxCounts, getSetting, setSetting } from '../lib/db';
import { DEV_DATE_OVERRIDE_KEY } from '../lib/messageEngine';
import {
  getSchedulerDiagnostics,
  SchedulerDiagnostics,
  scheduleOneMinuteTestNotification,
  syncRollingNotifications,
} from '../lib/notificationScheduler';
import { COLORS, formatTimestamp, USER_ROLE_KEY } from './theme';

export type DiagnosticsModalProps = {
  visible: boolean;
  onClose: () => void;
  onDateOverrideChanged?: () => void;
};

const QUICK_DATES = ['2027-01-07', '2027-01-17', '2027-02-14', '2027-04-07'];
const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function DiagnosticsModal({
  visible,
  onClose,
  onDateOverrideChanged,
}: DiagnosticsModalProps) {
  const [diag, setDiag] = useState<SchedulerDiagnostics | null>(null);
  const [counts, setCounts] = useState<{ lane1: number; lane2: number; total: number }>({
    lane1: 0,
    lane2: 0,
    total: 0,
  });
  const [overrideEnabled, setOverrideEnabled] = useState(false);
  const [overrideDate, setOverrideDate] = useState('2027-01-07');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadDiagnostics = useCallback(async () => {
    setLoading(true);
    try {
      const [nextDiag, nextCounts, storedOverride] = await Promise.all([
        getSchedulerDiagnostics(),
        getPendingOutboxCounts(),
        getSetting(DEV_DATE_OVERRIDE_KEY),
      ]);
      setDiag(nextDiag);
      setCounts(nextCounts);
      if (storedOverride && DATE_KEY_REGEX.test(storedOverride.trim())) {
        setOverrideEnabled(true);
        setOverrideDate(storedOverride.trim());
      } else {
        setOverrideEnabled(false);
      }
    } catch {
      setStatusMessage('Unable to read diagnostics right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) {
      setStatusMessage(null);
      void loadDiagnostics();
    }
  }, [visible, loadDiagnostics]);

  const handleSendTestAlert = useCallback(async () => {
    try {
      const fireDate = await scheduleOneMinuteTestNotification();
      setStatusMessage(`Test alarm scheduled for ${formatTimestamp(fireDate.getTime())}.`);
      await loadDiagnostics();
    } catch {
      setStatusMessage('Could not schedule test alert. Check notification permissions.');
    }
  }, [loadDiagnostics]);

  const handleOpenAppSettings = useCallback(async () => {
    try {
      await Linking.openSettings();
    } catch {
      setStatusMessage('Could not open app settings automatically. Open Settings > Apps > OJT Companion.');
    }
  }, []);

  const handleSwitchRole = useCallback(async () => {
    await deleteSetting(USER_ROLE_KEY);
    await syncRollingNotifications().catch(() => {});
    onClose();
    router.replace('/');
  }, [onClose]);

  const applyDateOverride = useCallback(
    async (dateStr: string) => {
      const trimmed = dateStr.trim();
      if (!DATE_KEY_REGEX.test(trimmed)) {
        setStatusMessage('Please enter a valid YYYY-MM-DD date.');
        return;
      }
      await setSetting(DEV_DATE_OVERRIDE_KEY, trimmed);
      setOverrideEnabled(true);
      setOverrideDate(trimmed);
      await syncRollingNotifications();
      onDateOverrideChanged?.();
      setStatusMessage(`Dev date override set to ${trimmed}.`);
      await loadDiagnostics();
    },
    [loadDiagnostics, onDateOverrideChanged]
  );

  const handleToggleOverride = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        await deleteSetting(DEV_DATE_OVERRIDE_KEY);
        setOverrideEnabled(false);
        await syncRollingNotifications();
        onDateOverrideChanged?.();
        setStatusMessage('Dev date override turned OFF (using real clock).');
        await loadDiagnostics();
        return;
      }
      setOverrideEnabled(true);
      await applyDateOverride(overrideDate);
    },
    [applyDateOverride, loadDiagnostics, onDateOverrideChanged, overrideDate]
  );

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Offline & Alarm Diagnostics</Text>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Text style={styles.closeBtnText}>Close</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Notification Scheduler</Text>
              <DiagRow label="Permission status" value={diag?.permissionStatus ?? '—'} />
              <DiagRow label="Exact alarm delivery" value={diag?.exactAlarmDelivery ?? 'alarmClock'} />
              <DiagRow label="Queued notifications" value={String(diag?.queuedCount ?? 0)} />
              <DiagRow label="Next fire time" value={formatTimestamp(diag?.nextFireAt)} />
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Offline Outbox Queue</Text>
              <DiagRow label="Lane 1 (text / doodles / nudges)" value={String(counts.lane1)} />
              <DiagRow label="Lane 2 (compressed photos)" value={String(counts.lane2)} />
              <DiagRow label="Total pending" value={String(counts.total)} />
            </View>

            <View style={styles.card}>
              <View style={styles.switchRow}>
                <View style={styles.switchLabelWrap}>
                  <Text style={styles.sectionTitle}>Dev Date Override</Text>
                  <Text style={styles.hint}>OFF by default. Preview special dates locally.</Text>
                </View>
                <Switch
                  value={overrideEnabled}
                  onValueChange={(val) => {
                    void handleToggleOverride(val);
                  }}
                  trackColor={{ false: COLORS.border, true: COLORS.rose }}
                  thumbColor={overrideEnabled ? COLORS.roseDark : COLORS.surface}
                />
              </View>

              {overrideEnabled ? (
                <View style={styles.overrideControls}>
                  <View style={styles.inputRow}>
                    <TextInput
                      value={overrideDate}
                      onChangeText={setOverrideDate}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={COLORS.textMuted}
                      style={styles.input}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    <Pressable
                      onPress={() => {
                        void applyDateOverride(overrideDate);
                      }}
                      style={styles.applyBtn}
                    >
                      <Text style={styles.applyBtnText}>Apply</Text>
                    </Pressable>
                  </View>

                  <View style={styles.quickRow}>
                    {QUICK_DATES.map((d) => (
                      <Pressable
                        key={d}
                        onPress={() => {
                          void applyDateOverride(d);
                        }}
                        style={[
                          styles.quickPill,
                          overrideDate === d && styles.quickPillActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.quickPillText,
                            overrideDate === d && styles.quickPillTextActive,
                          ]}
                        >
                          {d}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>

            {statusMessage ? (
              <View style={styles.statusBanner}>
                <Text style={styles.statusBannerText}>{statusMessage}</Text>
              </View>
            ) : null}

            <Pressable
              onPress={() => {
                void handleSendTestAlert();
              }}
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.primaryBtnText}>Send 1-Min Airplane Mode Test Alert</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void handleOpenAppSettings();
              }}
              style={({ pressed }) => [styles.secondaryBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.secondaryBtnText}>Open Notification & Battery Settings</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void loadDiagnostics();
              }}
              disabled={loading}
              style={({ pressed }) => [styles.secondaryBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.secondaryBtnText}>
                {loading ? 'Refreshing...' : 'Refresh Diagnostics'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void handleSwitchRole();
              }}
              style={({ pressed }) => [styles.outlineBtn, pressed && styles.btnPressed]}
            >
              <Text style={styles.outlineBtnText}>Switch Role (Me / Her)</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function DiagRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.diagRow}>
      <Text style={styles.diagLabel}>{label}</Text>
      <Text style={styles.diagValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(74, 51, 51, 0.42)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '88%',
    backgroundColor: COLORS.bg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.text,
  },
  closeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
  },
  closeBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  content: {
    padding: 20,
    gap: 12,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 8,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 2,
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  diagLabel: {
    fontSize: 13,
    color: COLORS.textMuted,
    flex: 1,
  },
  diagValue: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchLabelWrap: {
    flex: 1,
  },
  hint: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  overrideControls: {
    marginTop: 6,
    gap: 10,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: COLORS.text,
  },
  applyBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  applyBtnText: {
    color: COLORS.surface,
    fontWeight: '600',
    fontSize: 13,
  },
  quickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  quickPill: {
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  quickPillActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  quickPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
  },
  quickPillTextActive: {
    color: COLORS.surface,
  },
  statusBanner: {
    backgroundColor: COLORS.blush,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  statusBannerText: {
    fontSize: 13,
    color: COLORS.text,
    textAlign: 'center',
  },
  primaryBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: COLORS.surface,
    fontWeight: '700',
    fontSize: 14,
  },
  secondaryBtn: {
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: COLORS.text,
    fontWeight: '600',
    fontSize: 14,
  },
  outlineBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.rose,
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  outlineBtnText: {
    color: COLORS.roseDark,
    fontWeight: '600',
    fontSize: 14,
  },
  btnPressed: {
    opacity: 0.84,
  },
});
