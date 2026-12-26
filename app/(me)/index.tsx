import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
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
import {
  HeartStickerBurstModal,
  MyMoodTriggerPill,
  PartnerMoodPeek,
  useHeartBurstController,
} from '../../components/ChibiPartnerCompanion';
import { DiagnosticsModal } from '../../components/DiagnosticsModal';
import { FullPhotoView } from '../../components/FullPhotoView';
import { CARD_SHADOW, COLORS, formatTimestamp } from '../../components/theme';
import { RecordedVoiceClip, VoiceNoteRecorder } from '../../components/VoiceNoteRecorder';
import { ROOM_PATHS, subscribeRtdb } from '../../lib/firebase';
import {
  addDaysToDateKey,
  getEffectiveTodayKey,
  getOjtProgress,
  OJT_START_DATE,
  SLOTS,
  SLOT_LABELS,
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
  subscribeRemoteUpdates,
  subscribeSyncState,
} from '../../lib/outboxSync';

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

type PickedPhoto = {
  uri: string;
  width?: number;
  height?: number;
};

type HomeSection = 'schedule' | 'voices';

export default function MeLiveNoteScreen() {
  const [section, setSection] = useState<HomeSection>('schedule');
  const [todayKey, setTodayKey] = useState('');
  const [dateKey, setDateKey] = useState('');
  const [slot, setSlot] = useState<SlotType>('morning');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [pickedPhoto, setPickedPhoto] = useState<PickedPhoto | null>(null);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceClip | null>(null);
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);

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
  const [androidKbPadding, setAndroidKbPadding] = useState(0);
  const { burst, hideBurst, triggerSendBurst } = useHeartBurstController('me');

  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const outerRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const kbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleCardYRef = useRef(0);
  const titleFieldYRef = useRef(0);
  const bodyFieldYRef = useRef(0);
  const tapCountRef = useRef(0);
  const lastTapAtRef = useRef(0);

  const measureKbOverlap = useCallback((screenY: number, kbHeight: number) => {
    if (Platform.OS !== 'android') return;
    if (kbTimerRef.current) {
      clearTimeout(kbTimerRef.current);
    }
    kbTimerRef.current = setTimeout(() => {
      if (!outerRef.current) {
        setAndroidKbPadding(Math.max(0, Math.ceil(kbHeight)) + 6);
        return;
      }
      outerRef.current.measureInWindow((_x, y, _w, h) => {
        const outerBottom = y + h;
        const overlap =
          screenY > 0 && outerBottom > 0
            ? Math.max(0, outerBottom - screenY)
            : Math.max(0, kbHeight);
        setAndroidKbPadding(overlap > 0 ? Math.ceil(overlap) + 6 : 0);
      });
    }, 50);
  }, []);

  const scrollFieldIntoView = useCallback((fieldOffsetY: number) => {
    setTimeout(() => {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, scheduleCardYRef.current + fieldOffsetY - 28),
        animated: true,
      });
    }, 180);
  }, []);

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
    const unsubNudge = subscribeRtdb<HeartNudgePayload>(ROOM_PATHS.nudgeLatest, (val) => {
      if (val && typeof val.sentAt === 'number') {
        setLatestNudge(val);
      }
    });
    const unsubRemote = subscribeRemoteUpdates((ev) => {
      if (ev.nudge && typeof ev.nudge.sentAt === 'number') {
        setLatestNudge(ev.nudge);
      }
    });
    const kbShowSub = Keyboard.addListener('keyboardDidShow', (e) => {
      if (Platform.OS === 'android') {
        measureKbOverlap(e.endCoordinates.screenY, e.endCoordinates.height);
      }
    });
    const kbHideSub = Keyboard.addListener('keyboardDidHide', () => {
      if (Platform.OS === 'android') {
        if (kbTimerRef.current) {
          clearTimeout(kbTimerRef.current);
          kbTimerRef.current = null;
        }
        setAndroidKbPadding(0);
      }
    });
    return () => {
      if (kbTimerRef.current) {
        clearTimeout(kbTimerRef.current);
        kbTimerRef.current = null;
      }
      unsubSync();
      unsubNudge();
      unsubRemote();
      kbShowSub.remove();
      kbHideSub.remove();
    };
  }, [measureKbOverlap]);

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
    triggerSendBurst();
    try {
      await queueHeartNudge('me', 'Thinking of you & proud of you');
      setNudgeFeedback('Sent ♡');
      setTimeout(() => setNudgeFeedback(null), 2500);
    } catch {
      setNudgeFeedback('Could not send');
    }
  }, [triggerSendBurst]);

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
      setFeedback('Please add both a title and a message.');
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await queueLiveNoteOverride(trimmedDate, slot, {
        title: title.trim(),
        body: body.trim(),
        audioKey: null,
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
      setShowVoiceRecorder(false);
      setFeedback(`Scheduled for ${trimmedDate} (${SLOT_LABELS[slot]}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save scheduled note right now.';
      setFeedback(msg);
    } finally {
      setSaving(false);
    }
  }, [body, dateKey, pickedPhoto, recordedVoice, slot, title, todayKey]);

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
        `Saved "${slotLabel}" — replaces the previous clip once she has signal.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save voice clip right now.';
      setComfortVoiceFeedback(msg);
    } finally {
      setSendingComfortVoice(false);
    }
  }, [comfortVoiceClip, comfortVoiceSlot]);

  const progress = todayKey ? getOjtProgress(todayKey) : null;
  const heroHeading =
    progress?.phase === 'before'
      ? `${progress.daysLeft} day${progress.daysLeft === 1 ? '' : 's'} to Day 1`
      : progress?.phase === 'after'
        ? 'OJT complete'
        : progress
          ? `Day ${progress.dayNumber} of ${progress.totalDays}`
          : 'Loading...';

  const statusTone =
    syncStatus === 'Delivered'
      ? COLORS.sage
      : syncStatus === 'Sending quietly...' || syncStatus === 'Weak Signal'
        ? COLORS.amber
        : COLORS.roseDark;

  const quickDates = todayKey
    ? [
        { label: 'Today', value: todayKey },
        { label: 'Tomorrow', value: addDaysToDateKey(todayKey, 1) },
        { label: 'Day 1 · Jan 7', value: OJT_START_DATE },
      ]
    : [{ label: 'Day 1 · Jan 7', value: OJT_START_DATE }];

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <View ref={outerRef} style={styles.flex} collapsable={false}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            ref={scrollViewRef}
            contentContainerStyle={[
              styles.scrollContent,
              Platform.OS === 'android' &&
                androidKbPadding > 0 && { paddingBottom: androidKbPadding + 36 },
            ]}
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
          {/* Compact hero card with SINGLE partner chibi avatar perched on top-right rim */}
          <View style={styles.heroOuter}>
            <PartnerMoodPeek viewerRole="me" />
            <Pressable onPress={handleCountdownTap} style={[styles.heroCard, CARD_SHADOW]}>
              <View style={styles.heroTop}>
                <Text style={styles.heroDate} numberOfLines={1}>
                  {todayKey ? `${todayKey} · ${heroHeading}` : heroHeading}
                </Text>
              </View>
              <View style={styles.statusRow}>
                <View style={styles.statusPill}>
                  <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
                  <Text style={styles.statusText}>
                    {syncStatus === 'Delivered'
                      ? 'Delivered'
                      : syncStatus === 'Weak Signal'
                        ? 'Weak Signal'
                        : syncStatus === 'Sending quietly...'
                          ? 'Sending'
                          : 'Offline'}
                  </Text>
                </View>
                <MyMoodTriggerPill viewerRole="me" />
              </View>

              <View style={styles.heroBottom}>
                <View style={styles.nudgeMeta}>
                  <Text style={styles.nudgeMetaLabel} numberOfLines={1}>
                    {latestNudge
                      ? `Latest heart · ${latestNudge.sender === 'her' ? 'From Mommy' : 'From You'} · ${formatTimestamp(latestNudge.sentAt)}`
                      : 'Send a quick heart nudge to Mommy'}
                  </Text>
                  <Text style={styles.nudgeMetaNote} numberOfLines={1}>
                    {latestNudge ? latestNudge.note : 'No heart nudge yet'}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    void handleHeartNudge();
                  }}
                  style={({ pressed }) => [styles.heartBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.heartBtnText}>{nudgeFeedback ?? '♡ Heart'}</Text>
                </Pressable>
              </View>
            </Pressable>
          </View>

          {/* 2-pill segmented switcher */}
          <View style={styles.segBar}>
            <Pressable
              onPress={() => setSection('schedule')}
              style={[styles.segBtn, section === 'schedule' && styles.segBtnActive]}
            >
              <Text style={[styles.segText, section === 'schedule' && styles.segTextActive]}>
                Schedule Note
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setSection('voices')}
              style={[styles.segBtn, section === 'voices' && styles.segBtnActive]}
            >
              <Text style={[styles.segText, section === 'voices' && styles.segTextActive]}>
                Voice Clips
              </Text>
            </Pressable>
          </View>

          {section === 'schedule' ? (
            <View
              style={[styles.card, CARD_SHADOW]}
              onLayout={(e) => {
                scheduleCardYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <View style={styles.field}>
                <Text style={styles.label}>Date</Text>
                <TextInput
                  value={dateKey}
                  onChangeText={setDateKey}
                  placeholder="2027-01-07"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.input}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <View style={styles.pillRow}>
                  {quickDates.map((item) => {
                    const active = dateKey.trim() === item.value;
                    return (
                      <Pressable
                        key={item.label}
                        onPress={() => setDateKey(item.value)}
                        style={[styles.chip, active && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Time Slot</Text>
                <View style={styles.slotGrid}>
                  {SLOTS.map((s) => {
                    const active = s === slot;
                    return (
                      <Pressable
                        key={s}
                        onPress={() => setSlot(s)}
                        style={[styles.slotPill, active && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {SLOT_LABELS[s]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View
                style={styles.field}
                onLayout={(e) => {
                  titleFieldYRef.current = e.nativeEvent.layout.y;
                }}
              >
                <Text style={styles.label}>Title</Text>
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  onFocus={() => scrollFieldIntoView(titleFieldYRef.current)}
                  placeholder="A sweet headline for Mommy..."
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.input}
                />
              </View>

              <View
                style={styles.field}
                onLayout={(e) => {
                  bodyFieldYRef.current = e.nativeEvent.layout.y;
                }}
              >
                <Text style={styles.label}>Message</Text>
                <TextInput
                  value={body}
                  onChangeText={setBody}
                  onFocus={() => scrollFieldIntoView(bodyFieldYRef.current)}
                  placeholder="Write a note straight from your heart..."
                  placeholderTextColor={COLORS.textMuted}
                  multiline
                  textAlignVertical="top"
                  style={[styles.input, styles.textArea]}
                />
              </View>

              <View style={styles.attachRow}>
                <Pressable
                  onPress={() => {
                    void handlePickPhoto();
                  }}
                  style={[styles.attachHalfBtn, pickedPhoto && styles.attachHalfActive]}
                >
                  <Text style={styles.attachHalfText}>
                    {pickedPhoto ? '📷 Photo ready' : '📷 Add Photo'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setShowVoiceRecorder((v) => !v)}
                  style={[
                    styles.attachHalfBtn,
                    (showVoiceRecorder || recordedVoice) && styles.attachHalfActive,
                  ]}
                >
                  <Text style={styles.attachHalfText}>
                    {recordedVoice ? '🎙 Voice ready' : '🎙 Record Voice'}
                  </Text>
                </Pressable>
              </View>

              {pickedPhoto ? (
                <View style={styles.previewWrap}>
                  <FullPhotoView uri={pickedPhoto.uri} maxHeight={260} borderRadius={14} />
                  <Pressable onPress={() => setPickedPhoto(null)} style={styles.removeChip}>
                    <Text style={styles.removeChipText}>Remove photo</Text>
                  </Pressable>
                </View>
              ) : null}

              {showVoiceRecorder || recordedVoice ? (
                <VoiceNoteRecorder
                  value={recordedVoice}
                  onChange={(clip) => {
                    setRecordedVoice(clip);
                    if (!clip) setShowVoiceRecorder(false);
                  }}
                />
              ) : null}

              {feedback ? <Text style={styles.feedbackText}>{feedback}</Text> : null}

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
          ) : (
            <View style={[styles.card, CARD_SHADOW]}>
              <Text style={styles.hintText}>
                Record a clip (up to 45s) for Hold My Hand, Pretend Calls, or Open When Miss Me.
                Sending again replaces the previous recording once she has signal.
              </Text>

              <View style={styles.field}>
                <Text style={styles.label}>Voice Clip Slot</Text>
                <View style={styles.slotGrid}>
                  {COMFORT_VOICE_SLOTS.map((item) => {
                    const active = comfortVoiceSlot === item.key;
                    return (
                      <Pressable
                        key={item.key}
                        onPress={() => {
                          setComfortVoiceSlot(item.key);
                          setComfortVoiceFeedback(null);
                        }}
                        style={[styles.slotPill, active && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <VoiceNoteRecorder value={comfortVoiceClip} onChange={setComfortVoiceClip} />

              {comfortVoiceFeedback ? (
                <Text style={styles.feedbackText}>{comfortVoiceFeedback}</Text>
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
          )}
        </ScrollView>
        </KeyboardAvoidingView>
      </View>

      <DiagnosticsModal
        visible={diagVisible}
        onClose={() => setDiagVisible(false)}
        onDateOverrideChanged={() => {
          void loadToday();
        }}
      />
      <HeartStickerBurstModal burst={burst} onClose={hideBurst} />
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
    padding: 18,
    paddingBottom: 32,
    gap: 14,
  },
  heroOuter: {
    position: 'relative',
    paddingTop: 48,
  },
  heroCard: {
    backgroundColor: COLORS.blush,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 10,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingRight: 112,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  heroDate: {
    fontSize: 13,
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
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  heroBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  nudgeMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  nudgeMetaLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  nudgeMetaNote: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  heartBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  heartBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.surface,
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
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  hintText: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 19,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    backgroundColor: COLORS.bg,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.text,
  },
  textArea: {
    minHeight: 90,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blush,
  },
  slotGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  slotPill: {
    width: '48%',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blush,
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  chipTextActive: {
    color: COLORS.surface,
  },
  attachRow: {
    flexDirection: 'row',
    gap: 10,
  },
  attachHalfBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blush,
    alignItems: 'center',
  },
  attachHalfActive: {
    borderColor: COLORS.roseDark,
    backgroundColor: '#F7D9D7',
  },
  attachHalfText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  previewWrap: {
    gap: 6,
  },
  removeChip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  removeChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  feedbackText: {
    fontSize: 13,
    color: COLORS.sage,
    fontWeight: '600',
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
});
