import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  getCachedLiveNote,
  getSetting,
  JournalEntryRow,
  listJournalEntries,
  listTimelineLiveNotes,
  PastNoteSummaryRow,
  setSetting,
  updateJournalLocalMedia,
  upsertRemoteJournalMeta,
} from '../lib/db';
import { ROOM_PATHS, rtdbGetWithTimeout, subscribeRtdb } from '../lib/firebase';
import {
  getExistingJournalPhotoUri,
  saveBase64JournalPhotoToLocal,
} from '../lib/journalMedia';
import {
  DEV_DATE_OVERRIDE_KEY,
  formatLocalDateKey,
  getEffectiveTodayKey,
  getOjtProgress,
  parseLocalDateTime,
  SLOT_LABELS,
  SLOT_TIMES,
  SlotType,
} from '../lib/messageEngine';
import {
  flushOutbox,
  GentleSyncStatus,
  JournalMetaPayload,
  saveAndQueueJournalEntry,
  subscribeRemoteUpdates,
  subscribeSyncState,
  WIFI_ONLY_PHOTOS_KEY,
} from '../lib/outboxSync';
import { getExistingVoiceNoteUri, saveBase64VoiceToLocal } from '../lib/voiceMedia';
import { FullPhotoView } from './FullPhotoView';
import { CARD_SHADOW, COLORS } from './theme';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { RecordedVoiceClip, VoiceNoteRecorder } from './VoiceNoteRecorder';

export type SharedChatTimelineProps = {
  role: 'me' | 'her';
};

type TimelineItem =
  | {
      kind: 'date_divider';
      key: string;
      dateKey: string;
      label: string;
    }
  | {
      kind: 'scheduled_note';
      key: string;
      ts: number;
      note: PastNoteSummaryRow;
    }
  | {
      kind: 'chat';
      key: string;
      ts: number;
      entry: JournalEntryRow;
    };

type MediaLoadState = {
  loading: boolean;
  error?: string;
};

function getSlotLabel(slot: string): string {
  if (slot in SLOT_LABELS) {
    return SLOT_LABELS[slot as SlotType];
  }
  return slot.replace(/_/g, ' ');
}

function getSlotTimeLabel(slot: string): string {
  if (slot in SLOT_LABELS) {
    return SLOT_LABELS[slot as SlotType].split('·')[1]?.trim() ?? SLOT_TIMES[slot as SlotType];
  }
  return '';
}

function formatDateHeading(dateKey: string): string {
  const dt = parseLocalDateTime(dateKey, '12:00');
  const base = dt.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const prog = getOjtProgress(dateKey);
  if (prog.phase === 'active') {
    return `${base} · Day ${prog.dayNumber}`;
  }
  return base;
}

