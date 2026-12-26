import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import {
  enqueueOutboxItem,
  getCachedComfortVoice,
  getCachedLiveNote,
  getPendingOutboxByLane,
  getPendingOutboxCounts,
  getSetting,
  insertJournalEntry,
  listJournalEntries,
  markOutboxItemFailed,
  markOutboxItemSent,
  OutboxItemRow,
  setSetting,
  updateJournalSyncFlags,
  upsertCanvasCache,
  upsertComfortVoiceCache,
  upsertLiveNoteCache,
  upsertRemoteJournalMeta,
} from './db';
import {
  isFirebaseConfigured,
  isRtdbSocketConnected,
  ROOM_PATHS,
  rtdbGetWithTimeout,
  rtdbRestGetWithTimeout,
  rtdbSetWithTimeout,
  subscribeRtdbConnection,
} from './firebase';
import { processAndStoreJournalPhoto, readJournalPhotoBase64 } from './journalMedia';
import { formatLocalDateKey, SlotType } from './messageEngine';
import { syncRollingNotifications } from './notificationScheduler';
import { notifyPartnerPush } from './pushNotify';
import {
  getExistingVoiceNoteUri,
  readVoiceNoteBase64,
  saveBase64VoiceToLocal,
  storeRecordedVoiceNote,
} from './voiceMedia';

export const LANE1_TIMEOUT_MS = 20_000;
export const LANE2_TIMEOUT_MS = 60_000;
export const SNAPSHOT_TIMEOUT_MS = 15_000;
export const RETRY_DELAY_MS = 8_000;
export const WIFI_ONLY_PHOTOS_KEY = 'wifi_only_photos';

export type AvatarMood = 'happy' | 'miss' | 'tired' | 'sad' | 'upset' | 'angry' | 'funny';
export const VALID_AVATAR_MOODS: AvatarMood[] = ['happy', 'miss', 'tired', 'sad', 'upset', 'angry', 'funny'];
export const AVATAR_MOOD_KEY = (role: 'me' | 'her') => `avatar_mood_${role}`;

export type DoodleStroke = {
  color: string;
  width: number;
  /** Normalized coordinates 0.0–1.0 */
  points: { x: number; y: number }[];
};

export type DoodleTextItem = {
  id: string;
  text: string;
  color: string;
  /** Normalized coordinates 0.0–1.0 */
  x: number;
  y: number;
  fontSize?: number;
};

export type DoodleStickerItem = {
  id: string;
  emoji: string;
  /** Normalized coordinates 0.0–1.0 */
  x: number;
  y: number;
  scale?: number;
};

export type DoodlePacket = {
  id: string;
  author: 'me' | 'her';
  strokes: DoodleStroke[];
  texts?: DoodleTextItem[];
  stickers?: DoodleStickerItem[];
  updatedAt: number;
};

export type HeartNudgePayload = {
  id: string;
  sender: 'me' | 'her';
  note: string;
  sentAt: number;
};

export type JournalMetaPayload = {
  id: string;
  dateKey: string;
  sender?: 'me' | 'her';
  mood: string | null;
  text: string;
  hasPhoto: boolean;
  hasVoice?: boolean;
  voiceDurationSec?: number;
  createdAt: number;
};

type JournalPhotoQueuePayload = {
  journalId: string;
  photoUri: string;
  dateKey: string;
  createdAt: number;
};

type JournalVoiceQueuePayload = {
  journalId: string;
  voiceUri: string;
  dateKey: string;
  durationSec: number;
  createdAt: number;
};

type ComfortVoiceQueuePayload = {
  audioKey: string;
  voiceUri: string;
  durationSec: number;
  updatedAt: number;
};

export const COMFORT_VOICE_SLOTS = [
  { key: 'hold_hand_calm_01', label: 'Hold My Hand' },
  { key: 'pretend_call_morning_01', label: 'Morning Call' },
  { key: 'pretend_call_night_01', label: 'Night Call' },
  { key: 'open_miss_me_01', label: 'Open When Miss Me' },
] as const;

export async function queueComfortVoiceClip(
  audioKey: string,
  recordedVoiceUri: string,
  durationSec: number
): Promise<void> {
  const updatedAt = Date.now();
  const stored = await storeRecordedVoiceNote(
    recordedVoiceUri,
    `comfort_${audioKey}_${updatedAt}`,
    durationSec
  );

  await upsertComfortVoiceCache({
    audioKey,
    voiceUri: stored.uri,
    durationSec: stored.durationSec,
    updatedAt,
  });

  const payload: ComfortVoiceQueuePayload = {
    audioKey,
    voiceUri: stored.uri,
    durationSec: stored.durationSec,
    updatedAt,
  };

  await enqueueOutboxItem({
    id: `comfort_voice:${audioKey}`,
    lane: 2,
    kind: 'comfort_voice',
    refPath: ROOM_PATHS.comfortVoice(audioKey),
    payloadJson: JSON.stringify(payload),
    createdAt: updatedAt,
  });

  flushOutboxQuietly('comfort_voice');
}

export type GentleSyncStatus =
  | 'Saved safely on your phone'
  | 'Sending quietly...'
  | 'Weak Signal'
  | 'Delivered';

export type RemoteUpdateEvent = {
  nudge?: HeartNudgePayload | null;
  moods?: Partial<Record<'me' | 'her', AvatarMood>>;
  journalUpdated?: boolean;
  notesUpdated?: boolean;
};

export const REST_POLL_INTERVAL_MS = 20_000;

const remoteUpdateListeners = new Set<(event: RemoteUpdateEvent) => void>();

function emitRemoteUpdate(event: RemoteUpdateEvent): void {
  for (const listener of remoteUpdateListeners) {
    listener(event);
  }
}

