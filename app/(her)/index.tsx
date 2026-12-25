import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  HeartStickerBurstModal,
  MyMoodTriggerPill,
  PartnerMoodPeek,
  useHeartBurstController,
} from '../../components/ChibiPartnerCompanion';
import { CARD_SHADOW, COLORS } from '../../components/theme';
import { getPastLiveNoteCount, getSetting } from '../../lib/db';
import {
  DEV_DATE_OVERRIDE_KEY,
  formatLocalDateKey,
  getDayMessages,
  getEffectiveTodayKey,
  getOjtProgress,
  parseLocalDateTime,
  ResolvedMessage,
  SLOTS,
  SLOT_LABELS,
  SLOT_TIMES,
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
  const [messages, setMessages] = useState<Record<SlotType, ResolvedMessage | null> | null>(null);
  const [isDateOverrideActive, setIsDateOverrideActive] = useState(false);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [pastCount, setPastCount] = useState(0);
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [refreshing, setRefreshing] = useState(false);
  const [nudgeFeedback, setNudgeFeedback] = useState<string | null>(null);
  const { burst, hideBurst, triggerSendBurst } = useHeartBurstController('her');

  const loadDay = useCallback(async () => {
    try {
      const [effectiveKey, rawOverride] = await Promise.all([
        getEffectiveTodayKey(),
        getSetting(DEV_DATE_OVERRIDE_KEY),
      ]);
      const overrideOn = Boolean(rawOverride && /^\d{4}-\d{2}-\d{2}$/.test(rawOverride.trim()));
      const [dayMessages, archiveCount] = await Promise.all([
        getDayMessages(effectiveKey),
        getPastLiveNoteCount(effectiveKey),
      ]);
      setTodayKey(effectiveKey);
      setIsDateOverrideActive(overrideOn);
      setMessages(dayMessages);
      setPastCount(archiveCount);
    } catch {
      // Keep previous content visible if offline DB momentarily busy
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      setClockTick(Date.now());
      void loadDay();
      const timer = setInterval(() => {
        setClockTick(Date.now());
      }, 30_000);
      return () => {
        clearInterval(timer);
      };
    }, [loadDay])
  );

  useEffect(() => {
    const unsub = subscribeSyncState((snap) => {
      setSyncStatus(snap.status);
    });
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        setClockTick(Date.now());
        void loadDay();
      }
    });
    return () => {
      unsub();
      appStateSub.remove();
    };
  }, [loadDay]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      await loadDay();
    } finally {
      setRefreshing(false);
    }
  }, [loadDay]);

  const handleHeartNudge = useCallback(async () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    triggerSendBurst();
    try {
      await queueHeartNudge('her', 'Thinking of you right now');
      setNudgeFeedback('Heart nudge tucked safely to send ♡');
      setTimeout(() => {
        setNudgeFeedback(null);
      }, 3500);
    } catch {
      setNudgeFeedback('Could not save nudge right now.');
    }
  }, [triggerSendBurst]);

  const progress = todayKey ? getOjtProgress(todayKey) : null;
  const progressTitle =
    progress?.phase === 'before'
      ? 'Hi, Mommy ♡'
      : progress?.phase === 'after'
        ? 'You finished your OJT journey'
        : progress
          ? `Day ${progress.dayNumber} of ${progress.totalDays}`
          : 'Loading today...';
  const progressSubtitle =
    progress?.phase === 'before'
      ? 'Nandito lang ako palagi — kahit malayo tayo, kasama mo ko.'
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
        <View style={styles.heroOuter}>
          <PartnerMoodPeek viewerRole="her" />
          <View style={[styles.countdownCard, CARD_SHADOW]}>
            <View style={styles.countdownTop}>
              <Text style={styles.countdownDate}>{todayKey || 'Today'}</Text>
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
            <View style={styles.heroActionRow}>
              <Pressable
                onPress={() => {
                  void handleHeartNudge();
                }}
                style={({ pressed }) => [styles.nudgeBtn, pressed && styles.nudgeBtnPressed]}
              >
                <Text style={styles.nudgeBtnHeart}>♡</Text>
                <Text style={styles.nudgeBtnText}>
                  {nudgeFeedback ? 'Heart sent ♡' : 'Send Heart'}
                </Text>
              </Pressable>
              <MyMoodTriggerPill viewerRole="her" />
            </View>
          </View>
        </View>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Today’s Notes</Text>
          <Text style={styles.sectionHint}>Pull down gently to refresh</Text>
        </View>

        <View style={styles.slotList}>
          {(() => {
            if (progress?.phase === 'before') {
              const liveSlots = SLOTS.filter((slot) => Boolean(messages?.[slot]));
              if (liveSlots.length === 0) {
                return (
                  <View style={[styles.slotCard, CARD_SHADOW]}>
                    <View style={styles.slotTop}>
                      <View style={styles.slotBadge}>
                        <Text style={styles.slotBadgeText}>For Mommy ♡</Text>
                      </View>
                    </View>
                    <Text style={styles.slotTitle}>Nandito lang ako palagi, Mommy</Text>
                    <Text style={styles.slotPreview}>
                      Habang hinihintay natin ang Day 1 mo, pwede ka mag-send ng heart nudge,
                      mag-doodle, o magbukas ng Comfort notes kahit kailan mo ko ma-miss. I love you
                      po!
                    </Text>
                  </View>
                );
              }
              return liveSlots.map((slot) => {
                const msg = messages?.[slot];
                if (!msg) return null;
                return (
                  <Pressable
                    key={slot}
                    onPress={() => {
                      router.push({ pathname: '/message/[id]', params: { id: msg.id } });
                    }}
                    style={({ pressed }) => [
                      styles.slotCard,
                      CARD_SHADOW,
                      pressed && styles.cardPressed,
                    ]}
                  >
                    <View style={styles.slotTop}>
                      <View style={[styles.slotBadge, msg.source === 'live' && styles.liveBadge]}>
                        <Text
                          style={[
                            styles.slotBadgeText,
                            msg.source === 'live' && styles.liveBadgeText,
                          ]}
                        >
                          {msg.badgeLabel}
                        </Text>
                      </View>
                      <Text style={styles.slotArrow}>Open →</Text>
                    </View>

                    <Text style={styles.slotTitle} numberOfLines={2}>
                      {msg.title}
                    </Text>
                    <Text style={styles.slotPreview} numberOfLines={2}>
                      {msg.body}
                    </Text>
                    {msg.photoBase64 ? (
                      <Text style={styles.audioTag}>📷 Includes a photo</Text>
                    ) : null}
                    {msg.voiceUri || msg.audioKey ? (
                      <Text style={styles.audioTag}>♪ Includes a voice note</Text>
                    ) : null}
                  </Pressable>
                );
              });
            }

            return SLOTS.map((slot) => {
              const msg = messages?.[slot];
              const isLocked =
                !isDateOverrideActive &&
                todayKey === formatLocalDateKey(new Date(clockTick)) &&
                clockTick < parseLocalDateTime(todayKey, SLOT_TIMES[slot]).getTime();
              const unlockTimeLabel = SLOT_LABELS[slot].split('·')[1]?.trim() ?? SLOT_TIMES[slot];

              if (isLocked) {
                return (
                  <View key={slot} style={[styles.sealedCard, CARD_SHADOW]}>
                    <View>
                      <Text style={styles.sealedTitle}>{SLOT_LABELS[slot]}</Text>
                      <Text style={styles.sealedSub}>Unlocks at {unlockTimeLabel}</Text>
                    </View>
                    <Text style={styles.sealedBadge}>🔒 Sealed</Text>
                  </View>
                );
              }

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
            });
          })()}
        </View>

        <Pressable
          onPress={() => {
            router.push('/(her)/writeback');
          }}
          style={({ pressed }) => [
            styles.archiveCard,
            CARD_SHADOW,
            pressed && styles.cardPressed,
          ]}
        >
          <View style={styles.archiveTextWrap}>
            <Text style={styles.archiveTitle}>Our Notes &amp; Replies</Text>
            <Text style={styles.archiveSub}>
              {pastCount > 0
                ? `${pastCount} saved note${pastCount === 1 ? '' : 's'} · Look back & reply anytime`
                : 'Read everything together & reply anytime'}
            </Text>
          </View>
          <Text style={styles.slotArrow}>Open →</Text>
        </Pressable>
      </ScrollView>
      <HeartStickerBurstModal burst={burst} onClose={hideBurst} />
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
  heroOuter: {
    position: 'relative',
    paddingTop: 48,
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
    paddingRight: 112,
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
  heroActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  sealedCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    opacity: 0.85,
  },
  sealedTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  sealedSub: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  sealedBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.roseDark,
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
  archiveCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: COLORS.blush,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  archiveTextWrap: {
    flex: 1,
    gap: 2,
  },
  archiveTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.text,
  },
  archiveSub: {
    fontSize: 12,
    color: COLORS.textMuted,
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
