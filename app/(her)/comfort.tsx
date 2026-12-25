import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS } from '../../components/theme';
import { VoiceNotePlayer } from '../../components/VoiceNotePlayer';
import {
  drawMoodComfortCard,
  getOpenWhenCards,
  getVoiceClips,
  MoodCard,
  MoodCategory,
} from '../../lib/messageEngine';
import { flushOutbox } from '../../lib/outboxSync';

const MOOD_BUTTONS: { key: MoodCategory; label: string; emoji: string }[] = [
  { key: 'miss_you', label: 'Miss you', emoji: '♡' },
  { key: 'heavy_shift', label: 'Heavy shift', emoji: '☁' },
  { key: 'exhausted', label: 'Exhausted', emoji: '☽' },
  { key: 'need_a_smile', label: 'Need a smile', emoji: '☀' },
];

export default function HerComfortScreen() {
  const [comfortTab, setComfortTab] = useState<'mood' | 'calls'>('mood');
  const [selectedMood, setSelectedMood] = useState<MoodCategory | null>(null);
  const [drawnCard, setDrawnCard] = useState<MoodCard | null>(null);
  const [holdingHand, setHoldingHand] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lubDubTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openWhenCards = useMemo(() => getOpenWhenCards(), []);
  const pretendCalls = useMemo(
    () => getVoiceClips().filter((clip) => clip.kind === 'pretend_call'),
    []
  );

  const stopHeartbeat = useCallback(() => {
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (lubDubTimeoutRef.current) {
      clearTimeout(lubDubTimeoutRef.current);
      lubDubTimeoutRef.current = null;
    }
    setHoldingHand(false);
  }, []);

  const triggerLubDub = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    lubDubTimeoutRef.current = setTimeout(() => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }, 180);
  }, []);

  const toggleHoldHand = useCallback(() => {
    if (holdingHand) {
      stopHeartbeat();
      return;
    }
    setHoldingHand(true);
    triggerLubDub();
    heartbeatIntervalRef.current = setInterval(() => {
      triggerLubDub();
    }, 1150);
  }, [holdingHand, stopHeartbeat, triggerLubDub]);

  useEffect(() => {
    return () => {
      stopHeartbeat();
    };
  }, [stopHeartbeat]);

  useFocusEffect(
    useCallback(() => {
      setRefreshToken((n) => n + 1);
    }, [])
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      setRefreshToken((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  }, []);

  const handleDrawMood = useCallback(async (mood: MoodCategory) => {
    void Haptics.selectionAsync();
    setSelectedMood(mood);
    try {
      const card = await drawMoodComfortCard(mood);
      setDrawnCard(card);
    } catch {
      // Non-fatal
    }
  }, []);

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
        <View style={styles.header}>
          <Text style={styles.title}>Comfort Shelf</Text>
          <Text style={styles.subtitle}>
            Always here offline—whenever a shift feels long or quiet.
          </Text>
        </View>

        <View style={styles.segBar}>
          <Pressable
            onPress={() => setComfortTab('mood')}
            style={[styles.segBtn, comfortTab === 'mood' && styles.segBtnActive]}
          >
            <Text style={[styles.segText, comfortTab === 'mood' && styles.segTextActive]}>
              Mood &amp; Letters
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setComfortTab('calls')}
            style={[styles.segBtn, comfortTab === 'calls' && styles.segBtnActive]}
          >
            <Text style={[styles.segText, comfortTab === 'calls' && styles.segTextActive]}>
              Calls &amp; Hold Hand
            </Text>
          </Pressable>
        </View>

        {comfortTab === 'mood' ? (
          <>
            <View style={[styles.sectionCard, CARD_SHADOW]}>
          <Text style={styles.sectionTitle}>How are you feeling?</Text>
          <View style={styles.moodGrid}>
            {MOOD_BUTTONS.map((m) => {
              const active = selectedMood === m.key;
              return (
                <Pressable
                  key={m.key}
                  onPress={() => {
                    void handleDrawMood(m.key);
                  }}
                  style={({ pressed }) => [
                    styles.moodBtn,
                    active && styles.moodBtnActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.moodEmoji, active && styles.moodTextActive]}>
                    {m.emoji}
                  </Text>
                  <Text style={[styles.moodLabel, active && styles.moodTextActive]}>
                    {m.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {drawnCard ? (
            <View style={styles.drawnCard}>
              <Text style={styles.drawnTitle}>{drawnCard.title}</Text>
              <Text style={styles.drawnBody}>{drawnCard.body}</Text>
              {drawnCard.audioKey ? (
                <View style={styles.drawnAudio}>
                  <VoiceNotePlayer audioKey={drawnCard.audioKey} compact refreshToken={refreshToken} />
                </View>
              ) : null}
              <Pressable
                onPress={() => {
                  if (selectedMood) void handleDrawMood(selectedMood);
                }}
                style={styles.redrawBtn}
              >
                <Text style={styles.redrawBtnText}>Draw another card</Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={styles.block}>
          <Text style={styles.sectionTitle}>Open When Envelopes</Text>
          <View style={styles.envelopeList}>
            {openWhenCards.map((card) => (
              <Pressable
                key={card.id}
                onPress={() => {
                  router.push({ pathname: '/message/[id]', params: { id: card.id } });
                }}
                style={({ pressed }) => [
                  styles.envelopeCard,
                  CARD_SHADOW,
                  pressed && styles.pressed,
                ]}
              >
                <View
                  style={[
                    styles.envelopeAccent,
                    { backgroundColor: card.accentColor || COLORS.rose },
                  ]}
                />
                <View style={styles.envelopeMeta}>
                  <Text style={styles.envelopeLabel}>{card.label}</Text>
                  <Text style={styles.envelopeSub} numberOfLines={1}>
                    {card.title}
                  </Text>
                </View>
                <Text style={styles.envelopeIcon}>✉</Text>
              </Pressable>
            ))}
          </View>
        </View>
        </>
        ) : (
        <>
        <View style={[styles.holdCard, CARD_SHADOW]}>
          <Text style={styles.sectionTitle}>Hold My Hand</Text>
          <Text style={styles.holdSub}>
            Gentle lub-dub haptic presence mode. Breathe slowly with each beat.
          </Text>
          <Pressable
            onPress={toggleHoldHand}
            style={({ pressed }) => [
              styles.holdBtn,
              holdingHand && styles.holdBtnActive,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.holdBtnText}>
              {holdingHand ? '♡ Holding your hand — Tap to stop' : 'Start Heartbeat Presence'}
            </Text>
          </Pressable>
          <VoiceNotePlayer audioKey="hold_hand_calm_01" refreshToken={refreshToken} />
        </View>

        <View style={styles.block}>
          <Text style={styles.sectionTitle}>Pretend Calls</Text>
          <Text style={styles.subtitleSmall}>
            Offline voice clips for quiet walks or winding down.
          </Text>
          <View style={styles.callList}>
            {pretendCalls.map((clip) => (
              <View key={clip.id} style={[styles.callCard, CARD_SHADOW]}>
                <Text style={styles.callTitle}>{clip.title}</Text>
                <Text style={styles.callSub}>{clip.subtitle}</Text>
                <VoiceNotePlayer audioKey={clip.audioKey} compact refreshToken={refreshToken} />
              </View>
            ))}
          </View>
        </View>
        </>
        )}
      </ScrollView>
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
  header: {
    gap: 4,
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: COLORS.text,
  },
  subtitle: {
    fontSize: 14,
    color: COLORS.textMuted,
    lineHeight: 20,
  },
  subtitleSmall: {
    fontSize: 13,
    color: COLORS.textMuted,
    marginBottom: 4,
  },
  segBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    padding: 3,
    gap: 3,
  },
  segBtn: {
    flex: 1,
    borderRadius: 999,
    paddingVertical: 8,
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: COLORS.roseDark,
  },
  segText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  segTextActive: {
    color: COLORS.surface,
  },
  sectionCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.text,
  },
  moodGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  moodBtn: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: COLORS.blush,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 4,
  },
  moodBtnActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  moodEmoji: {
    fontSize: 18,
    color: COLORS.roseDark,
  },
  moodLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.text,
  },
  moodTextActive: {
    color: COLORS.surface,
  },
  drawnCard: {
    backgroundColor: COLORS.bg,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 8,
  },
  drawnTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  drawnBody: {
    fontSize: 14,
    color: COLORS.text,
    lineHeight: 22,
  },
  drawnAudio: {
    marginTop: 4,
  },
  redrawBtn: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  redrawBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  block: {
    gap: 10,
  },
  envelopeList: {
    gap: 10,
  },
  envelopeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
    paddingRight: 16,
    gap: 12,
  },
  envelopeAccent: {
    width: 8,
    alignSelf: 'stretch',
  },
  envelopeMeta: {
    flex: 1,
    paddingVertical: 15,
    gap: 2,
  },
  envelopeLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.text,
  },
  envelopeSub: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  envelopeIcon: {
    fontSize: 20,
    color: COLORS.roseDark,
  },
  holdCard: {
    backgroundColor: COLORS.blush,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  holdSub: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 19,
  },
  holdBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  holdBtnActive: {
    backgroundColor: COLORS.text,
  },
  holdBtnText: {
    color: COLORS.surface,
    fontSize: 14,
    fontWeight: '700',
  },
  callList: {
    gap: 12,
  },
  callCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 8,
  },
  callTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.text,
  },
  callSub: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  pressed: {
    opacity: 0.86,
  },
});