export function subscribeRemoteUpdates(
  listener: (event: RemoteUpdateEvent) => void
): () => void {
  remoteUpdateListeners.add(listener);
  return () => {
    remoteUpdateListeners.delete(listener);
  };
}

export type SyncStateSnapshot = {
  status: GentleSyncStatus;
  isFlushing: boolean;
  pendingLane1: number;
  pendingLane2: number;
  lastFlushAt: number | null;
  lastError: string | null;
};

export type OutboxFlushResult = {
  skipped: boolean;
  reason?: string;
  lane1Sent: number;
  lane1Failed: number;
  lane2Sent: number;
  lane2Failed: number;
  lane2SkippedWifiOnly: boolean;
};

const SEND_ONLY_REASONS = new Set([
  'heart_nudge',
  'avatar_mood',
  'doodle',
  'scheduled_note',
  'comfort_voice',
  'journal_entry',
]);
const FORCE_PULL_REASONS = new Set(['cold_start', 'pull_to_refresh']);
const SNAPSHOT_PULL_COOLDOWN_MS = 30_000;

let activeFlushPromise: Promise<OutboxFlushResult> | null = null;
let pendingFlush = false;
let pendingShouldPull = false;
let pendingForcePull = false;
let lastSnapshotPullAt = 0;
let lastState: SyncStateSnapshot = {
  status: 'Saved safely on your phone',
  isFlushing: false,
  pendingLane1: 0,
  pendingLane2: 0,
  lastFlushAt: null,
  lastError: null,
};

const listeners = new Set<(snapshot: SyncStateSnapshot) => void>();

function emitSyncState(patch: Partial<SyncStateSnapshot>): void {
  lastState = { ...lastState, ...patch };
  for (const listener of listeners) {
    listener(lastState);
  }
}

export function getSyncStatusSnapshot(): SyncStateSnapshot {
  return lastState;
}

export function subscribeSyncState(
  listener: (snapshot: SyncStateSnapshot) => void
): () => void {
  listeners.add(listener);
  listener(lastState);
  return () => {
    listeners.delete(listener);
  };
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Wraps a single network upload with hard timeout + max 1 automatic retry after 8s.
 * Battery-safe: never tight-loops.
 */
async function sendWithOneRetry(
  runAttempt: () => Promise<void>
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await runAttempt();
    return { ok: true };
  } catch {
    await delay(RETRY_DELAY_MS);
    try {
      await runAttempt();
      return { ok: true };
    } catch (retryErr) {
      return { ok: false, error: errorText(retryErr) };
    }
  }
}

async function refreshPendingCounts(statusOverride?: GentleSyncStatus): Promise<void> {
  const counts = await getPendingOutboxCounts();
  const nextStatus: GentleSyncStatus =
    statusOverride ?? (counts.total > 0 ? 'Saved safely on your phone' : 'Delivered');
  emitSyncState({
    pendingLane1: counts.lane1,
    pendingLane2: counts.lane2,
    status: nextStatus,
  });
}

// --- Offline-First Enqueue APIs ---

export async function queueHeartNudge(
  sender: 'me' | 'her',
  note = 'Thinking of you'
): Promise<HeartNudgePayload> {
  const payload: HeartNudgePayload = {
    id: makeId('heart'),
    sender,
    note,
    sentAt: Date.now(),
  };

  await enqueueOutboxItem({
    id: 'heart_nudge:latest',
    lane: 1,
    kind: 'heart_nudge',
    refPath: ROOM_PATHS.nudgeLatest,
    payloadJson: JSON.stringify(payload),
    createdAt: payload.sentAt,
  });

  await refreshPendingCounts('Saved safely on your phone');
  flushOutboxQuietly('heart_nudge');
  return payload;
}

export async function queueAvatarMood(
  role: 'me' | 'her',
  mood: AvatarMood
): Promise<void> {
  const updatedAt = Date.now();
  await setSetting(AVATAR_MOOD_KEY(role), mood);
  await enqueueOutboxItem({
    id: `mood:${role}`,
    lane: 1,
    kind: 'avatar_mood',
    refPath: ROOM_PATHS.mood(role),
    payloadJson: JSON.stringify({ role, mood, updatedAt }),
    createdAt: updatedAt,
  });
  flushOutboxQuietly('avatar_mood');
}

export async function queueDoodlePacket(packet: DoodlePacket): Promise<DoodlePacket> {
  const serialized = JSON.stringify(packet);

  // Mirror immediately into SQLite so canvas never goes blank offline
  await upsertCanvasCache({
    id: 'latest',
    strokesJson: JSON.stringify({
      strokes: packet.strokes,
      texts: packet.texts ?? [],
      stickers: packet.stickers ?? [],
    }),
    author: packet.author,
    updatedAt: packet.updatedAt,
  });

  await enqueueOutboxItem({
    id: 'doodle:latest',
    lane: 1,
    kind: 'doodle',
    refPath: ROOM_PATHS.canvasLatest,
    payloadJson: serialized,
    createdAt: packet.updatedAt,
  });

  await refreshPendingCounts('Saved safely on your phone');
  flushOutboxQuietly('doodle');
  return packet;
}

