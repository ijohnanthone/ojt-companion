import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DiagnosticsModal } from '../../components/DiagnosticsModal';
import { CARD_SHADOW, COLORS, formatTimestamp } from '../../components/theme';
import { RecordedVoiceClip, VoiceNoteRecorder } from '../../components/VoiceNoteRecorder';
import { ROOM_PATHS, subscribeRtdb } from '../../lib/firebase';
import { MEDIA_REGISTRY } from '../../lib/mediaRegistry';
import {
  getEffectiveTodayKey,
  getOjtProgress,
  SLOTS,
  SlotType,
} from '../../lib/messageEngine';
import {
  COMFORT_VOICE_SLOTS,
  flushOutbox,
  GentleSyncStatus,
  HeartNudgePayload,
  queueComfortVoiceClip,
  queueHeartNudge,
  queueLiveNoteOverride,
  subscribeSyncState,
} from '../../lib/outboxSync';

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const SLOT_SHORT_LABELS: Record<SlotType, string> = {
  morning: 'Morning',
  lunch: 'Lunch',
  end_of_day: 'End of Day',
  night: 'Night',
};

type PickedPhoto = {
  uri: string;
  width?: number;
  height?: number;
};

export default function MeLiveNoteScreen() {
  const [todayKey, setTodayKey] = useState('');
  const [dateKey, setDateKey] = useState('');
  const [slot, setSlot] = useState<SlotType>('morning');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audioKey, setAudioKey] = useState<string | null>(null);
  const [pickedPhoto, setPickedPhoto] = useState<PickedPhoto | null>(null);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceClip | null>(null);
  const [comfortVoiceSlot, setComfortVoiceSlot] = useState<string>(COMFORT_VOICE_SLOTS[0].key);
  const [comfortVoiceClip, setComfortVoiceClip] = useState<RecordedVoiceClip | null>(null);
  const [sendingComfortVoice, setSendingComfortVoice] = useState(false);
  const [comfortVoiceFeedback, setComfortVoiceFeedback] = useState<string | null>(null);
  const [latestNudge, setLatestNudge] = useState<HeartNudgePayload | null>(null);
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nudgeFeedback, setNudgeFeedback] = useState<string | null>(null);
  const [diagVisible, setDiagVisible] = useState(false);

  const tapCountRef = useRef(0);
  const lastTapAtRef = useRef(0);

  const audioKeys = useMemo(() => Object.keys(MEDIA_REGISTRY), []);

  const loadToday = useCallback(async () => {
    try {
      const effective = await getEffectiveTodayKey();
      setTodayKey(effective);
      setDateKey((prev) => prev || effective);
    } catch {
      // Keep previous
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadToday();
    }, [loadToday])
  );

  useEffect(() => {
    const unsubSync = subscribeSyncState((snap) => {
      setSyncStatus(snap.status);
    });
    const unsubNudge = subscribeRtdb<HeartNudgePayload>(ROOM_PATHS.nudgeLatest, (payload) => {
      if (payload && typeof payload.sentAt === 'number') {
        setLatestNudge(payload);
      }
    });
    return () => {
      unsubSync();
      unsubNudge();
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      await loadToday();
    } finally {
      setRefreshing(false);
    }
  }, [loadToday]);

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
      await queueHeartNudge('me', 'Thinking of you & proud of you');
      setNudgeFeedback('Heart nudge queued to send ♡');
      setTimeout(() => setNudgeFeedback(null), 3500);
    } catch {
      setNudgeFeedback('Could not queue nudge right now.');
    }
  }, []);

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
        const asset = result.assets[0];
        setPickedPhoto({
          uri: asset.uri,
          width: asset.width,
          height: asset.height,
        });
        setFeedback(null);
      }
    } catch {
      setFeedback('Could not open photo picker right now.');
    }
  }, []);

  const handleSaveLiveNote = useCallback(async () => {
    const trimmedDate = dateKey.trim();
    if (!DATE_KEY_REGEX.test(trimmedDate)) {
      setFeedback('Please enter a valid YYYY-MM-DD date.');
      return;
    }
    if (todayKey && trimmedDate < todayKey) {
      const suggestion =
        trimmedDate.slice(0, 4) <= todayKey.slice(0, 4)
          ? `${Number(todayKey.slice(0, 4)) + 1}${trimmedDate.slice(4)}`
          : null;
      setFeedback(
        suggestion
          ? `That date (${trimmedDate}) is in the past—did you mean ${suggestion}?`
          : `That date (${trimmedDate}) is already in the past.`
      );
      return;
    }
    if (!title.trim() || !body.trim()) {
      setFeedback('Please add both a title and a note body.');
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await queueLiveNoteOverride(trimmedDate, slot, {
        title: title.trim(),
        body: body.trim(),
        audioKey,
        pickedPhotoUri: pickedPhoto?.uri ?? null,
        sourceDims: pickedPhoto ? { width: pickedPhoto.width, height: pickedPhoto.height } : undefined,
        recordedVoiceUri: recordedVoice?.uri ?? null,
        voiceDurationSec: recordedVoice?.durationSec,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setTitle('');
      setBody('');
      setPickedPhoto(null);
      setRecordedVoice(null);
      setFeedback(`Scheduled note saved for ${trimmedDate} (${SLOT_SHORT_LABELS[slot]}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save scheduled note right now.';
      setFeedback(msg);
    } finally {
      setSaving(false);
    }
  }, [audioKey, body, dateKey, pickedPhoto, recordedVoice, slot, title, todayKey]);

  const handleSendComfortVoice = useCallback(async () => {
    if (!comfortVoiceClip) {
      setComfortVoiceFeedback('Record a voice clip first before sending.');
      return;
    }
    setSendingComfortVoice(true);
    setComfortVoiceFeedback(null);
    try {
      await queueComfortVoiceClip(
        comfortVoiceSlot,
        comfortVoiceClip.uri,
        comfortVoiceClip.durationSec
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const slotLabel =
        COMFORT_VOICE_SLOTS.find((s) => s.key === comfortVoiceSlot)?.label ?? comfortVoiceSlot;
      setComfortVoiceClip(null);
      setComfortVoiceFeedback(
        `Saved & queued "${slotLabel}" — it will replace the previous clip and download to her phone when she has signal.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save voice clip right now.';
      setComfortVoiceFeedback(msg);
    } finally {
      setSendingComfortVoice(false);
    }
  }, [comfortVoiceClip, comfortVoiceSlot]);

  const progress = todayKey ? getOjtProgress(todayKey) : null;
  const progressTitle =
    progress?.phase === 'before'
      ? `${progress.daysLeft} day${progress.daysLeft === 1 ? '' : 's'} until Day 1`
      : progress?.phase === 'after'
        ? 'OJT journey completed'
        : progress
          ? `Day ${progress.dayNumber} of ${progress.totalDays}`
          : 'Loading...';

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
          <Pressable onPress={handleCountdownTap} style={[styles.countdownCard, CARD_SHADOW]}>
            <View style={styles.countdownTop}>
              <Text style={styles.countdownDate}>{todayKey || 'Today'}</Text>
              <View style={styles.statusPill}>
                <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
                <Text style={styles.statusText}>{syncStatus}</Text>
              </View>
            </View>
            <Text style={styles.countdownTitle}>{progressTitle}</Text>
            <Text style={styles.countdownSub}>Companion View · Live Notes & Nudges</Text>
          </Pressable>

          <View style={[styles.card, CARD_SHADOW]}>
            <Text style={styles.sectionTitle}>Heart Nudge</Text>
            {latestNudge ? (
              <View style={styles.incomingBox}>
                <Text style={styles.incomingLabel}>
                  Latest nudge · From {latestNudge.sender === 'her' ? 'Her ♡' : 'You'}
                </Text>
                <Text style={styles.incomingNote}>{latestNudge.note}</Text>
                <Text style={styles.incomingTime}>{formatTimestamp(latestNudge.sentAt)}</Text>
              </View>
            ) : (
              <Text style={styles.hintText}>No heart nudge received yet.</Text>
            )}
            <Pressable
              onPress={() => {
                void handleHeartNudge();
              }}
              style={({ pressed }) => [styles.nudgeBtn, pressed && styles.pressed]}
            >
              <Text style={styles.nudgeBtnText}>♡ Send Heart Nudge</Text>
            </Pressable>
            {nudgeFeedback ? <Text style={styles.successText}>{nudgeFeedback}</Text> : null}
          </View>

          <View style={[styles.card, CARD_SHADOW]}>
            <Text style={styles.sectionTitle}>Schedule Note (Date + Slot)</Text>
            <Text style={styles.hintText}>
              Overrides that date & slot offline once her phone syncs. Photos auto-compress under 150 KB.
            </Text>

            <View style={styles.field}>
              <Text style={styles.label}>Date (YYYY-MM-DD)</Text>
              <TextInput
                value={dateKey}
                onChangeText={setDateKey}
                placeholder="2027-01-07"
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Slot</Text>
              <View style={styles.pillRow}>
                {SLOTS.map((s) => {
                  const active = s === slot;
                  return (
                    <Pressable
                      key={s}
                      onPress={() => setSlot(s)}
                      style={[styles.slotPill, active && styles.slotPillActive]}
                    >
                      <Text style={[styles.slotPillText, active && styles.slotPillTextActive]}>
                        {SLOT_SHORT_LABELS[s]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Title</Text>
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder="A sweet headline for her"
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Body</Text>
              <TextInput
                value={body}
                onChangeText={setBody}
                placeholder="Write a note straight from your heart..."
                placeholderTextColor={COLORS.textMuted}
                multiline
                textAlignVertical="top"
                style={[styles.input, styles.textArea]}
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Optional Voice Clip</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.audioRow}
              >
                <Pressable
                  onPress={() => setAudioKey(null)}
                  style={[styles.audioPill, audioKey === null && styles.slotPillActive]}
                >
                  <Text
                    style={[styles.audioPillText, audioKey === null && styles.slotPillTextActive]}
                  >
                    None
                  </Text>
                </Pressable>
                {audioKeys.map((key) => {
                  const active = audioKey === key;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => setAudioKey(key)}
                      style={[styles.audioPill, active && styles.slotPillActive]}
                    >
                      <Text style={[styles.audioPillText, active && styles.slotPillTextActive]}>
                        {MEDIA_REGISTRY[key].label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Optional Photo Attachment</Text>
              {pickedPhoto ? (
                <View style={styles.photoPreviewWrap}>
                  <Image source={{ uri: pickedPhoto.uri }} style={styles.photoPreview} />
                  <Pressable
                    onPress={() => setPickedPhoto(null)}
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
                  style={styles.attachBtn}
                >
                  <Text style={styles.attachBtnText}>+ Attach Photo (Auto-compressed)</Text>
                </Pressable>
              )}
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Optional Voice Message (Auto-compressed)</Text>
              <VoiceNoteRecorder value={recordedVoice} onChange={setRecordedVoice} />
            </View>

            {feedback ? <Text style={styles.successText}>{feedback}</Text> : null}

            <Pressable
              onPress={() => {
                void handleSaveLiveNote();
              }}
              disabled={saving}
              style={({ pressed }) => [
                styles.saveBtn,
                saving && styles.btnDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.saveBtnText}>{saving ? 'Saving...' : 'Schedule Note'}</Text>
            </Pressable>
          </View>

          <View style={[styles.card, CARD_SHADOW]}>
            <Text style={styles.sectionTitle}>Comfort & Pretend Call Voice Clips</Text>
            <Text style={styles.hintText}>
              Record a clip (up to 45s) for Hold My Hand, Pretend Calls, or Open When Miss Me.
              Sending again replaces the previous recording automatically once she has signal.
            </Text>

            <View style={styles.field}>
              <Text style={styles.label}>Voice Clip Slot</Text>
              <View style={styles.pillRow}>
                {COMFORT_VOICE_SLOTS.map((item) => {
                  const active = comfortVoiceSlot === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      onPress={() => {
                        setComfortVoiceSlot(item.key);
                        setComfortVoiceFeedback(null);
                      }}
                      style={[styles.slotPill, active && styles.slotPillActive]}
                    >
                      <Text style={[styles.slotPillText, active && styles.slotPillTextActive]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Record Clip (Auto-compressed)</Text>
              <VoiceNoteRecorder value={comfortVoiceClip} onChange={setComfortVoiceClip} />
            </View>

            {comfortVoiceFeedback ? (
              <Text style={styles.successText}>{comfortVoiceFeedback}</Text>
            ) : null}

            <Pressable
              onPress={() => {
                void handleSendComfortVoice();
              }}
              disabled={sendingComfortVoice}
              style={({ pressed }) => [
                styles.saveBtn,
                sendingComfortVoice && styles.btnDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.saveBtnText}>
                {sendingComfortVoice ? 'Sending...' : 'Send & Replace Voice Clip'}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <DiagnosticsModal
        visible={diagVisible}
        onClose={() => setDiagVisible(false)}
        onDateOverrideChanged={() => {
          void loadToday();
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
  flex: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 36,
    gap: 16,
  },
  countdownCard: {
    backgroundColor: COLORS.blush,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
    gap: 6,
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
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.text,
  },
  countdownSub: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  card: {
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
  hintText: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 19,
  },
  incomingBox: {
    backgroundColor: COLORS.bg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 3,
  },
  incomingLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  incomingNote: {
    fontSize: 14,
    color: COLORS.text,
  },
  incomingTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  nudgeBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
    paddingVertical: 12,
    alignItems: 'center',
  },
  nudgeBtnText: {
    color: COLORS.surface,
    fontSize: 14,
    fontWeight: '700',
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  input: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.text,
  },
  textArea: {
    minHeight: 100,
    lineHeight: 20,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  slotPill: {
    minWidth: '47%',
    flexGrow: 1,
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 9,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  slotPillActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  slotPillText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  slotPillTextActive: {
    color: COLORS.surface,
  },
  audioRow: {
    flexDirection: 'row',
    gap: 8,
  },
  audioPill: {
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  audioPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
  },
  attachBtn: {
    backgroundColor: COLORS.blush,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderStyle: 'dashed',
    paddingVertical: 12,
    alignItems: 'center',
  },
  attachBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  photoPreviewWrap: {
    gap: 8,
  },
  photoPreview: {
    width: '100%',
    height: 180,
    borderRadius: 14,
    backgroundColor: COLORS.blush,
  },
  removePhotoBtn: {
    alignSelf: 'flex-start',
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
  successText: {
    fontSize: 12,
    color: COLORS.sage,
    fontWeight: '600',
    textAlign: 'center',
  },
  btnDisabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.85,
  },
});
