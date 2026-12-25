import * as SQLite from 'expo-sqlite';

const DB_NAME = 'ojt_companion.db';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export type DailyLockRow = {
  date_key: string;
  slot: string;
  card_id: string;
  source: string;
  locked_at: number;
};

export type LiveNoteRow = {
  date_key: string;
  slot: string;
  title: string;
  body: string;
  audio_key: string | null;
  photo_base64: string | null;
  voice_uri: string | null;
  updated_at: number;
};

export type PastNoteSummaryRow = {
  date_key: string;
  slot: string;
  title: string;
  body: string;
  audio_key: string | null;
  has_photo: number;
  voice_uri: string | null;
  updated_at: number;
};

export type ComfortVoiceRow = {
  audio_key: string;
  voice_uri: string;
  duration_sec: number;
  updated_at: number;
};

export type CanvasCacheRow = {
  id: string;
  strokes_json: string;
  author: string;
  updated_at: number;
};

export type JournalEntryRow = {
  id: string;
  date_key: string;
  sender: 'me' | 'her';
  mood: string | null;
  text: string;
  photo_uri: string | null;
  voice_uri: string | null;
  has_remote_photo: number;
  has_remote_voice: number;
  voice_duration_sec: number;
  created_at: number;
  meta_synced: number;
  photo_synced: number;
  voice_synced: number;
  last_error: string | null;
};

export type OutboxItemRow = {
  id: string;
  lane: number;
  kind: string;
  ref_path: string;
  payload_json: string;
  created_at: number;
  retry_count: number;
  status: string;
  last_error: string | null;
};

async function initSchema(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS used_cards (
      card_id TEXT PRIMARY KEY,
      deck_type TEXT NOT NULL,
      used_date TEXT NOT NULL,
      slot TEXT
    );

    CREATE TABLE IF NOT EXISTS daily_locks (
      date_key TEXT NOT NULL,
      slot TEXT NOT NULL,
      card_id TEXT NOT NULL,
      source TEXT NOT NULL,
      locked_at INTEGER NOT NULL,
      PRIMARY KEY (date_key, slot)
    );

    CREATE TABLE IF NOT EXISTS live_notes_cache (
      date_key TEXT NOT NULL,
      slot TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      audio_key TEXT,
      photo_base64 TEXT,
      voice_uri TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (date_key, slot)
    );

    CREATE TABLE IF NOT EXISTS comfort_voices_cache (
      audio_key TEXT PRIMARY KEY,
      voice_uri TEXT NOT NULL,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS canvas_cache (
      id TEXT PRIMARY KEY,
      strokes_json TEXT NOT NULL,
      author TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY,
      date_key TEXT NOT NULL,
      sender TEXT NOT NULL DEFAULT 'her',
      mood TEXT,
      text TEXT NOT NULL,
      photo_uri TEXT,
      voice_uri TEXT,
      has_remote_photo INTEGER NOT NULL DEFAULT 0,
      has_remote_voice INTEGER NOT NULL DEFAULT 0,
      voice_duration_sec INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      meta_synced INTEGER NOT NULL DEFAULT 0,
      photo_synced INTEGER NOT NULL DEFAULT 0,
      voice_synced INTEGER NOT NULL DEFAULT 1,
      last_error TEXT
    );

    CREATE TABLE IF NOT EXISTS outbox_queue (
      id TEXT PRIMARY KEY,
      lane INTEGER NOT NULL,
      kind TEXT NOT NULL,
      ref_path TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT
    );
  `);

  try {
    await db.execAsync('ALTER TABLE live_notes_cache ADD COLUMN photo_base64 TEXT');
  } catch {
    // Column already exists on fresh or migrated DBs
  }
  try {
    await db.execAsync('ALTER TABLE live_notes_cache ADD COLUMN voice_uri TEXT');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE journal_entries ADD COLUMN voice_uri TEXT');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE journal_entries ADD COLUMN voice_synced INTEGER NOT NULL DEFAULT 1');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync("ALTER TABLE journal_entries ADD COLUMN sender TEXT NOT NULL DEFAULT 'her'");
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE journal_entries ADD COLUMN has_remote_photo INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE journal_entries ADD COLUMN has_remote_voice INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE journal_entries ADD COLUMN voice_duration_sec INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists
  }
  try {
    await db.runAsync("DELETE FROM outbox_queue WHERE status = 'sent'");
  } catch {
    // Non-fatal cleanup
  }
}

export async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await initSchema(db);
      return db;
    })();
  }
  return dbPromise;
}

// --- Settings ---

export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM settings WHERE key = ?',
    key
  );
  return row ? row.value : null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value
  );
}

export async function deleteSetting(key: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM settings WHERE key = ?', key);
}

// --- Used Cards & Daily Locks ---

export async function getUsedCardIds(deckType: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ card_id: string }>(
    'SELECT card_id FROM used_cards WHERE deck_type = ?',
    deckType
  );
  return rows.map((r) => r.card_id);
}

export async function markCardUsed(
  cardId: string,
  deckType: string,
  usedDate: string,
  slot?: string | null
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'INSERT OR IGNORE INTO used_cards (card_id, deck_type, used_date, slot) VALUES (?, ?, ?, ?)',
    cardId,
    deckType,
    usedDate,
    slot ?? null
  );
}

export async function clearUsedCards(deckType: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM used_cards WHERE deck_type = ?', deckType);
}

export async function getDailyLock(dateKey: string, slot: string): Promise<DailyLockRow | null> {
  const db = await getDb();
  return await db.getFirstAsync<DailyLockRow>(
    'SELECT date_key, slot, card_id, source, locked_at FROM daily_locks WHERE date_key = ? AND slot = ?',
    dateKey,
    slot
  );
}

export async function saveDailyLock(
  dateKey: string,
  slot: string,
  cardId: string,
  source: string
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO daily_locks (date_key, slot, card_id, source, locked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(date_key, slot) DO UPDATE SET
       card_id = excluded.card_id,
       source = excluded.source,
       locked_at = excluded.locked_at`,
    dateKey,
    slot,
    cardId,
    source,
    Date.now()
  );
}