export async function queueLiveNoteOverride(
  dateKey: string,
  slot: SlotType,
  note: {
    title: string;
    body: string;
    audioKey?: string | null;
    pickedPhotoUri?: string | null;
    sourceDims?: { width?: number; height?: number };
    recordedVoiceUri?: string | null;
    voiceDurationSec?: number;
  }
): Promise<{ hasPhoto: boolean; hasVoice: boolean }> {
  const now = Date.now();
  let photoBase64: string | null = null;
  let permanentVoiceUri: string | null = null;
  let voiceBase64: string | null = null;
  let voiceDurationSec: number | null = null;

  if (note.pickedPhotoUri) {
    const stored = await processAndStoreJournalPhoto(
      note.pickedPhotoUri,
      `sched_${dateKey}_${slot}`,
      note.sourceDims
    );
    photoBase64 = await readJournalPhotoBase64(stored.uri);
  }

  if (note.recordedVoiceUri) {
    const storedVoice = await storeRecordedVoiceNote(
      note.recordedVoiceUri,
      `sched_${dateKey}_${slot}`,
      note.voiceDurationSec ?? 1
    );
    permanentVoiceUri = storedVoice.uri;
    voiceDurationSec = storedVoice.durationSec;
    voiceBase64 = await readVoiceNoteBase64(storedVoice.uri);
  }

  const payload = {
    dateKey,
    slot,
    title: note.title.trim(),
    body: note.body.trim(),
    audioKey: note.audioKey ?? null,
    photoBase64,
    voiceBase64,
    voiceDurationSec,
    updatedAt: now,
  };

  await upsertLiveNoteCache({
    dateKey,
    slot,
    title: payload.title,
    body: payload.body,
    audioKey: payload.audioKey,
    photoBase64: payload.photoBase64,
    voiceUri: permanentVoiceUri,
    updatedAt: now,
  });

  const needsLane2 = Boolean(photoBase64 || voiceBase64);
  await enqueueOutboxItem({
    id: makeId(`sched_${dateKey}_${slot}`),
    lane: needsLane2 ? 2 : 1,
    kind: needsLane2 ? 'scheduled_note' : 'live_note',
    refPath: ROOM_PATHS.scheduledItem(dateKey, slot),
    payloadJson: JSON.stringify(payload),
    createdAt: now,
  });

  await refreshPendingCounts('Saved safely on your phone');
  flushOutboxQuietly('scheduled_note');
  return { hasPhoto: Boolean(photoBase64), hasVoice: Boolean(voiceBase64) };
}

export async function saveAndQueueJournalEntry(input: {
  dateKey: string;
  sender?: 'me' | 'her';
  mood?: string | null;
  text: string;
  pickedPhotoUri?: string | null;
  recordedVoiceUri?: string | null;
  voiceDurationSec?: number;
}): Promise<{ id: string; photoUri: string | null; voiceUri: string | null }> {
  const id = makeId('journal');
  const sender = input.sender === 'me' ? 'me' : 'her';
  const createdAt = Date.now();
  let permanentPhotoUri: string | null = null;
  let permanentVoiceUri: string | null = null;
  let voiceDurationSec = 0;

  if (input.pickedPhotoUri) {
    const stored = await processAndStoreJournalPhoto(input.pickedPhotoUri, id);
    permanentPhotoUri = stored.uri;
  }

  if (input.recordedVoiceUri) {
    const storedVoice = await storeRecordedVoiceNote(
      input.recordedVoiceUri,
      id,
      input.voiceDurationSec ?? 1
    );
    permanentVoiceUri = storedVoice.uri;
    voiceDurationSec = storedVoice.durationSec;
  }

  // Insert journal row locally first (atomic sync flags per asset)
  await insertJournalEntry({
    id,
    dateKey: input.dateKey,
    sender,
    mood: input.mood ?? null,
    text: input.text.trim(),
    photoUri: permanentPhotoUri,
    voiceUri: permanentVoiceUri,
    voiceDurationSec,
    createdAt,
  });

  // Lane 1: tiny ~0.5 KB text metadata
  const metaPayload: JournalMetaPayload = {
    id,
    dateKey: input.dateKey,
    sender,
    mood: input.mood ?? null,
    text: input.text.trim(),
    hasPhoto: Boolean(permanentPhotoUri),
    hasVoice: Boolean(permanentVoiceUri),
    voiceDurationSec: permanentVoiceUri ? voiceDurationSec : undefined,
    createdAt,
  };
  await enqueueOutboxItem({
    id: `meta_${id}`,
    lane: 1,
    kind: 'journal_meta',
    refPath: ROOM_PATHS.journalMeta(id),
    payloadJson: JSON.stringify(metaPayload),
    createdAt,
  });

  // Lane 2: Base64 JPEG encoded lazily during flush
  if (permanentPhotoUri) {
    const photoQueuePayload: JournalPhotoQueuePayload = {
      journalId: id,
      photoUri: permanentPhotoUri,
      dateKey: input.dateKey,
      createdAt,
    };
    await enqueueOutboxItem({
      id: `photo_${id}`,
      lane: 2,
      kind: 'journal_photo',
      refPath: ROOM_PATHS.journalPhoto(id),
      payloadJson: JSON.stringify(photoQueuePayload),
      createdAt,
    });
  }

  // Lane 2: Base64 mono AAC voice note encoded lazily during flush
  if (permanentVoiceUri) {
    const voiceQueuePayload: JournalVoiceQueuePayload = {
      journalId: id,
      voiceUri: permanentVoiceUri,
      dateKey: input.dateKey,
      durationSec: voiceDurationSec,
      createdAt,
    };
    await enqueueOutboxItem({
      id: `voice_${id}`,
      lane: 2,
      kind: 'journal_voice',
      refPath: ROOM_PATHS.journalVoice(id),
      payloadJson: JSON.stringify(voiceQueuePayload),
      createdAt,
    });
  }

  await refreshPendingCounts('Saved safely on your phone');
  flushOutboxQuietly('journal_entry');
  return { id, photoUri: permanentPhotoUri, voiceUri: permanentVoiceUri };
}

// --- Lane Processors ---

async function flushLane1Item(item: OutboxItemRow): Promise<boolean> {
  const parsed = JSON.parse(item.payload_json) as Record<string, unknown>;
  const result = await sendWithOneRetry(() =>
    rtdbSetWithTimeout(item.ref_path, parsed, LANE1_TIMEOUT_MS)
  );

  if (result.ok) {
    await markOutboxItemSent(item.id);
    if (item.kind === 'journal_meta' && typeof parsed.id === 'string') {
      await updateJournalSyncFlags(parsed.id, { metaSynced: true, lastError: null });
    }
    triggerPushAfterSend(item.kind, parsed);
    return true;
  }

  await markOutboxItemFailed(item.id, result.error);
  if (item.kind === 'journal_meta' && typeof parsed.id === 'string') {
    await updateJournalSyncFlags(parsed.id, { lastError: result.error });
  }
  return false;
}

