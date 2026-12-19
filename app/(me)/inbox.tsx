import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS, formatShortDate } from '../../components/theme';
import { VoiceNotePlayer } from '../../components/VoiceNotePlayer';
import { ROOM_PATHS, rtdbGetWithTimeout, subscribeRtdb } from '../../lib/firebase';
import { flushOutbox, JournalMetaPayload } from '../../lib/outboxSync';
import { saveBase64VoiceToLocal } from '../../lib/voiceMedia';

type LoadedPhotoState = {
  loading: boolean;
  dataUri?: string;
  error?: string;
};

type LoadedVoiceState = {
  loading: boolean;
  localUri?: string;
  durationSec?: number;
  error?: string;
};

function sortJournalNewest(
  data: Record<string, JournalMetaPayload> | null | undefined
): JournalMetaPayload[] {
  if (!data || typeof data !== 'object') return [];
  return Object.values(data)
    .filter((item): item is JournalMetaPayload => Boolean(item && typeof item.id === 'string'))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export default function MeInboxScreen() {
  const [notes, setNotes] = useState<JournalMetaPayload[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [photos, setPhotos] = useState<Record<string, LoadedPhotoState>>({});
  const [voices, setVoices] = useState<Record<string, LoadedVoiceState>>({});

  useEffect(() => {
    const unsub = subscribeRtdb<Record<string, JournalMetaPayload>>(
      ROOM_PATHS.journalMetaRoot,
      (data) => {
        setNotes(sortJournalNewest(data));
      }
    );
    return unsub;
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      const data = await rtdbGetWithTimeout<Record<string, JournalMetaPayload>>(
        ROOM_PATHS.journalMetaRoot,
        15_000
      );
      if (data) {
        setNotes(sortJournalNewest(data));
      }
    } catch {
      // Keep current list on weak signal
    } finally {
      setRefreshing(false);
    }
  }, []);

  const handleLoadPhoto = useCallback(async (id: string) => {
    setPhotos((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const payload = await rtdbGetWithTimeout<{ dataBase64?: string; mimeType?: string }>(
        ROOM_PATHS.journalPhoto(id),
        20000
      );
      if (!payload?.dataBase64) {
        setPhotos((prev) => ({
          ...prev,
          [id]: { loading: false, error: 'Photo hasn’t arrived yet.' },
        }));
        return;
      }
      const mimeType = payload.mimeType || 'image/jpeg';
      setPhotos((prev) => ({
        ...prev,
        [id]: { loading: false, dataUri: `data:${mimeType};base64,${payload.dataBase64}` },
      }));
    } catch {
      setPhotos((prev) => ({
        ...prev,
        [id]: { loading: false, error: 'Could not load photo right now.' },
      }));
    }
  }, []);

  const handleLoadVoice = useCallback(async (id: string, fallbackDuration?: number) => {
    setVoices((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const payload = await rtdbGetWithTimeout<{ dataBase64?: string; durationSec?: number }>(
        ROOM_PATHS.journalVoice(id),
        60_000
      );
      if (!payload?.dataBase64) {
        setVoices((prev) => ({
          ...prev,
          [id]: { loading: false, error: 'Voice note hasn’t arrived yet.' },
        }));
        return;
      }
      const localUri = saveBase64VoiceToLocal(payload.dataBase64, `inbox_${id}`);
      setVoices((prev) => ({
        ...prev,
        [id]: {
          loading: false,
          localUri,
          durationSec: payload.durationSec ?? fallbackDuration,
        },
      }));
    } catch {
      setVoices((prev) => ({
        ...prev,
        [id]: { loading: false, error: 'Could not load voice note right now.' },
      }));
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
          <Text style={styles.title}>Her Notes</Text>
          <Text style={styles.subtitle}>
            Journal entries from her phone appear here newest-first. Pull down to refresh.
          </Text>
        </View>

        {notes.length === 0 ? (
          <View style={[styles.emptyCard, CARD_SHADOW]}>
            <Text style={styles.emptyHeart}>✉</Text>
            <Text style={styles.emptyTitle}>No notes in the inbox yet</Text>
            <Text style={styles.emptySub}>
              As soon as she writes back and signal passes by, her entries will drift in here.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {notes.map((note) => {
              const photoState = photos[note.id];
              const voiceState = voices[note.id];
              return (
                <View key={note.id} style={[styles.noteCard, CARD_SHADOW]}>
                  <View style={styles.noteTop}>
                    <Text style={styles.noteDate}>{note.dateKey}</Text>
                    {note.mood ? (
                      <View style={styles.moodPill}>
                        <Text style={styles.moodText}>{note.mood}</Text>
                      </View>
                    ) : null}
                  </View>

                  <Text style={styles.noteBody}>{note.text}</Text>

                  {note.hasPhoto ? (
                    <View style={styles.photoWrap}>
                      {photoState?.dataUri ? (
                        <Image
                          source={{ uri: photoState.dataUri }}
                          style={styles.photo}
                          resizeMode="cover"
                        />
                      ) : (
                        <Pressable
                          onPress={() => {
                            void handleLoadPhoto(note.id);
                          }}
                          disabled={photoState?.loading}
                          style={({ pressed }) => [
                            styles.loadPhotoBtn,
                            pressed && styles.pressed,
                          ]}
                        >
                          {photoState?.loading ? (
                            <ActivityIndicator size="small" color={COLORS.roseDark} />
                          ) : (
                            <Text style={styles.loadPhotoText}>Load photo</Text>
                          )}
                        </Pressable>
                      )}
                      {photoState?.error ? (
                        <Text style={styles.photoError}>{photoState.error}</Text>
                      ) : null}
                    </View>
                  ) : null}

                  {note.hasVoice ? (
                    <View style={styles.photoWrap}>
                      {voiceState?.localUri ? (
                        <VoiceNotePlayer
                          uri={voiceState.localUri}
                          label="Voice note from her"
                          durationSec={voiceState.durationSec ?? note.voiceDurationSec}
                          compact
                        />
                      ) : (
                        <Pressable
                          onPress={() => {
                            void handleLoadVoice(note.id, note.voiceDurationSec);
                          }}
                          disabled={voiceState?.loading}
                          style={({ pressed }) => [
                            styles.loadPhotoBtn,
                            pressed && styles.pressed,
                          ]}
                        >
                          {voiceState?.loading ? (
                            <ActivityIndicator size="small" color={COLORS.roseDark} />
                          ) : (
                            <Text style={styles.loadPhotoText}>🎙 Load voice note</Text>
                          )}
                        </Pressable>
                      )}
                      {voiceState?.error ? (
                        <Text style={styles.photoError}>{voiceState.error}</Text>
                      ) : null}
                    </View>
                  ) : null}

                  <Text style={styles.noteTime}>{formatShortDate(note.createdAt)}</Text>
                </View>
              );
            })}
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
  scrollContent: {
    padding: 20,
    paddingBottom: 32,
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
  noteCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 10,
  },
  noteTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  noteDate: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    fontVariant: ['tabular-nums'],
  },
  moodPill: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  moodText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  noteBody: {
    fontSize: 15,
    color: COLORS.text,
    lineHeight: 22,
  },
  photoWrap: {
    gap: 6,
  },
  loadPhotoBtn: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minWidth: 110,
    alignItems: 'center',
  },
  loadPhotoText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  photo: {
    width: '100%',
    height: 220,
    borderRadius: 14,
    backgroundColor: COLORS.blush,
  },
  photoError: {
    fontSize: 12,
    color: COLORS.amber,
  },
  noteTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  pressed: {
    opacity: 0.85,
  },
});
