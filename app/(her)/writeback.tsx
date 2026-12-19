import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS, formatShortDate } from '../../components/theme';
import { VoiceNotePlayer } from '../../components/VoiceNotePlayer';
import { RecordedVoiceClip, VoiceNoteRecorder } from '../../components/VoiceNoteRecorder';
import {
  getSetting,
  JournalEntryRow,
  listJournalEntries,
  setSetting,
} from '../../lib/db';
import { getEffectiveTodayKey } from '../../lib/messageEngine';
import {
  flushOutbox,
  GentleSyncStatus,
  saveAndQueueJournalEntry,
  subscribeSyncState,
  WIFI_ONLY_PHOTOS_KEY,
} from '../../lib/outboxSync';

const MOODS = ['Grateful', 'Peaceful', 'Missing you', 'Tired', 'Heavy day', 'Smiling'];

function getEntryStatusLabel(entry: JournalEntryRow): {
  label: string;
  color: string;
  bg: string;
} {
  const photoOk = !entry.photo_uri || entry.photo_synced === 1;
  const voiceOk = !entry.voice_uri || entry.voice_synced === 1;
  if (entry.meta_synced === 1 && photoOk && voiceOk) {
    return { label: 'Delivered', color: COLORS.sage, bg: '#EEF4EF' };
  }
  if (entry.meta_synced === 1 && (!photoOk || !voiceOk)) {
    return { label: 'Text sent, media waiting', color: COLORS.amber, bg: '#FBF2E8' };
  }
  return { label: 'Saved safely on your phone', color: COLORS.roseDark, bg: COLORS.blush };
}