function truncatePreview(text: string, maxLen = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function triggerPushAfterSend(kind: string, parsed: Record<string, unknown>): void {
  if (kind === 'avatar_mood') {
    return;
  }

  if (kind === 'heart_nudge') {
    const sender = parsed.sender === 'me' ? 'me' : 'her';
    const note = typeof parsed.note === 'string' ? parsed.note : 'Thinking of you ♡';
    void notifyPartnerPush({
      senderRole: sender,
      kind: 'heart_nudge',
      title: sender === 'me' ? 'Heart nudge from him ♡' : 'Heart nudge from her ♡',
      body: truncatePreview(note),
      route: sender === 'me' ? '/(her)' : '/(me)',
    });
    return;
  }

  if (kind === 'doodle') {
    const author = parsed.author === 'me' ? 'me' : 'her';
    void notifyPartnerPush({
      senderRole: author,
      kind: 'doodle',
      title: author === 'me' ? 'New doodle for you 🎨' : 'She sent a doodle 🎨',
      body: 'Open the Doodle tab to see what was drawn for you.',
      route: author === 'me' ? '/(her)/canvas' : '/(me)/canvas',
    });
    return;
  }

  if (kind === 'live_note' || kind === 'scheduled_note') {
    const title = typeof parsed.title === 'string' ? parsed.title : 'A special note is waiting';
    const hasVoice = Boolean(parsed.voiceBase64);
    const dateKey = typeof parsed.dateKey === 'string' ? parsed.dateKey : '';
    const slot = typeof parsed.slot === 'string' ? parsed.slot : '';
    // Keep advance-scheduled future notes a surprise until their local alarm fires
    const todayKey = formatLocalDateKey(new Date());
    if (dateKey && dateKey > todayKey) {
      return;
    }
    const route =
      dateKey && slot
        ? `/message/${encodeURIComponent(`live:${dateKey}:${slot}`)}`
        : '/(her)';
    void notifyPartnerPush({
      senderRole: 'me',
      kind: 'live_note',
      title: hasVoice ? 'Sent you a voice note 🎙️' : 'A new note just landed 💌',
      body: hasVoice ? `🎙️ ${truncatePreview(title)}` : truncatePreview(title),
      route,
    });
    return;
  }

  if (kind === 'journal_meta') {
    const sender = parsed.sender === 'me' ? 'me' : 'her';
    const text =
      typeof parsed.text === 'string'
        ? parsed.text
        : sender === 'me'
          ? 'He replied in Our Chat'
          : 'She replied in Our Chat';
    const hasVoice = Boolean(parsed.hasVoice);
    void notifyPartnerPush({
      senderRole: sender,
      kind: 'write_back',
      title:
        sender === 'me'
          ? hasVoice
            ? 'Voice reply from him 🎙️'
            : 'New reply from him ♡'
          : hasVoice
            ? 'She sent you a voice note 🎙️'
            : 'New reply from Mommy 🌸',
      body: hasVoice ? `🎙️ ${truncatePreview(text)}` : truncatePreview(text),
      route: sender === 'me' ? '/(her)/writeback' : '/(me)/inbox',
    });
  }
}

async function flushLane2Item(item: OutboxItemRow): Promise<boolean> {
  if (item.kind === 'scheduled_note') {
    const parsed = JSON.parse(item.payload_json) as Record<string, unknown>;
    const result = await sendWithOneRetry(() =>
      rtdbSetWithTimeout(item.ref_path, parsed, LANE2_TIMEOUT_MS)
    );
    if (result.ok) {
      await markOutboxItemSent(item.id);
      triggerPushAfterSend(item.kind, parsed);
      return true;
    }
    await markOutboxItemFailed(item.id, result.error);
    return false;
  }

  if (item.kind === 'comfort_voice') {
    const meta = JSON.parse(item.payload_json) as ComfortVoiceQueuePayload;
    let base64: string;
    try {
      base64 = await readVoiceNoteBase64(meta.voiceUri);
    } catch (err) {
      const msg = errorText(err);
      await markOutboxItemFailed(item.id, msg);
      return false;
    }

    const uploadPayload = {
      audioKey: meta.audioKey,
      voiceBase64: base64,
      durationSec: meta.durationSec,
      updatedAt: meta.updatedAt,
    };

    const result = await sendWithOneRetry(() =>
      rtdbSetWithTimeout(item.ref_path, uploadPayload, LANE2_TIMEOUT_MS)
    );

    if (result.ok) {
      await markOutboxItemSent(item.id);
      void notifyPartnerPush({
        senderRole: 'me',
        kind: 'live_note',
        title: 'New voice clip from him ♪',
        body: 'Open Comfort Shelf to listen & save offline.',
        route: '/(her)/comfort',
      });
      return true;
    }

    await markOutboxItemFailed(item.id, result.error);
    return false;
  }

  if (item.kind === 'journal_voice') {
    const meta = JSON.parse(item.payload_json) as JournalVoiceQueuePayload;
    let base64: string;
    try {
      base64 = await readVoiceNoteBase64(meta.voiceUri);
    } catch (err) {
      const msg = errorText(err);
      await markOutboxItemFailed(item.id, msg);
      await updateJournalSyncFlags(meta.journalId, { lastError: msg });
      return false;
    }

    const uploadPayload = {
      id: meta.journalId,
      dateKey: meta.dateKey,
      mimeType: 'audio/mp4',
      durationSec: meta.durationSec,
      dataBase64: base64,
      uploadedAt: Date.now(),
    };

    const result = await sendWithOneRetry(() =>
      rtdbSetWithTimeout(item.ref_path, uploadPayload, LANE2_TIMEOUT_MS)
    );

    if (result.ok) {
      await markOutboxItemSent(item.id);
      await updateJournalSyncFlags(meta.journalId, { voiceSynced: true, lastError: null });
      return true;
    }

    await markOutboxItemFailed(item.id, result.error);
    await updateJournalSyncFlags(meta.journalId, { lastError: result.error });
    return false;
  }

  const meta = JSON.parse(item.payload_json) as JournalPhotoQueuePayload;

  let base64: string;
  try {
    base64 = await readJournalPhotoBase64(meta.photoUri);
  } catch (err) {
    const msg = errorText(err);
    await markOutboxItemFailed(item.id, msg);
    await updateJournalSyncFlags(meta.journalId, { lastError: msg });
    return false;
  }

  const uploadPayload = {
    id: meta.journalId,
    dateKey: meta.dateKey,
    mimeType: 'image/jpeg',
    dataBase64: base64,
    uploadedAt: Date.now(),
  };

  const result = await sendWithOneRetry(() =>
    rtdbSetWithTimeout(item.ref_path, uploadPayload, LANE2_TIMEOUT_MS)
  );

  if (result.ok) {
    await markOutboxItemSent(item.id);
    await updateJournalSyncFlags(meta.journalId, { photoSynced: true, lastError: null });
    return true;
  }

  await markOutboxItemFailed(item.id, result.error);
  await updateJournalSyncFlags(meta.journalId, { lastError: result.error });
  return false;
}

/**
 * Pulls latest remote snapshots (live notes + canvas) into SQLite cache so the
 * app remains populated even when signal drops again.
 */
export async function pullRemoteSnapshots(
  force = false
): Promise<{ notesUpdated: boolean }> {
  if (!isFirebaseConfigured()) return { notesUpdated: false };
  const now = Date.now();
  if (!force && lastSnapshotPullAt > 0 && now - lastSnapshotPullAt < SNAPSHOT_PULL_COOLDOWN_MS) {
    return { notesUpdated: false };
  }
  lastSnapshotPullAt = now;
  let notesUpdated = false;

  const [liveNotesRes, scheduledRes, comfortVoicesRes, canvasRes, journalMetaRes, moodsRes] = await Promise.allSettled([
    rtdbGetWithTimeout<
      Record<
        string,
        Record<string, { title: string; body: string; audioKey?: string | null; updatedAt?: number }>
      >
    >(ROOM_PATHS.liveNotesRoot, SNAPSHOT_TIMEOUT_MS),
    rtdbGetWithTimeout<
      Record<
        string,
        {
          dateKey?: string;
          slot?: string;
          title: string;
          body: string;
          audioKey?: string | null;
          photoBase64?: string | null;
          voiceBase64?: string | null;
          voiceDurationSec?: number | null;
          updatedAt?: number;
        }
      >
    >(ROOM_PATHS.scheduledRoot, SNAPSHOT_TIMEOUT_MS),
    rtdbGetWithTimeout<
      Record<
        string,
        {
          audioKey?: string;
          voiceBase64?: string;
          durationSec?: number;
          updatedAt?: number;
        }
      >
    >(ROOM_PATHS.comfortVoicesRoot, SNAPSHOT_TIMEOUT_MS),
    rtdbGetWithTimeout<DoodlePacket>(ROOM_PATHS.canvasLatest, SNAPSHOT_TIMEOUT_MS),
    rtdbGetWithTimeout<Record<string, JournalMetaPayload>>(
      ROOM_PATHS.journalMetaRoot,
      SNAPSHOT_TIMEOUT_MS
    ),
    rtdbGetWithTimeout<Record<string, { mood?: string }>>(
      ROOM_PATHS.moodsRoot,
      SNAPSHOT_TIMEOUT_MS
    ),
  ]);

  if (liveNotesRes.status === 'fulfilled' && liveNotesRes.value && typeof liveNotesRes.value === 'object') {
    for (const [dateKey, slotsObj] of Object.entries(liveNotesRes.value)) {
      if (!slotsObj || typeof slotsObj !== 'object') continue;
      for (const [slot, note] of Object.entries(slotsObj)) {
        if (!note || typeof note.title !== 'string' || typeof note.body !== 'string') continue;
        const remoteUpdatedAt = typeof note.updatedAt === 'number' ? note.updatedAt : Date.now();
        const existing = await getCachedLiveNote(dateKey, slot);
        if (existing && remoteUpdatedAt <= existing.updated_at) continue;
        await upsertLiveNoteCache({
          dateKey,
          slot,
          title: note.title,
          body: note.body,
          audioKey: note.audioKey ?? null,
          updatedAt: remoteUpdatedAt,
        });
        notesUpdated = true;
      }
    }
  }

  // Pull scheduled date+slot notes including missed past days for Keepsake Archive
  if (scheduledRes.status === 'fulfilled' && scheduledRes.value && typeof scheduledRes.value === 'object') {
    for (const [compoundKey, note] of Object.entries(scheduledRes.value)) {
      if (!note || typeof note.title !== 'string' || typeof note.body !== 'string') continue;
      const sepIdx = compoundKey.indexOf('_');
      const dateKey =
        typeof note.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(note.dateKey)
          ? note.dateKey
          : sepIdx > 0
            ? compoundKey.slice(0, sepIdx)
            : '';
      const slot =
        typeof note.slot === 'string' && note.slot.length > 0
          ? note.slot
          : sepIdx > 0
            ? compoundKey.slice(sepIdx + 1)
            : '';
      if (!dateKey || !slot) continue;

      const remoteUpdatedAt = typeof note.updatedAt === 'number' ? note.updatedAt : Date.now();
      const existing = await getCachedLiveNote(dateKey, slot);
      const hasRemoteVoice = typeof note.voiceBase64 === 'string' && note.voiceBase64.length > 0;
      const voiceId = `sched_${dateKey}_${slot}`;
      const existingVoiceUri = hasRemoteVoice ? getExistingVoiceNoteUri(voiceId) : null;
      const isNewer = !existing || remoteUpdatedAt > existing.updated_at;
      const missingVoiceFile = hasRemoteVoice && !existingVoiceUri;

      if (!isNewer && !missingVoiceFile) continue;

      let localVoiceUri: string | null = existingVoiceUri;
      if (hasRemoteVoice && (isNewer || !existingVoiceUri)) {
        try {
          localVoiceUri = saveBase64VoiceToLocal(note.voiceBase64 as string, voiceId);
        } catch {
          localVoiceUri = existingVoiceUri;
        }
      }

      await upsertLiveNoteCache({
        dateKey,
        slot,
        title: note.title,
        body: note.body,
        audioKey: note.audioKey ?? null,
        photoBase64: note.photoBase64 ?? null,
        voiceUri: localVoiceUri,
        updatedAt: remoteUpdatedAt,
      });
      notesUpdated = true;
    }
  }

  // Pull overridable Comfort & Pretend Call voice clips into local offline storage
  if (
    comfortVoicesRes.status === 'fulfilled' &&
    comfortVoicesRes.value &&
    typeof comfortVoicesRes.value === 'object'
  ) {
    for (const [audioKey, clip] of Object.entries(comfortVoicesRes.value)) {
      if (!clip || typeof clip.voiceBase64 !== 'string' || clip.voiceBase64.length === 0) {
        continue;
      }
      const remoteUpdatedAt = typeof clip.updatedAt === 'number' ? clip.updatedAt : Date.now();
      const existing = await getCachedComfortVoice(audioKey);
      const existingFile = getExistingVoiceNoteUri(`comfort_${audioKey}`);
      if (existing && existingFile && remoteUpdatedAt <= existing.updated_at) {
        continue;
      }
      try {
        const localUri = saveBase64VoiceToLocal(clip.voiceBase64, `comfort_${audioKey}`);
        await upsertComfortVoiceCache({
          audioKey,
          voiceUri: localUri,
          durationSec: typeof clip.durationSec === 'number' ? clip.durationSec : 0,
          updatedAt: remoteUpdatedAt,
        });
        notesUpdated = true;
      } catch {
        // Non-fatal if a single clip fails to decode
      }
    }
  }

  if (canvasRes.status === 'fulfilled') {
    const canvas = canvasRes.value;
    if (
      canvas &&
      (Array.isArray(canvas.strokes) ||
        Array.isArray(canvas.texts) ||
        Array.isArray(canvas.stickers))
    ) {
      await upsertCanvasCache({
        id: 'latest',
        strokesJson: JSON.stringify({
          strokes: Array.isArray(canvas.strokes) ? canvas.strokes : [],
          texts: Array.isArray(canvas.texts) ? canvas.texts : [],
          stickers: Array.isArray(canvas.stickers) ? canvas.stickers : [],
        }),
        author: canvas.author ?? 'me',
        updatedAt: canvas.updatedAt ?? Date.now(),
      });
    }
  }

  if (journalMetaRes.status === 'fulfilled' && journalMetaRes.value && typeof journalMetaRes.value === 'object') {
    for (const meta of Object.values(journalMetaRes.value)) {
      if (!meta || typeof meta.id !== 'string' || typeof meta.text !== 'string') continue;
      try {
        await upsertRemoteJournalMeta({
          id: meta.id,
          dateKey: meta.dateKey || formatLocalDateKey(new Date(meta.createdAt || Date.now())),
          sender: meta.sender === 'me' ? 'me' : 'her',
          mood: meta.mood ?? null,
          text: meta.text,
          hasPhoto: Boolean(meta.hasPhoto),
          hasVoice: Boolean(meta.hasVoice),
          voiceDurationSec: meta.voiceDurationSec ?? 0,
          createdAt: meta.createdAt || Date.now(),
        });
      } catch {
        // Non-fatal single item error
      }
    }
  }

  if (moodsRes.status === 'fulfilled' && moodsRes.value && typeof moodsRes.value === 'object') {
    for (const roleKey of ['me', 'her'] as const) {
      const remoteMood = moodsRes.value[roleKey]?.mood;
      if (
        typeof remoteMood === 'string' &&
        (VALID_AVATAR_MOODS as string[]).includes(remoteMood)
      ) {
        try {
          await setSetting(AVATAR_MOOD_KEY(roleKey), remoteMood);
        } catch {
          // Non-fatal
        }
      }
    }
  }

  return { notesUpdated };
}

let restPollInFlight = false;

/**
 * Lightweight REST GET poller for 2G/EDGE when Firebase WebSocket is down.
 * Uses shallow key listings for journalMeta & scheduled so no `.indexOn` rule
 * is required and previously downloaded Base64 media is never re-fetched.
 */
export async function pullLightUpdatesViaRest(): Promise<{
  journalUpdated: boolean;
  notesUpdated: boolean;
}> {
  if (!isFirebaseConfigured() || restPollInFlight) {
    return { journalUpdated: false, notesUpdated: false };
  }
  restPollInFlight = true;
  let journalUpdated = false;
  let notesUpdated = false;
  let polledNudge: HeartNudgePayload | null = null;
  const polledMoods: Partial<Record<'me' | 'her', AvatarMood>> = {};

  try {
    const netState = await NetInfo.fetch();
    if (netState.isConnected === false) {
      return { journalUpdated: false, notesUpdated: false };
    }

    const [nudgeRes, moodsRes, journalKeysRes, scheduledKeysRes] = await Promise.allSettled([
      rtdbRestGetWithTimeout<HeartNudgePayload>(ROOM_PATHS.nudgeLatest, LANE1_TIMEOUT_MS),
      rtdbRestGetWithTimeout<Record<string, { mood?: string }>>(
        ROOM_PATHS.moodsRoot,
        LANE1_TIMEOUT_MS
      ),
      rtdbRestGetWithTimeout<Record<string, boolean>>(
        ROOM_PATHS.journalMetaRoot,
        LANE1_TIMEOUT_MS,
        'shallow=true'
      ),
      rtdbRestGetWithTimeout<Record<string, boolean>>(
        ROOM_PATHS.scheduledRoot,
        LANE1_TIMEOUT_MS,
        'shallow=true'
      ),
    ]);

    if (
      nudgeRes.status === 'fulfilled' &&
      nudgeRes.value &&
      typeof nudgeRes.value.sentAt === 'number'
    ) {
      polledNudge = nudgeRes.value;
    }

    if (
      moodsRes.status === 'fulfilled' &&
      moodsRes.value &&
      typeof moodsRes.value === 'object'
    ) {
      for (const roleKey of ['me', 'her'] as const) {
        const remoteMood = moodsRes.value[roleKey]?.mood;
        if (
          typeof remoteMood === 'string' &&
          (VALID_AVATAR_MOODS as string[]).includes(remoteMood)
        ) {
          polledMoods[roleKey] = remoteMood as AvatarMood;
          await setSetting(AVATAR_MOOD_KEY(roleKey), remoteMood).catch(() => {});
        }
      }
    }

    if (
      journalKeysRes.status === 'fulfilled' &&
      journalKeysRes.value &&
      typeof journalKeysRes.value === 'object'
    ) {
      const existingRows = await listJournalEntries(1000).catch(() => []);
      const existingIds = new Set(existingRows.map((r) => r.id));
      const newIds = Object.keys(journalKeysRes.value).filter((id) => !existingIds.has(id));
      if (newIds.length > 0) {
        const fetched = await Promise.allSettled(
          newIds.slice(-25).map((id) =>
            rtdbRestGetWithTimeout<JournalMetaPayload>(ROOM_PATHS.journalMeta(id), LANE1_TIMEOUT_MS)
          )
        );
        for (const entryRes of fetched) {
          if (entryRes.status !== 'fulfilled' || !entryRes.value) continue;
          const meta = entryRes.value;
          if (typeof meta.id !== 'string' || typeof meta.text !== 'string') continue;
          try {
            await upsertRemoteJournalMeta({
              id: meta.id,
              dateKey: meta.dateKey || formatLocalDateKey(new Date(meta.createdAt || Date.now())),
              sender: meta.sender === 'me' ? 'me' : 'her',
              mood: meta.mood ?? null,
              text: meta.text,
              hasPhoto: Boolean(meta.hasPhoto),
              hasVoice: Boolean(meta.hasVoice),
              voiceDurationSec: meta.voiceDurationSec ?? 0,
              createdAt: meta.createdAt || Date.now(),
            });
            journalUpdated = true;
          } catch {
            // Non-fatal single item error
          }
        }
      }
    }

    if (
      scheduledKeysRes.status === 'fulfilled' &&
      scheduledKeysRes.value &&
      typeof scheduledKeysRes.value === 'object'
    ) {
      for (const compoundKey of Object.keys(scheduledKeysRes.value)) {
        const sepIdx = compoundKey.indexOf('_');
        if (sepIdx <= 0) continue;
        const dateKey = compoundKey.slice(0, sepIdx);
        const slot = compoundKey.slice(sepIdx + 1);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !slot) continue;

        const existing = await getCachedLiveNote(dateKey, slot);
        if (existing) continue;

        try {
          const note = await rtdbRestGetWithTimeout<{
            dateKey?: string;
            slot?: string;
            title: string;
            body: string;
            audioKey?: string | null;
            photoBase64?: string | null;
            voiceBase64?: string | null;
            updatedAt?: number;
          }>(`${ROOM_PATHS.scheduledRoot}/${compoundKey}`, LANE2_TIMEOUT_MS);
          if (!note || typeof note.title !== 'string' || typeof note.body !== 'string') continue;

          let localVoiceUri: string | null = null;
          if (typeof note.voiceBase64 === 'string' && note.voiceBase64.length > 0) {
            try {
              localVoiceUri = saveBase64VoiceToLocal(note.voiceBase64, `sched_${dateKey}_${slot}`);
            } catch {
              localVoiceUri = null;
            }
          }

          await upsertLiveNoteCache({
            dateKey,
            slot,
            title: note.title,
            body: note.body,
            audioKey: note.audioKey ?? null,
            photoBase64: note.photoBase64 ?? null,
            voiceUri: localVoiceUri,
            updatedAt: typeof note.updatedAt === 'number' ? note.updatedAt : Date.now(),
          });
          notesUpdated = true;
        } catch {
          // Non-fatal; will retry on next poll
        }
      }
    }

    if (notesUpdated) {
      void syncRollingNotifications().catch(() => {});
    }

    const hasMoods = Object.keys(polledMoods).length > 0;
    if (polledNudge || hasMoods || journalUpdated || notesUpdated) {
      emitRemoteUpdate({
        nudge: polledNudge,
        moods: hasMoods ? polledMoods : undefined,
        journalUpdated,
        notesUpdated,
      });
    }

    // Any successful REST response confirms reachable weak-signal path
    if (
      nudgeRes.status === 'fulfilled' ||
      moodsRes.status === 'fulfilled' ||
      journalKeysRes.status === 'fulfilled' ||
      scheduledKeysRes.status === 'fulfilled'
    ) {
      const remaining = await getPendingOutboxCounts();
      if (remaining.total === 0 && !isRtdbSocketConnected()) {
        emitSyncState({ status: 'Weak Signal' });
      }
    }

    return { journalUpdated, notesUpdated };
  } catch {
    return { journalUpdated, notesUpdated };
  } finally {
    restPollInFlight = false;
  }
}

