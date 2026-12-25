import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Database,
  get,
  getDatabase,
  onValue,
  ref,
  set,
  Unsubscribe,
} from 'firebase/database';

const RAW_ROOM_ID = (process.env.EXPO_PUBLIC_ROOM_ID?.trim() || '0328').replace(/^\/+|\/+$/g, '');
const ROOM_ID = RAW_ROOM_ID.startsWith('room/') ? RAW_ROOM_ID.slice(5) : RAW_ROOM_ID;

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY?.trim() || '',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() || '',
  databaseURL: process.env.EXPO_PUBLIC_FIREBASE_DATABASE_URL?.trim() || '',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID?.trim() || '',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID?.trim() || '',
};

/**
 * Room-scoped RTDB paths (free Spark plan, Realtime Database ONLY).
 * Every read/write lives under `room/${ROOM_ID}/...` (defaults to `room/0328`).
 */
const ROOT = `room/${ROOM_ID}`;

export const ROOM_PATHS = {
  canvasLatest: `${ROOT}/canvas/latest`,
  nudgeLatest: `${ROOT}/nudges/latest`,
  moodsRoot: `${ROOT}/moods`,
  mood: (role: 'me' | 'her') => `${ROOT}/moods/${role}`,
  liveNotesRoot: `${ROOT}/liveNotes`,
  liveNote: (dateKey: string, slot: string) => `${ROOT}/liveNotes/${dateKey}/${slot}`,
  scheduledRoot: `${ROOT}/scheduled`,
  scheduledItem: (dateKey: string, slot: string) => `${ROOT}/scheduled/${dateKey}_${slot}`,
  comfortVoicesRoot: `${ROOT}/comfortVoices`,
  comfortVoice: (audioKey: string) => `${ROOT}/comfortVoices/${audioKey}`,
  tokensRoot: `${ROOT}/tokens`,
  token: (role: 'me' | 'her') => `${ROOT}/tokens/${role}`,
  journalMetaRoot: `${ROOT}/journalMeta`,
  journalMeta: (id: string) => `${ROOT}/journalMeta/${id}`,
  journalPhoto: (id: string) => `${ROOT}/journalPhotos/${id}`,
  journalVoice: (id: string) => `${ROOT}/journalVoices/${id}`,
};

let appInstance: FirebaseApp | null = null;
let dbInstance: Database | null = null;

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.databaseURL &&
      firebaseConfig.projectId &&
      firebaseConfig.appId
  );
}

export function getRealtimeDb(): Database | null {
  if (!isFirebaseConfigured()) return null;
  if (dbInstance) return dbInstance;

  const existing = getApps();
  appInstance = existing.length > 0 ? existing[0] : initializeApp(firebaseConfig);
  dbInstance = getDatabase(appInstance);
  return dbInstance;
}

/**
 * Hard timeout wrapper using Promise.race + clearTimeout so weak 1-bar signal
 * never hangs an outbox flush indefinitely.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms (${label})`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export async function rtdbSetWithTimeout<T>(
  path: string,
  value: T,
  timeoutMs: number
): Promise<void> {
  const db = getRealtimeDb();
  if (!db) {
    throw new Error('Firebase RTDB is not configured');
  }
  await withTimeout(set(ref(db, path), value), timeoutMs, `SET ${path}`);
}

export async function rtdbGetWithTimeout<T>(
  path: string,
  timeoutMs: number
): Promise<T | null> {
  const db = getRealtimeDb();
  if (!db) return null;
  const snapshot = await withTimeout(get(ref(db, path)), timeoutMs, `GET ${path}`);
  return snapshot.exists() ? (snapshot.val() as T) : null;
}

export function subscribeRtdb<T>(
  path: string,
  onData: (value: T | null) => void,
  onError?: (error: Error) => void
): () => void {
  const db = getRealtimeDb();
  if (!db) return () => {};

  const unsubscribe: Unsubscribe = onValue(
    ref(db, path),
    (snapshot) => {
      onData(snapshot.exists() ? (snapshot.val() as T) : null);
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  return () => {
    unsubscribe();
  };
}
