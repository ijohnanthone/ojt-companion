import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS } from '../components/theme';
import { listPastLiveNotes, PastNoteSummaryRow } from '../lib/db';
import { getEffectiveTodayKey, SLOT_LABELS, SlotType } from '../lib/messageEngine';
import { flushOutbox } from '../lib/outboxSync';

function getSlotLabel(slot: string): string {
  if (slot in SLOT_LABELS) {
    return SLOT_LABELS[slot as SlotType];
  }
  return slot.replace(/_/g, ' ');
}

export default function PastNotesScreen() {
  const [notes, setNotes] = useState<PastNoteSummaryRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadArchive = useCallback(async () => {
    try {
      const todayKey = await getEffectiveTodayKey();
      const rows = await listPastLiveNotes(todayKey, 100);
      setNotes(rows);
    } catch {
      // Keep previous list if DB momentarily busy
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadArchive();
    }, [loadArchive])
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      await loadArchive();
    } finally {
      setRefreshing(false);
    }
  }, [loadArchive]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(her)');
    }
  }, []);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.topBar}>
        <Pressable onPress={handleBack} style={styles.backBtn}>
          <Text style={styles.backBtnText}>← Back</Text>
        </Pressable>
      </View>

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
          <Text style={styles.title}>Past Notes</Text>
          <Text style={styles.subtitle}>
            Every note, photo, and voice message saved offline on your phone.
          </Text>
        </View>

        {notes.length === 0 ? (
          <View style={[styles.emptyCard, CARD_SHADOW]}>
            <Text style={styles.emptyHeart}>♡</Text>
            <Text style={styles.emptyTitle}>Your keepsake archive is ready</Text>
            <Text style={styles.emptySub}>
              Previous scheduled notes, photos, and voice messages will stay tucked here so you never miss a day—even without signal.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {notes.map((row) => (
              <Pressable
                key={`${row.date_key}_${row.slot}`}
                onPress={() => {
                  router.push({
                    pathname: '/message/[id]',
                    params: { id: `live:${row.date_key}:${row.slot}` },
                  });
                }}
                style={({ pressed }) => [
                  styles.card,
                  CARD_SHADOW,
                  pressed && styles.cardPressed,
                ]}
              >
                <View style={styles.cardTop}>
                  <View style={styles.slotBadge}>
                    <Text style={styles.slotBadgeText}>{getSlotLabel(row.slot)}</Text>
                  </View>
                  <Text style={styles.dateText}>{row.date_key}</Text>
                </View>

                <Text style={styles.cardTitle} numberOfLines={2}>
                  {row.title}
                </Text>
                <Text style={styles.cardPreview} numberOfLines={2}>
                  {row.body}
                </Text>

                {row.has_photo === 1 || row.voice_uri || row.audio_key ? (
                  <View style={styles.mediaRow}>
                    {row.has_photo === 1 ? (
                      <Text style={styles.mediaTag}>📷 Photo</Text>
                    ) : null}
                    {row.voice_uri || row.audio_key ? (
                      <Text style={styles.mediaTag}>♪ Voice</Text>
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            ))}
          </View>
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
  topBar: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 4,
  },
  backBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  backBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  scrollContent: {
    padding: 20,
    paddingTop: 12,
    paddingBottom: 36,
    gap: 16,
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
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 19,
  },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyHeart: {
    fontSize: 28,
    color: COLORS.rose,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  emptySub: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 19,
  },
  list: {
    gap: 12,
  },
  card: {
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
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  slotBadge: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  slotBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  dateText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMuted,
    fontVariant: ['tabular-nums'],
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  cardPreview: {
    fontSize: 14,
    color: COLORS.textMuted,
    lineHeight: 20,
  },
  mediaRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 2,
  },
  mediaTag: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
});