/**
 * Starts the 20-second foreground REST poll while Firebase WebSocket is down.
 * Also promotes status pill from `Weak Signal` to `Delivered` once WebSocket
 * reconnects and the outbox is empty.
 */
export function startWeakSignalRestPoller(): () => void {
  const timer = setInterval(() => {
    if (
      AppState.currentState === 'active' &&
      !isRtdbSocketConnected() &&
      isFirebaseConfigured()
    ) {
      void pullLightUpdatesViaRest();
    }
  }, REST_POLL_INTERVAL_MS);

  const unsubConn = subscribeRtdbConnection((connected) => {
    if (connected) {
      void getPendingOutboxCounts().then((counts) => {
        if (counts.total === 0 && lastState.status === 'Weak Signal') {
          emitSyncState({ status: 'Delivered' });
        }
      });
    }
  });

  return () => {
    clearInterval(timer);
    unsubConn();
  };
}

async function runFlushInternal(shouldPull: boolean, forcePull: boolean): Promise<OutboxFlushResult> {
  const result: OutboxFlushResult = {
    skipped: false,
    lane1Sent: 0,
    lane1Failed: 0,
    lane2Sent: 0,
    lane2Failed: 0,
    lane2SkippedWifiOnly: false,
  };

  if (!isFirebaseConfigured()) {
    await refreshPendingCounts('Saved safely on your phone');
    return { ...result, skipped: true, reason: 'firebase_unconfigured' };
  }

  const netState = await NetInfo.fetch();
  // On 2G/EDGE, isInternetReachable frequently reports false even when HTTP works.
  if (netState.isConnected === false) {
    await refreshPendingCounts('Saved safely on your phone');
    return { ...result, skipped: true, reason: 'offline' };
  }

  emitSyncState({ isFlushing: true, status: 'Sending quietly...', lastError: null });

  try {
    // ALWAYS flush ALL Lane 1 items first (nudges, moods, doodles, journalMeta, liveNotes)
    const lane1Items = await getPendingOutboxByLane(1);
    for (const item of lane1Items) {
      const ok = await flushLane1Item(item);
      if (ok) result.lane1Sent += 1;
      else result.lane1Failed += 1;
    }

    // Check Wi-Fi-only preference before starting Lane 2 media uploads
    const wifiOnlyRaw = await getSetting(WIFI_ONLY_PHOTOS_KEY);
    const wifiOnlyEnabled = wifiOnlyRaw === 'true';
    const isWifi = netState.type === 'wifi';

    const lane2Items = await getPendingOutboxByLane(2);
    if (wifiOnlyEnabled && !isWifi && lane2Items.length > 0) {
      result.lane2SkippedWifiOnly = true;
    } else {
      for (const item of lane2Items) {
        const ok = await flushLane2Item(item);
        if (ok) result.lane2Sent += 1;
        else result.lane2Failed += 1;
      }
    }

    if (shouldPull) {
      if (isRtdbSocketConnected()) {
        const snap = await pullRemoteSnapshots(forcePull);
        if (snap.notesUpdated) {
          void syncRollingNotifications().catch(() => {});
        }
      } else {
        await pullLightUpdatesViaRest();
      }
    }

    const remaining = await getPendingOutboxCounts();
    const nextStatus: GentleSyncStatus =
      remaining.total === 0
        ? isRtdbSocketConnected()
          ? 'Delivered'
          : 'Weak Signal'
        : 'Saved safely on your phone';

    emitSyncState({
      isFlushing: false,
      pendingLane1: remaining.lane1,
      pendingLane2: remaining.lane2,
      lastFlushAt: Date.now(),
      status: nextStatus,
      lastError:
        result.lane1Failed + result.lane2Failed > 0
          ? `${result.lane1Failed + result.lane2Failed} item(s) waiting for stronger signal`
          : null,
    });

    return result;
  } catch (err) {
    const msg = errorText(err);
    emitSyncState({
      isFlushing: false,
      status: 'Saved safely on your phone',
      lastError: msg,
    });
    return { ...result, skipped: false, reason: msg };
  }
}