// --- Live Notes Cache ---

export async function getCachedLiveNote(dateKey: string, slot: string): Promise<LiveNoteRow | null> {
  const db = await getDb();
  return await db.getFirstAsync<LiveNoteRow>(
    'SELECT date_key, slot, title, body, audio_key, photo_base64, voice_uri, updated_at FROM live_notes_cache WHERE date_key = ? AND slot = ?',
    dateKey,
    slot
  );
}

/**
 * Lightweight archive query that omits `photo_base64` from RAM so browsing
 * dozens of past notes stays instantaneous offline.
 */
export async function listPastLiveNotes(
  beforeDateKey: string,
  limit = 60
): Promise<PastNoteSummaryRow[]> {
  const db = await getDb();
  return await db.getAllAsync<PastNoteSummaryRow>(
    `SELECT
       date_key,
       slot,
       title,
       body,
       audio_key,
       CASE WHEN photo_base64 IS NOT NULL AND length(photo_base64) > 0 THEN 1 ELSE 0 END AS has_photo,
       voice_uri,
       updated_at
     FROM live_notes_cache
     WHERE date_key < ? AND date_key >= '2026-12-01'
     ORDER BY
       date_key DESC,
       CASE slot
         WHEN 'night' THEN 4
         WHEN 'end_of_day' THEN 3
         WHEN 'lunch' THEN 2
         WHEN 'morning' THEN 1
         ELSE 0
       END DESC
     LIMIT ?`,
    beforeDateKey,
    limit
  );
}

export async function listTimelineLiveNotes(
  maxDateKey: string,
  limit = 150
): Promise<PastNoteSummaryRow[]> {
  const db = await getDb();
  return await db.getAllAsync<PastNoteSummaryRow>(
    `SELECT
       date_key,
       slot,
       title,
       body,
       audio_key,
       CASE WHEN photo_base64 IS NOT NULL AND length(photo_base64) > 0 THEN 1 ELSE 0 END AS has_photo,
       voice_uri,
       updated_at
     FROM live_notes_cache
     WHERE date_key <= ? AND date_key >= '2026-12-01'
     ORDER BY
       date_key ASC,
       CASE slot
         WHEN 'morning' THEN 1
         WHEN 'lunch' THEN 2
         WHEN 'end_of_day' THEN 3
         WHEN 'night' THEN 4
         ELSE 5
       END ASC
     LIMIT ?`,
    maxDateKey,
    limit
  );
}

export async function getPastLiveNoteCount(beforeDateKey: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM live_notes_cache WHERE date_key < ? AND date_key >= '2026-12-01'",
    beforeDateKey
  );
  return row ? row.cnt : 0;
}