export default function HerWriteBackScreen() {
  const [mood, setMood] = useState<string | null>('Grateful');
  const [text, setText] = useState('');
  const [pickedPhotoUri, setPickedPhotoUri] = useState<string | null>(null);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceClip | null>(null);
  const [wifiOnly, setWifiOnly] = useState(false);
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [rows, wifiRaw] = await Promise.all([
        listJournalEntries(50),
        getSetting(WIFI_ONLY_PHOTOS_KEY),
      ]);
      setEntries(rows);
      setWifiOnly(wifiRaw === 'true');
    } catch {
      // Keep previous view
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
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
      await loadData();
    } finally {
      setRefreshing(false);
    }
  }, [loadData]);

  const handlePickPhoto = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setFeedback('Photo library permission is needed to attach a picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (!result.canceled && result.assets.length > 0) {
        setPickedPhotoUri(result.assets[0].uri);
        setFeedback(null);
      }
    } catch {
      setFeedback('Could not open photo picker right now.');
    }
  }, []);

  const handleToggleWifiOnly = useCallback(async (nextVal: boolean) => {
    setWifiOnly(nextVal);
    await setSetting(WIFI_ONLY_PHOTOS_KEY, nextVal ? 'true' : 'false');
  }, []);

  const handleSaveEntry = useCallback(async () => {
    if (saving || (!text.trim() && !pickedPhotoUri && !recordedVoice)) return;
    setSaving(true);
    setFeedback(null);
    try {
      const dateKey = await getEffectiveTodayKey();
      const fallbackText = recordedVoice
        ? 'Sent a voice note for you'
        : 'Sent a photo for you';
      await saveAndQueueJournalEntry({
        dateKey,
        mood,
        text: text.trim() || fallbackText,
        pickedPhotoUri,
        recordedVoiceUri: recordedVoice?.uri ?? null,
        voiceDurationSec: recordedVoice?.durationSec,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setText('');
      setPickedPhotoUri(null);
      setRecordedVoice(null);
      setFeedback('Saved safely on your phone ♡');
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save your note. Please try again.';
      setFeedback(msg);
    } finally {
      setSaving(false);
    }
  }, [loadData, mood, pickedPhotoUri, recordedVoice, saving, text]);

  const statusTone =
    syncStatus === 'Delivered'
      ? COLORS.sage
      : syncStatus === 'Sending quietly...'
        ? COLORS.amber
        : COLORS.roseDark;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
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
            <Text style={styles.title}>Write Back</Text>
            <View style={styles.statusPill}>
              <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
              <Text style={styles.statusText}>{syncStatus}</Text>
            </View>
          </View>
          <Text style={styles.subtitle}>
            Everything is saved on your phone first and drifts over quietly when signal returns.
            Pull down to refresh anytime.
          </Text>

          <View style={[styles.composerCard, CARD_SHADOW]}>
            <Text style={styles.label}>Mood</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.moodRow}
            >
              {MOODS.map((m) => {
                const active = mood === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => setMood(active ? null : m)}
                    style={[styles.moodPill, active && styles.moodPillActive]}
                  >
                    <Text style={[styles.moodPillText, active && styles.moodPillTextActive]}>
                      {m}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <Text style={styles.label}>Your note</Text>
            <TextInput
              value={text}
              onChangeText={(val) => {
                setText(val);
                if (feedback) setFeedback(null);
              }}
              placeholder="Tell me how your day really felt..."
              placeholderTextColor={COLORS.textMuted}
              multiline
              textAlignVertical="top"
              style={styles.textArea}
            />

            {pickedPhotoUri ? (
              <View style={styles.photoPreviewWrap}>
                <Image source={{ uri: pickedPhotoUri }} style={styles.photoPreview} />
                <Pressable
                  onPress={() => setPickedPhotoUri(null)}
                  style={styles.removePhotoBtn}
                >
                  <Text style={styles.removePhotoText}>Remove photo</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => {
                  void handlePickPhoto();
                }}
                style={({ pressed }) => [styles.attachBtn, pressed && styles.pressed]}
              >
                <Text style={styles.attachBtnText}>+ Attach a photo</Text>
              </Pressable>
            )}

            <VoiceNoteRecorder value={recordedVoice} onChange={setRecordedVoice} />

            <View style={styles.wifiRow}>
              <View style={styles.wifiLabelWrap}>
                <Text style={styles.wifiTitle}>Wait for Wi-Fi for photos</Text>
                <Text style={styles.wifiSub}>Notes still send right away on weak signal</Text>
              </View>
              <Switch
                value={wifiOnly}
                onValueChange={(val) => {
                  void handleToggleWifiOnly(val);
                }}
                trackColor={{ false: COLORS.border, true: COLORS.rose }}
                thumbColor={wifiOnly ? COLORS.roseDark : COLORS.surface}
              />
            </View>

            {feedback ? <Text style={styles.feedback}>{feedback}</Text> : null}

            <Pressable
              onPress={() => {
                void handleSaveEntry();
              }}
              disabled={saving || (!text.trim() && !pickedPhotoUri && !recordedVoice)}
              style={({ pressed }) => [
                styles.saveBtn,
                (saving || (!text.trim() && !pickedPhotoUri && !recordedVoice)) && styles.btnDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.saveBtnText}>{saving ? 'Saving...' : 'Save Entry'}</Text>
            </Pressable>
          </View>

          <View style={styles.historySection}>
            <Text style={styles.historyTitle}>Your Journal History</Text>
            {entries.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>
                  No notes yet. Your quiet reflections will appear here.
                </Text>
              </View>
            ) : (
              entries.map((entry) => {
                const badge = getEntryStatusLabel(entry);
                return (
                  <View key={entry.id} style={[styles.entryCard, CARD_SHADOW]}>
                    <View style={styles.entryTop}>
                      <View style={styles.entryMetaLeft}>
                        <Text style={styles.entryDate}>{entry.date_key}</Text>
                        {entry.mood ? (
                          <View style={styles.entryMoodPill}>
                            <Text style={styles.entryMoodText}>{entry.mood}</Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={[styles.entryStatusBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.entryStatusText, { color: badge.color }]}>
                          {badge.label}
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.entryText}>{entry.text}</Text>

                    {entry.photo_uri ? (
                      <Image source={{ uri: entry.photo_uri }} style={styles.entryThumb} />
                    ) : null}

                    {entry.voice_uri ? (
                      <VoiceNotePlayer
                        uri={entry.voice_uri}
                        label="Your voice note"
                        compact
                      />
                    ) : null}

                    <Text style={styles.entryTime}>{formatShortDate(entry.created_at)}</Text>
                  </View>
                );
              })
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 36,
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: COLORS.text,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  subtitle: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 19,
  },
  composerCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  moodRow: {
    flexDirection: 'row',
    gap: 8,
  },
  moodPill: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  moodPillActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  moodPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
  },
  moodPillTextActive: {
    color: COLORS.surface,
  },
  textArea: {
    minHeight: 110,
    backgroundColor: COLORS.bg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    fontSize: 15,
    color: COLORS.text,
    lineHeight: 22,
  },
  attachBtn: {
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  attachBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  photoPreviewWrap: {
    gap: 8,
    alignItems: 'flex-start',
  },
  photoPreview: {
    width: '100%',
    height: 170,
    borderRadius: 14,
    backgroundColor: COLORS.blush,
  },
  removePhotoBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  removePhotoText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  wifiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  wifiLabelWrap: {
    flex: 1,
  },
  wifiTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  wifiSub: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  feedback: {
    fontSize: 13,
    color: COLORS.sage,
    fontWeight: '600',
    textAlign: 'center',
  },
  saveBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveBtnText: {
    color: COLORS.surface,
    fontSize: 15,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.85,
  },
  historySection: {
    marginTop: 6,
    gap: 10,
  },
  historyTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.text,
  },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  entryCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 15,
    gap: 10,
  },
  entryTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  entryMetaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  entryDate: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    fontVariant: ['tabular-nums'],
  },
  entryMoodPill: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  entryMoodText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  entryStatusBadge: {
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  entryStatusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  entryText: {
    fontSize: 14,
    color: COLORS.text,
    lineHeight: 21,
  },
  entryThumb: {
    width: '100%',
    height: 160,
    borderRadius: 12,
    backgroundColor: COLORS.blush,
  },
  entryTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
});