/**
 * Single-flight outbox flush so NetInfo, AppState, pull-to-refresh, and
 * WorkManager background tasks never race or double-upload.
 */
export async function flushOutbox(options?: { reason?: string }): Promise<OutboxFlushResult> {
  const reason = options?.reason ?? '';
  const shouldPull = !SEND_ONLY_REASONS.has(reason);
  const forcePull = FORCE_PULL_REASONS.has(reason);

  if (activeFlushPromise) {
    pendingFlush = true;
    pendingShouldPull = pendingShouldPull || shouldPull;
    pendingForcePull = pendingForcePull || forcePull;
    return activeFlushPromise;
  }

  activeFlushPromise = runFlushInternal(shouldPull, forcePull).finally(() => {
    activeFlushPromise = null;
    if (pendingFlush) {
      const nextPull = pendingShouldPull;
      const nextForce = pendingForcePull;
      pendingFlush = false;
      pendingShouldPull = false;
      pendingForcePull = false;
      const nextReason = nextForce ? 'pull_to_refresh' : nextPull ? 'app_active' : 'heart_nudge';
      void flushOutbox({ reason: nextReason }).catch(() => {});
    }
  });
  return activeFlushPromise;
}

export function flushOutboxQuietly(reason?: string): void {
  flushOutbox({ reason }).catch(() => {
    // Swallowed intentionally: offline-first outbox retries on next trigger
  });
}

export async function isWifiOnlyPhotosEnabled(): Promise<boolean> {
  return (await getSetting(WIFI_ONLY_PHOTOS_KEY)) === 'true';
}