export async function upsertLiveNoteCache(note: {
  dateKey: string;
  slot: string;
  title: string;
  body: string;
  audioKey?: string | null;
  photoBase64?: string | null;
  voiceUri?: string | null;
  updatedAt?: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO live_notes_cache (date_key, slot, title, body, audio_key, photo_base64, voice_uri, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(date_key, slot) DO UPDATE SET
       title = excluded.title,
       body = excluded.body,
       audio_key = excluded.audio_key,
       photo_base64 = COALESCE(excluded.photo_base64, live_notes_cache.photo_base64),
       voice_uri = COALESCE(excluded.voice_uri, live_notes_cache.voice_uri),
       updated_at = excluded.updated_at`,
    note.dateKey,
    note.slot,
    note.title,
    note.body,
    note.audioKey ?? null,
    note.photoBase64 ?? null,
    note.voiceUri ?? null,
    note.updatedAt ?? Date.now()
  );
}

// --- Comfort Voices Cache ---

export async function getCachedComfortVoice(audioKey: string): Promise<ComfortVoiceRow | null> {
  const db = await getDb();
  return await db.getFirstAsync<ComfortVoiceRow>(
    'SELECT audio_key, voice_uri, duration_sec, updated_at FROM comfort_voices_cache WHERE audio_key = ?',
    audioKey
  );
}

export async function listCachedComfortVoices(): Promise<ComfortVoiceRow[]> {
  const db = await getDb();
  return await db.getAllAsync<ComfortVoiceRow>(
    'SELECT audio_key, voice_uri, duration_sec, updated_at FROM comfort_voices_cache ORDER BY updated_at DESC'
  );
}

export async function upsertComfortVoiceCache(entry: {
  audioKey: string;
  voiceUri: string;
  durationSec: number;
  updatedAt?: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO comfort_voices_cache (audio_key, voice_uri, duration_sec, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(audio_key) DO UPDATE SET
       voice_uri = excluded.voice_uri,
       duration_sec = excluded.duration_sec,
       updated_at = excluded.updated_at`,
    entry.audioKey,
    entry.voiceUri,
    Math.max(0, Math.round(entry.durationSec)),
    entry.updatedAt ?? Date.now()
  );
}

// --- Canvas Cache ---

export async function getCachedCanvas(id = 'latest'): Promise<CanvasCacheRow | null> {
  const db = await getDb();
  return await db.getFirstAsync<CanvasCacheRow>(
    'SELECT id, strokes_json, author, updated_at FROM canvas_cache WHERE id = ?',
    id
  );
}

export async function upsertCanvasCache(entry: {
  id?: string;
  strokesJson: string;
  author: string;
  updatedAt?: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO canvas_cache (id, strokes_json, author, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       strokes_json = excluded.strokes_json,
       author = excluded.author,
       updated_at = excluded.updated_at`,
    entry.id ?? 'latest',
    entry.strokesJson,
    entry.author,
    entry.updatedAt ?? Date.now()
  );
}

// --- Journal Entries ---

export async function insertJournalEntry(entry: {
  id: string;
  dateKey: string;
  sender?: 'me' | 'her';
  mood?: string | null;
  text: string;
  photoUri?: string | null;
  voiceUri?: string | null;
  voiceDurationSec?: number;
  createdAt?: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO journal_entries
      (id, date_key, sender, mood, text, photo_uri, voice_uri, has_remote_photo, has_remote_voice, voice_duration_sec, created_at, meta_synced, photo_synced, voice_synced, last_error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
    entry.id,
    entry.dateKey,
    entry.sender ?? 'her',
    entry.mood ?? null,
    entry.text,
    entry.photoUri ?? null,
    entry.voiceUri ?? null,
    entry.photoUri ? 1 : 0,
    entry.voiceUri ? 1 : 0,
    Math.max(0, Math.round(entry.voiceDurationSec ?? 0)),
    entry.createdAt ?? Date.now(),
    entry.photoUri ? 0 : 1,
    entry.voiceUri ? 0 : 1
  );
}

export async function upsertRemoteJournalMeta(meta: {
  id: string;
  dateKey: string;
  sender?: 'me' | 'her';
  mood?: string | null;
  text: string;
  hasPhoto?: boolean;
  hasVoice?: boolean;
  voiceDurationSec?: number;
  createdAt: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO journal_entries
      (id, date_key, sender, mood, text, photo_uri, voice_uri, has_remote_photo, has_remote_voice, voice_duration_sec, created_at, meta_synced, photo_synced, voice_synced, last_error)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 1, 1, 1, NULL)
     ON CONFLICT(id) DO UPDATE SET
       sender = excluded.sender,
       mood = excluded.mood,
       text = excluded.text,
       has_remote_photo = MAX(journal_entries.has_remote_photo, excluded.has_remote_photo),
       has_remote_voice = MAX(journal_entries.has_remote_voice, excluded.has_remote_voice),
       voice_duration_sec = CASE WHEN excluded.voice_duration_sec > 0 THEN excluded.voice_duration_sec ELSE journal_entries.voice_duration_sec END,
       meta_synced = 1`,
    meta.id,
    meta.dateKey,
    meta.sender === 'me' ? 'me' : 'her',
    meta.mood ?? null,
    meta.text,
    meta.hasPhoto ? 1 : 0,
    meta.hasVoice ? 1 : 0,
    Math.max(0, Math.round(meta.voiceDurationSec ?? 0)),
    meta.createdAt
  );
}

export async function updateJournalLocalMedia(
  id: string,
  updates: { photoUri?: string | null; voiceUri?: string | null }
): Promise<void> {
  const db = await getDb();
  const sets: string[] = [];
  const params: (string | null)[] = [];
  if (updates.photoUri !== undefined) {
    sets.push('photo_uri = ?');
    params.push(updates.photoUri);
  }
  if (updates.voiceUri !== undefined) {
    sets.push('voice_uri = ?');
    params.push(updates.voiceUri);
  }
  if (sets.length === 0) return;
  params.push(id);
  await db.runAsync(`UPDATE journal_entries SET ${sets.join(', ')} WHERE id = ?`, ...params);
}

export async function listJournalEntries(limit = 50): Promise<JournalEntryRow[]> {
  const db = await getDb();
  return await db.getAllAsync<JournalEntryRow>(
    'SELECT * FROM journal_entries ORDER BY created_at DESC LIMIT ?',
    limit
  );
}

export async function getJournalEntryById(id: string): Promise<JournalEntryRow | null> {
  const db = await getDb();
  return await db.getFirstAsync<JournalEntryRow>(
    'SELECT * FROM journal_entries WHERE id = ?',
    id
  );
}

export async function updateJournalSyncFlags(
  id: string,
  updates: {
    metaSynced?: boolean;
    photoSynced?: boolean;
    voiceSynced?: boolean;
    lastError?: string | null;
  }
): Promise<void> {
  const db = await getDb();
  const sets: string[] = [];
  const params: (number | string | null)[] = [];

  if (updates.metaSynced !== undefined) {
    sets.push('meta_synced = ?');
    params.push(updates.metaSynced ? 1 : 0);
  }
  if (updates.photoSynced !== undefined) {
    sets.push('photo_synced = ?');
    params.push(updates.photoSynced ? 1 : 0);
  }
  if (updates.voiceSynced !== undefined) {
    sets.push('voice_synced = ?');
    params.push(updates.voiceSynced ? 1 : 0);
  }
  if (updates.lastError !== undefined) {
    sets.push('last_error = ?');
    params.push(updates.lastError);
  }
  if (sets.length === 0) return;

  params.push(id);
  await db.runAsync(`UPDATE journal_entries SET ${sets.join(', ')} WHERE id = ?`, ...params);
}

// --- Outbox Queue ---

export async function enqueueOutboxItem(item: {
  id: string;
  lane: 1 | 2;
  kind: string;
  refPath: string;
  payloadJson: string;
  createdAt?: number;
}): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO outbox_queue
      (id, lane, kind, ref_path, payload_json, created_at, retry_count, status, last_error)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', NULL)`,
    item.id,
    item.lane,
    item.kind,
    item.refPath,
    item.payloadJson,
    item.createdAt ?? Date.now()
  );
}

export async function getPendingOutboxByLane(lane: 1 | 2): Promise<OutboxItemRow[]> {
  const db = await getDb();
  return await db.getAllAsync<OutboxItemRow>(
    `SELECT * FROM outbox_queue
     WHERE lane = ? AND status IN ('pending', 'failed')
     ORDER BY created_at ASC`,
    lane
  );
}

export async function markOutboxItemSent(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM outbox_queue WHERE id = ?', id);
}

export async function markOutboxItemFailed(id: string, errorMessage: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE outbox_queue
     SET status = 'failed', retry_count = retry_count + 1, last_error = ?
     WHERE id = ?`,
    errorMessage,
    id
  );
}

export async function getPendingOutboxCounts(): Promise<{
  lane1: number;
  lane2: number;
  total: number;
}> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ lane: number; cnt: number }>(
    `SELECT lane, COUNT(*) as cnt
     FROM outbox_queue
     WHERE status IN ('pending', 'failed')
     GROUP BY lane`
  );
  let lane1 = 0;
  let lane2 = 0;
  for (const row of rows) {
    if (row.lane === 1) lane1 = row.cnt;
    if (row.lane === 2) lane2 = row.cnt;
  }
  return { lane1, lane2, total: lane1 + lane2 };
}