function formatTimeOnly(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function entrySyncLabel(entry: JournalEntryRow): { text: string; color: string } {
  const photoOk = !entry.photo_uri || entry.photo_synced === 1;
  const voiceOk = !entry.voice_uri || entry.voice_synced === 1;
  if (entry.meta_synced === 1 && photoOk && voiceOk) {
    return { text: 'Delivered', color: COLORS.sage };
  }
  if (entry.meta_synced === 1 && (!photoOk || !voiceOk)) {
    return { text: 'Text sent · media queued', color: COLORS.amber };
  }
  return { text: 'Saved safely', color: COLORS.textMuted };
}

export function SharedChatTimeline({ role }: SharedChatTimelineProps) {
  const [todayKey, setTodayKey] = useState('');
  const [isDateOverrideActive, setIsDateOverrideActive] = useState(false);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [liveNotes, setLiveNotes] = useState<PastNoteSummaryRow[]>([]);
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [refreshing, setRefreshing] = useState(false);

  const [draftText, setDraftText] = useState('');
  const [pickedPhotoUri, setPickedPhotoUri] = useState<string | null>(null);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceClip | null>(null);
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [sending, setSending] = useState(false);
  const [composerFeedback, setComposerFeedback] = useState<string | null>(null);

  const [scheduledPhotos, setScheduledPhotos] = useState<Record<string, string>>({});
  const [scheduledPhotoBusy, setScheduledPhotoBusy] = useState<Record<string, boolean>>({});
  const [mediaLoadStates, setMediaLoadStates] = useState<Record<string, MediaLoadState>>({});
  const [wifiOnly, setWifiOnly] = useState(false);
  const [androidKbPadding, setAndroidKbPadding] = useState(0);

  const listRef = useRef<FlatList<TimelineItem> | null>(null);
  const outerRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const kbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const scrollToNewest = useCallback((animated = true) => {
    setTimeout(() => {
      listRef.current?.scrollToOffset({ offset: 0, animated });
    }, 80);
  }, []);

  const loadLocal = useCallback(async () => {
    try {
      const [effectiveKey, rawOverride, wifiRaw] = await Promise.all([
        getEffectiveTodayKey(),
        getSetting(DEV_DATE_OVERRIDE_KEY),
        role === 'her' ? getSetting(WIFI_ONLY_PHOTOS_KEY) : Promise.resolve(null),
      ]);
      const overrideOn = Boolean(rawOverride && /^\d{4}-\d{2}-\d{2}$/.test(rawOverride.trim()));
      const [noteRows, journalRows] = await Promise.all([
        listTimelineLiveNotes(effectiveKey, 150),
        listJournalEntries(200),
      ]);
      setTodayKey(effectiveKey);
      setIsDateOverrideActive(overrideOn);
      if (role === 'her') setWifiOnly(wifiRaw === 'true');
      setLiveNotes(noteRows);
      setEntries(journalRows);
    } catch {
      // Keep previous list if SQLite is momentarily busy
    }
  }, [role]);

  useFocusEffect(
    useCallback(() => {
      setClockTick(Date.now());
      void loadLocal();
      const timer = setInterval(() => {
        setClockTick(Date.now());
      }, 30_000);
      return () => {
        clearInterval(timer);
      };
    }, [loadLocal])
  );

  useEffect(() => {
    const unsubSync = subscribeSyncState((snap) => {
      setSyncStatus(snap.status);
    });

    const unsubRtdb = subscribeRtdb<Record<string, JournalMetaPayload>>(
      ROOM_PATHS.journalMetaRoot,
      (data) => {
        if (!data || typeof data !== 'object') return;
        const items = Object.values(data).filter(
          (item): item is JournalMetaPayload =>
            Boolean(item && typeof item.id === 'string' && typeof item.text === 'string')
        );
        if (items.length === 0) return;
        void Promise.all(
          items.map((meta) =>
            upsertRemoteJournalMeta({
              id: meta.id,
              dateKey: meta.dateKey || formatLocalDateKey(new Date(meta.createdAt || Date.now())),
              sender: meta.sender === 'me' ? 'me' : 'her',
              mood: meta.mood ?? null,
              text: meta.text,
              hasPhoto: Boolean(meta.hasPhoto),
              hasVoice: Boolean(meta.hasVoice),
              voiceDurationSec: meta.voiceDurationSec ?? 0,
              createdAt: meta.createdAt || Date.now(),
            }).catch(() => {})
          )
        ).then(() => {
          void loadLocal();
        });
      }
    );

    const unsubRemote = subscribeRemoteUpdates((ev) => {
      if (ev.journalUpdated || ev.notesUpdated) {
        void loadLocal();
      }
    });

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        setClockTick(Date.now());
        void loadLocal();
      }
    });

    const kbShowSub = Keyboard.addListener('keyboardDidShow', (e) => {
      if (Platform.OS === 'android') {
        measureKbOverlap(e.endCoordinates.screenY, e.endCoordinates.height);
      }
      scrollToNewest(true);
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
      unsubRtdb();
      unsubRemote();
      appStateSub.remove();
      kbShowSub.remove();
      kbHideSub.remove();
    };
  }, [loadLocal, measureKbOverlap, scrollToNewest]);

  const timelineItems = useMemo<TimelineItem[]>(() => {
    const realToday = formatLocalDateKey(new Date(clockTick));
    const events: Exclude<TimelineItem, { kind: 'date_divider' }>[] = [];

    for (const note of liveNotes) {
      const slotTime = note.slot in SLOT_TIMES ? SLOT_TIMES[note.slot as SlotType] : '06:30';
      const unlockTs = parseLocalDateTime(note.date_key, slotTime).getTime();
      // Never spoil future same-day slots before their exact time
      if (
        !isDateOverrideActive &&
        note.date_key === realToday &&
        clockTick < unlockTs
      ) {
        continue;
      }
      if (!isDateOverrideActive && note.date_key > realToday) {
        continue;
      }
      events.push({
        kind: 'scheduled_note',
        key: `note_${note.date_key}_${note.slot}`,
        ts: unlockTs,
        note,
      });
    }

    for (const entry of entries) {
      events.push({
        kind: 'chat',
        key: `chat_${entry.id}`,
        ts: entry.created_at || parseLocalDateTime(entry.date_key, '12:00').getTime(),
        entry,
      });
    }

    // Newest-first for inverted FlatList so the chat opens directly at the latest message.
    events.sort((a, b) => b.ts - a.ts);

    const grouped: TimelineItem[] = [];
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      const dk = ev.kind === 'scheduled_note' ? ev.note.date_key : ev.entry.date_key;
      grouped.push(ev);
      const nextEv = events[i + 1];
      const nextDk = nextEv
        ? nextEv.kind === 'scheduled_note'
          ? nextEv.note.date_key
          : nextEv.entry.date_key
        : '';
      // Emit divider immediately AFTER the oldest item of each day so it renders ABOVE it when inverted.
      if (dk !== nextDk) {
        grouped.push({
          kind: 'date_divider',
          key: `div_${dk}`,
          dateKey: dk,
          label: formatDateHeading(dk),
        });
      }
    }
    return grouped;
  }, [clockTick, entries, isDateOverrideActive, liveNotes]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await flushOutbox({ reason: 'pull_to_refresh' });
      await loadLocal();
    } finally {
      setRefreshing(false);
    }
  }, [loadLocal]);

  const handlePickPhoto = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setComposerFeedback('Photo library permission is needed to attach a picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (!result.canceled && result.assets.length > 0) {
        setPickedPhotoUri(result.assets[0].uri);
        setComposerFeedback(null);
      }
    } catch {
      setComposerFeedback('Could not open photo picker right now.');
    }
  }, []);

  const handleSend = useCallback(async () => {
    if (sending || (!draftText.trim() && !pickedPhotoUri && !recordedVoice)) return;
    setSending(true);
    setComposerFeedback(null);
    try {
      const effectiveKey = todayKey || (await getEffectiveTodayKey());
      const fallbackText = recordedVoice
        ? 'Sent a voice note ♡'
        : 'Sent a photo ♡';
      await saveAndQueueJournalEntry({
        dateKey: effectiveKey,
        sender: role,
        mood: null,
        text: draftText.trim() || fallbackText,
        pickedPhotoUri,
        recordedVoiceUri: recordedVoice?.uri ?? null,
        voiceDurationSec: recordedVoice?.durationSec,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDraftText('');
      setPickedPhotoUri(null);
      setRecordedVoice(null);
      setShowVoiceRecorder(false);
      await loadLocal();
      scrollToNewest(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save message right now.';
      setComposerFeedback(msg);
    } finally {
      setSending(false);
    }
  }, [draftText, loadLocal, pickedPhotoUri, recordedVoice, role, scrollToNewest, sending, todayKey]);

  const handleLoadScheduledPhoto = useCallback(async (dateKey: string, slot: string) => {
    const key = `${dateKey}_${slot}`;
    setScheduledPhotoBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const row = await getCachedLiveNote(dateKey, slot);
      if (row?.photo_base64) {
        setScheduledPhotos((prev) => ({
          ...prev,
          [key]: `data:image/jpeg;base64,${row.photo_base64}`,
        }));
      }
    } finally {
      setScheduledPhotoBusy((prev) => ({ ...prev, [key]: false }));
    }
  }, []);

  const handleLoadPartnerPhoto = useCallback(
    async (entryId: string) => {
      const key = `photo_${entryId}`;
      const cached = getExistingJournalPhotoUri(entryId);
      if (cached) {
        await updateJournalLocalMedia(entryId, { photoUri: cached });
        await loadLocal();
        return;
      }
      setMediaLoadStates((prev) => ({ ...prev, [key]: { loading: true } }));
      try {
        const payload = await rtdbGetWithTimeout<{ dataBase64?: string }>(
          ROOM_PATHS.journalPhoto(entryId),
          25_000
        );
        if (!payload?.dataBase64) {
          setMediaLoadStates((prev) => ({
            ...prev,
            [key]: { loading: false, error: 'Photo hasn’t arrived yet.' },
          }));
          return;
        }
        const localUri = saveBase64JournalPhotoToLocal(payload.dataBase64, entryId);
        await updateJournalLocalMedia(entryId, { photoUri: localUri });
        setMediaLoadStates((prev) => ({ ...prev, [key]: { loading: false } }));
        await loadLocal();
      } catch {
        setMediaLoadStates((prev) => ({
          ...prev,
          [key]: { loading: false, error: 'Could not load photo — check signal.' },
        }));
      }
    },
    [loadLocal]
  );

  const handleLoadPartnerVoice = useCallback(
    async (entryId: string) => {
      const key = `voice_${entryId}`;
      const cached = getExistingVoiceNoteUri(`chat_${entryId}`);
      if (cached) {
        await updateJournalLocalMedia(entryId, { voiceUri: cached });
        await loadLocal();
        return;
      }
      setMediaLoadStates((prev) => ({ ...prev, [key]: { loading: true } }));
      try {
        const payload = await rtdbGetWithTimeout<{ dataBase64?: string }>(
          ROOM_PATHS.journalVoice(entryId),
          60_000
        );
        if (!payload?.dataBase64) {
          setMediaLoadStates((prev) => ({
            ...prev,
            [key]: { loading: false, error: 'Voice note hasn’t arrived yet.' },
          }));
          return;
        }
        const localUri = saveBase64VoiceToLocal(payload.dataBase64, `chat_${entryId}`);
        await updateJournalLocalMedia(entryId, { voiceUri: localUri });
        setMediaLoadStates((prev) => ({ ...prev, [key]: { loading: false } }));
        await loadLocal();
      } catch {
        setMediaLoadStates((prev) => ({
          ...prev,
          [key]: { loading: false, error: 'Could not load voice — check signal.' },
        }));
      }
    },
    [loadLocal]
  );

  const handleToggleWifiOnly = useCallback(async () => {
    const next = !wifiOnly;
    setWifiOnly(next);
    await setSetting(WIFI_ONLY_PHOTOS_KEY, next ? 'true' : 'false');
  }, [wifiOnly]);

  const statusTone =
    syncStatus === 'Delivered'
      ? COLORS.sage
      : syncStatus === 'Sending quietly...' || syncStatus === 'Weak Signal'
        ? COLORS.amber
        : COLORS.roseDark;

  const canSend = !sending && (Boolean(draftText.trim()) || Boolean(pickedPhotoUri) || Boolean(recordedVoice));

  const renderItem = useCallback(
    ({ item }: { item: TimelineItem }) => {
      if (item.kind === 'date_divider') {
        return (
          <View style={styles.dividerWrap}>
            <View style={styles.dividerPill}>
              <Text style={styles.dividerText}>{item.label}</Text>
            </View>
          </View>
        );
      }

      if (item.kind === 'scheduled_note') {
        const { note } = item;
        const isMine = role === 'me';
        const photoKey = `${note.date_key}_${note.slot}`;
        const loadedPhotoUri = scheduledPhotos[photoKey];
        const busyPhoto = Boolean(scheduledPhotoBusy[photoKey]);
        return (
          <View style={[styles.bubbleRow, isMine ? styles.rowRight : styles.rowLeft]}>
            <View
              style={[
                styles.bubble,
                isMine ? styles.bubbleMine : styles.bubblePartner,
                CARD_SHADOW,
              ]}
            >
              <View style={[styles.slotBadge, isMine && styles.slotBadgeMine]}>
                <Text style={styles.slotBadgeText}>{getSlotLabel(note.slot)}</Text>
              </View>
              <Text style={styles.noteTitle}>{note.title}</Text>
              <Text style={styles.bubbleText}>{note.body}</Text>

              {note.has_photo === 1 ? (
                loadedPhotoUri ? (
                  <FullPhotoView uri={loadedPhotoUri} maxHeight={340} borderRadius={12} />
                ) : (
                  <Pressable
                    onPress={() => {
                      void handleLoadScheduledPhoto(note.date_key, note.slot);
                    }}
                    style={styles.mediaBtn}
                    disabled={busyPhoto}
                  >
                    {busyPhoto ? (
                      <ActivityIndicator size="small" color={COLORS.roseDark} />
                    ) : (
                      <Text style={styles.mediaBtnText}>📷 Tap to view photo</Text>
                    )}
                  </Pressable>
                )
              ) : null}

              {note.voice_uri ? (
                <VoiceNotePlayer
                  uri={note.voice_uri}
                  label={isMine ? 'Your voice note' : 'Voice note from him'}
                  compact
                />
              ) : null}

              <Text style={styles.bubbleTime}>{getSlotTimeLabel(note.slot)}</Text>
            </View>
          </View>
        );
      }

      const { entry } = item;
      const isMine = entry.sender === role;
      const status = isMine ? entrySyncLabel(entry) : null;
      const photoState = mediaLoadStates[`photo_${entry.id}`];
      const voiceState = mediaLoadStates[`voice_${entry.id}`];
      const showRemotePhotoBtn = !entry.photo_uri && entry.has_remote_photo === 1;
      const showRemoteVoiceBtn = !entry.voice_uri && entry.has_remote_voice === 1;

      return (
        <View style={[styles.bubbleRow, isMine ? styles.rowRight : styles.rowLeft]}>
          <View
            style={[
              styles.bubble,
              isMine ? styles.bubbleMine : styles.bubblePartner,
              CARD_SHADOW,
            ]}
          >
            {entry.mood ? (
              <View style={[styles.slotBadge, isMine && styles.slotBadgeMine]}>
                <Text style={styles.slotBadgeText}>{entry.mood.replace(/_/g, ' ')}</Text>
              </View>
            ) : null}
            <Text style={styles.bubbleText}>{entry.text}</Text>

            {entry.photo_uri ? (
              <FullPhotoView uri={entry.photo_uri} maxHeight={340} borderRadius={12} />
            ) : showRemotePhotoBtn ? (
              <View style={styles.mediaWrap}>
                <Pressable
                  onPress={() => {
                    void handleLoadPartnerPhoto(entry.id);
                  }}
                  disabled={photoState?.loading}
                  style={styles.mediaBtn}
                >
                  {photoState?.loading ? (
                    <ActivityIndicator size="small" color={COLORS.roseDark} />
                  ) : (
                    <Text style={styles.mediaBtnText}>📷 Tap to load photo</Text>
                  )}
                </Pressable>
                {photoState?.error ? <Text style={styles.mediaErr}>{photoState.error}</Text> : null}
              </View>
            ) : null}

            {entry.voice_uri ? (
              <VoiceNotePlayer
                uri={entry.voice_uri}
                label={isMine ? 'Your voice note' : role === 'me' ? 'Voice note from Mommy' : 'Voice note from him'}
                durationSec={entry.voice_duration_sec || undefined}
                compact
              />
            ) : showRemoteVoiceBtn ? (
              <View style={styles.mediaWrap}>
                <Pressable
                  onPress={() => {
                    void handleLoadPartnerVoice(entry.id);
                  }}
                  disabled={voiceState?.loading}
                  style={styles.mediaBtn}
                >
                  {voiceState?.loading ? (
                    <ActivityIndicator size="small" color={COLORS.roseDark} />
                  ) : (
                    <Text style={styles.mediaBtnText}>🎙 Tap to load voice note</Text>
                  )}
                </Pressable>
                {voiceState?.error ? <Text style={styles.mediaErr}>{voiceState.error}</Text> : null}
              </View>
            ) : null}

            <View style={styles.metaRow}>
              <Text style={styles.bubbleTime}>{formatTimeOnly(item.ts)}</Text>
              {status ? (
                <Text style={[styles.statusMeta, { color: status.color }]}>· {status.text}</Text>
              ) : null}
            </View>
          </View>
        </View>
      );
    },
    [
      handleLoadPartnerPhoto,
      handleLoadPartnerVoice,
      handleLoadScheduledPhoto,
      mediaLoadStates,
      role,
      scheduledPhotoBusy,
      scheduledPhotos,
    ]
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <View ref={outerRef} style={styles.flex} collapsable={false}>
        <KeyboardAvoidingView
          style={[
            styles.flex,
            Platform.OS === 'android' && androidKbPadding > 0 && { paddingBottom: androidKbPadding },
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 0}
        >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.title}>Our Notes &amp; Replies</Text>
            <Text style={styles.subtitle}>Saved offline · Look back anytime</Text>
          </View>
          <View style={styles.headerRight}>
            {role === 'her' ? (
              <Pressable
                onPress={() => {
                  void handleToggleWifiOnly();
                }}
                style={[styles.wifiChip, wifiOnly && styles.wifiChipActive]}
              >
                <Text style={[styles.wifiChipText, wifiOnly && styles.wifiChipTextActive]}>
                  {wifiOnly ? 'Wi-Fi media' : 'Any data'}
                </Text>
              </Pressable>
            ) : null}
            <View style={styles.statusPill}>
              <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
              <Text style={styles.statusText} numberOfLines={1}>
                {syncStatus === 'Delivered'
                  ? 'Delivered'
                  : syncStatus === 'Weak Signal'
                    ? 'Weak Signal'
                    : syncStatus === 'Sending quietly...'
                      ? 'Sending'
                      : 'Offline'}
              </Text>
            </View>
          </View>
        </View>

        <FlatList
          ref={listRef}
          data={timelineItems}
          inverted={timelineItems.length > 0}
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={
            timelineItems.length === 0 ? styles.emptyContainer : styles.listContent
          }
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
          ListEmptyComponent={
            <View style={[styles.emptyCard, CARD_SHADOW]}>
              <Text style={styles.emptyHeart}>♡</Text>
              <Text style={styles.emptyTitle}>Our timeline starts here</Text>
              <Text style={styles.emptySub}>
                Unlocked daily notes and both of your replies will live together right here—even
                without signal.
              </Text>
            </View>
          }
        />

        {(pickedPhotoUri || showVoiceRecorder || recordedVoice || composerFeedback) ? (
          <View style={styles.attachTray}>
            {pickedPhotoUri ? (
              <View style={styles.previewRow}>
                <View style={styles.previewThumbWrap}>
                  <FullPhotoView
                    uri={pickedPhotoUri}
                    maxHeight={120}
                    borderRadius={10}
                    showHint={false}
                  />
                </View>
                <Pressable onPress={() => setPickedPhotoUri(null)} style={styles.clearChip}>
                  <Text style={styles.clearChipText}>Remove</Text>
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

            {composerFeedback ? (
              <Text style={styles.feedbackText}>{composerFeedback}</Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.composerBar}>
          <Pressable
            onPress={() => {
              void handlePickPhoto();
            }}
            style={styles.iconBtn}
            accessibilityLabel="Attach photo"
          >
            <Text style={styles.iconBtnText}>📷</Text>
          </Pressable>
          <Pressable
            onPress={() => setShowVoiceRecorder((v) => !v)}
            style={[styles.iconBtn, showVoiceRecorder && styles.iconBtnActive]}
            accessibilityLabel="Record voice note"
          >
            <Text style={styles.iconBtnText}>🎙</Text>
          </Pressable>
          <TextInput
            value={draftText}
            onChangeText={(txt) => {
              setDraftText(txt);
              if (composerFeedback) setComposerFeedback(null);
            }}
            onFocus={() => scrollToNewest(true)}
            placeholder={role === 'me' ? 'Reply to Mommy...' : 'Write a reply...'}
            placeholderTextColor={COLORS.textMuted}
            multiline
            maxLength={1200}
            style={styles.composerInput}
          />
          <Pressable
            onPress={() => {
              void handleSend();
            }}
            disabled={!canSend}
            style={({ pressed }) => [
              styles.sendBtn,
              !canSend && styles.sendBtnDisabled,
              pressed && styles.btnPressed,
            ]}
            accessibilityLabel="Send message"
          >
            <Text style={styles.sendBtnText}>{sending ? '…' : '➤'}</Text>
          </Pressable>
        </View>
        </KeyboardAvoidingView>
      </View>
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
  header: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.bg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontSize: 19,
    fontWeight: '700',
    color: COLORS.text,
  },
  subtitle: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  wifiChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  wifiChipActive: {
    backgroundColor: COLORS.blush,
    borderColor: COLORS.rose,
  },
  wifiChipText: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  wifiChipTextActive: {
    color: COLORS.roseDark,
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
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 10,
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
  },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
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
  dividerWrap: {
    alignItems: 'center',
    marginVertical: 6,
  },
  dividerPill: {
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  dividerText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  bubbleRow: {
    width: '100%',
    flexDirection: 'row',
  },
  rowLeft: {
    justifyContent: 'flex-start',
  },
  rowRight: {
    justifyContent: 'flex-end',
  },
  bubble: {
    maxWidth: '84%',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 6,
  },
  bubbleMine: {
    backgroundColor: COLORS.blush,
    borderBottomRightRadius: 6,
  },
  bubblePartner: {
    backgroundColor: COLORS.surface,
    borderBottomLeftRadius: 6,
  },
  slotBadge: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  slotBadgeMine: {
    backgroundColor: COLORS.surface,
  },
  slotBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  noteTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.text,
  },
  bubbleText: {
    fontSize: 14,
    color: COLORS.text,
    lineHeight: 20,
  },
  mediaWrap: {
    gap: 4,
  },
  mediaBtn: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    minWidth: 120,
    alignItems: 'center',
  },
  mediaBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  mediaErr: {
    fontSize: 11,
    color: COLORS.amber,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  bubbleTime: {
    fontSize: 10,
    color: COLORS.textMuted,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  statusMeta: {
    fontSize: 10,
    fontWeight: '600',
  },
  attachTray: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  previewThumbWrap: {
    width: 120,
  },
  clearChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  clearChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  feedbackText: {
    fontSize: 12,
    color: COLORS.amber,
    fontWeight: '600',
  },
  composerBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: {
    borderColor: COLORS.roseDark,
    backgroundColor: '#F7D9D7',
  },
  iconBtnText: {
    fontSize: 16,
  },
  composerInput: {
    flex: 1,
    minHeight: 38,
    maxHeight: 96,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
    fontSize: 14,
    color: COLORS.text,
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.roseDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
  sendBtnText: {
    color: COLORS.surface,
    fontSize: 15,
    fontWeight: '700',
  },
  btnPressed: {
    opacity: 0.85,
  },
});
