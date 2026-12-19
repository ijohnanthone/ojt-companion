import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DiagnosticsModal } from '../../components/DiagnosticsModal';
import { CARD_SHADOW, COLORS } from '../../components/theme';
import {
  getDayMessages,
  getEffectiveTodayKey,
  getOjtProgress,
  ResolvedMessage,
  SLOTS,
  SLOT_LABELS,
  SlotType,
} from '../../lib/messageEngine';
import {
  flushOutbox,
  GentleSyncStatus,
  queueHeartNudge,
  subscribeSyncState,
} from '../../lib/outboxSync';

export default function HerTodayScreen() {
  const [todayKey, setTodayKey] = useState<string>('');
  const [messages, setMessages] = useState<Record<SlotType, ResolvedMessage> | null>(null);
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [refreshing, setRefreshing] = useState(false);
  const [nudgeFeedback, setNudgeFeedback] = useState<string | null>(null);
  const [diagVisible, setDiagVisible] = useState(false);

  const tapCountRef = useRef(0);
  const lastTapAtRef = useRef(0);

  const loadDay = useCallback(async () => {
    try {
      const effectiveKey = await getEffectiveTodayKey();
      const dayMessages = await getDayMessages(effectiveKey);
      setTodayKey(effectiveKey);
      setMessages(dayMessages);
    } catch {
      // Keep previous content visible if offline DB momentarily busy
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadDay();
    }, [loadDay])
  );

  useEffect(() => {
    const unsub = subscribeSyncState((snap) => {
      setSyncStatus(snap.status);
    });
    return unsub;
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      await loadDay();
    } finally {
      setRefreshing(false);
    }
  }, [loadDay]);

  const handleCountdownTap = useCallback(() => {
    const now = Date.now();
    if (now - lastTapAtRef.current > 2500) {
      tapCountRef.current = 0;
    }
    lastTapAtRef.current = now;
    tapCountRef.current += 1;
    if (tapCountRef.current >= 7) {
      tapCountRef.current = 0;
      void Haptics.selectionAsync();
      setDiagVisible(true);
    }
  }, []);

  const handleHeartNudge = useCallback(async () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await queueHeartNudge('her', 'Thinking of you right now');
      setNudgeFeedback('Heart nudge tucked safely to send ♡');
      setTimeout(() => {
        setNudgeFeedback(null);
      }, 3500);
    } catch {
      setNudgeFeedback('Could not save nudge right now.');
    }
  }, []);

  const progress = todayKey ? getOjtProgress(todayKey) : null;
  const progressTitle =
    progress?.phase === 'before'
      ? `${progress.daysLeft} day${progress.daysLeft === 1 ? '' : 's'} until Day 1`
      : progress?.phase === 'after'
        ? 'You finished your OJT journey'
        : progress
          ? `Day ${progress.dayNumber} of ${progress.totalDays}`
          : 'Loading today...';
  const progressSubtitle =
    progress?.phase === 'before'
      ? 'Warm notes are already waiting for your first shift'
      : progress?.phase === 'after'
        ? 'So proud of every single shift you gave'
        : progress
          ? `${progress.daysLeft} day${progress.daysLeft === 1 ? '' : 's'} left · One gentle shift at a time`
          : '';

  const statusTone =
    syncStatus === 'Delivered'
      ? COLORS.sage
      : syncStatus === 'Sending quietly...'
        ? COLORS.amber
        : COLORS.roseDark;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void handleRefresh();
            }}
            tintColor={COLORS.roseDark}
            colors={[COLORS.roseDark]}
          />
        }
      >
        <Pressable onPress={handleCountdownTap} style={[styles.countdownCard, CARD_SHADOW]}>
          <View style={styles.countdownTop}>
            <Text style={styles.countdownDate}>{todayKey || 'Today'}</Text>
            <View style={styles.statusPill}>
              <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
              <Text style={styles.statusText}>{syncStatus}</Text>
            </View>
          </View>
          <Text style={styles.countdownTitle}>{progressTitle}</Text>
          {progressSubtitle ? <Text style={styles.countdownSub}>{progressSubtitle}</Text> : null}
          {progress && progress.phase === 'active' ? (
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${Math.max(4, Math.min(100, (progress.dayNumber / progress.totalDays) * 100))}%`,
                  },
                ]}
              />
            </View>
          ) : null}
        </Pressable>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Today’s Notes</Text>
          <Text style={styles.sectionHint}>Pull down gently to refresh</Text>
        </View>

        <View style={styles.slotList}>
          {SLOTS.map((slot) => {
            const msg = messages?.[slot];
            return (
              <Pressable
                key={slot}
                disabled={!msg}
                onPress={() => {
                  if (!msg) return;
                  router.push({ pathname: '/message/[id]', params: { id: msg.id } });
                }}
                style={({ pressed }) => [
                  styles.slotCard,
                  CARD_SHADOW,
                  pressed && styles.cardPressed,
                ]}
              >
                <View style={styles.slotTop}>
                  <View style={[styles.slotBadge, msg?.source === 'live' && styles.liveBadge]}>
                    <Text
                      style={[
                        styles.slotBadgeText,
                        msg?.source === 'live' && styles.liveBadgeText,
                      ]}
                    >
                      {msg?.badgeLabel ?? SLOT_LABELS[slot]}
                    </Text>
                  </View>
                  <Text style={styles.slotArrow}>Open →</Text>
                </View>

                <Text style={styles.slotTitle} numberOfLines={2}>
                  {msg?.title ?? 'Unfolding note...'}
                </Text>
                <Text style={styles.slotPreview} numberOfLines={2}>
                  {msg?.body ?? 'Preparing something gentle for this moment.'}
                </Text>
                {msg?.photoBase64 ? (
                  <Text style={styles.audioTag}>📷 Includes a photo</Text>
                ) : null}
                {msg?.voiceUri || msg?.audioKey ? (
                  <Text style={styles.audioTag}>♪ Includes a voice note</Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.nudgeCard, CARD_SHADOW]}>
          <Text style={styles.nudgeTitle}>Miss me for a second?</Text>
          <Text style={styles.nudgeSub}>
            Tap once to leave a tiny heartbeat nudge whenever signal passes by.
          </Text>
          <Pressable
            onPress={() => {
              void handleHeartNudge();
            }}
            style={({ pressed }) => [styles.nudgeBtn, pressed && styles.nudgeBtnPressed]}
          >
            <Text style={styles.nudgeBtnHeart}>♡</Text>
            <Text style={styles.nudgeBtnText}>Send Heart Nudge</Text>
          </Pressable>
          {nudgeFeedback ? <Text style={styles.nudgeFeedback}>{nudgeFeedback}</Text> : null}
        </View>
      </ScrollView>

      <DiagnosticsModal
        visible={diagVisible}
        onClose={() => setDiagVisible(false)}
        onDateOverrideChanged={() => {
          void loadDay();
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 32,
    gap: 18,
  },
  countdownCard: {
    backgroundColor: COLORS.blush,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
    gap: 8,
  },
  countdownTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  countdownDate: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.roseDark,
    letterSpacing: 0.4,
    fontVariant: ['tabular-nums'],
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  countdownTitle: {
    fontSize: 25,
    fontWeight: '700',
    color: COLORS.text,
    marginTop: 2,
  },
  countdownSub: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  progressTrack: {
    height: 7,
    backgroundColor: COLORS.surface,
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: 6,
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.text,
  },
  sectionHint: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  slotList: {
    gap: 12,
  },
  slotCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 8,
  },
  cardPressed: {
    opacity: 0.9,
    transform: [{ scale: 0.99 }],
  },
  slotTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  slotBadge: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  liveBadge: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  slotBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  liveBadgeText: {
    color: COLORS.surface,
  },
  slotArrow: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  slotTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.text,
  },
  slotPreview: {
    fontSize: 14,
    color: COLORS.textMuted,
    lineHeight: 20,
  },
  audioTag: {
    fontSize: 12,
    color: COLORS.roseDark,
    fontWeight: '600',
    marginTop: 2,
  },
  nudgeCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
    alignItems: 'center',
    gap: 8,
  },
  nudgeTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  nudgeSub: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 19,
  },
  nudgeBtn: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
    paddingHorizontal: 26,
    paddingVertical: 13,
  },
  nudgeBtnPressed: {
    opacity: 0.86,
    transform: [{ scale: 0.96 }],
  },
  nudgeBtnHeart: {
    fontSize: 18,
    color: COLORS.surface,
  },
  nudgeBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.surface,
  },
  nudgeFeedback: {
    fontSize: 12,
    color: COLORS.sage,
    fontWeight: '600',
    marginTop: 2,
  },
});
