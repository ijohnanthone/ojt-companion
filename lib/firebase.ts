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
let infoConnectedAttached = false;
let rtdbSocketConnected = false;
let rtdbDisconnectedSince = Date.now();
const connectionListeners = new Set<(connected: boolean) => void>();

export function getFirebaseDatabaseUrl(): string {
  return firebaseConfig.databaseURL.replace(/\/+$/, '');
}

export function isRtdbSocketConnected(): boolean {
  return rtdbSocketConnected;
}

export function shouldUseRestFallback(): boolean {
  return !rtdbSocketConnected && Date.now() - rtdbDisconnectedSince > 3_000;
}

export function subscribeRtdbConnection(
  listener: (connected: boolean) => void
): () => void {
  connectionListeners.add(listener);
  listener(rtdbSocketConnected);
  return () => {
    connectionListeners.delete(listener);
  };
}

function setSocketConnected(connected: boolean): void {
  if (!connected && rtdbSocketConnected) {
    rtdbDisconnectedSince = Date.now();
  }
  const changed = rtdbSocketConnected !== connected;
  rtdbSocketConnected = connected;
  if (changed) {
    for (const listener of connectionListeners) {
      listener(connected);
    }
  }
}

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
  if (!infoConnectedAttached) {
    infoConnectedAttached = true;
    try {
      onValue(ref(dbInstance, '.info/connected'), (snap) => {
        setSocketConnected(snap.val() === true);
      });
    } catch {
      setSocketConnected(false);
    }
  }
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

export function buildRtdbRestUrl(path: string, query?: string): string {
  const dbUrl = getFirebaseDatabaseUrl();
  const cleanPath = path.replace(/^\/+|\/+$/g, '');
  const cleanQuery = query ? `?${query.replace(/^\?/, '')}` : '';
  return `${dbUrl}/${cleanPath}.json${cleanQuery}`;
}

export async function rtdbRestPutWithTimeout<T>(
  path: string,
  value: T,
  timeoutMs: number
): Promise<void> {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase RTDB is not configured');
  }
  const url = buildRtdbRestUrl(path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await withTimeout(
      fetch(url, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(value),
        signal: controller.signal,
      }),
      timeoutMs,
      `REST PUT ${path}`
    );
    if (!res.ok) {
      throw new Error(`REST PUT ${path} failed (HTTP ${res.status})`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function rtdbRestGetWithTimeout<T>(
  path: string,
  timeoutMs: number,
  query?: string
): Promise<T | null> {
  if (!isFirebaseConfigured()) return null;
  const url = buildRtdbRestUrl(path, query);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await withTimeout(
      fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal: controller.signal,
      }),
      timeoutMs,
      `REST GET ${path}`
    );
    if (!res.ok) {
      throw new Error(`REST GET ${path} failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as T | null | undefined;
    return data === undefined ? null : data;
  } finally {
    clearTimeout(timer);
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
  if (shouldUseRestFallback()) {
    await rtdbRestPutWithTimeout(path, value, timeoutMs);
    return;
  }
  try {
    const wsTimeout = rtdbSocketConnected ? timeoutMs : Math.min(timeoutMs, 4_000);
    await withTimeout(set(ref(db, path), value), wsTimeout, `SET ${path}`);
  } catch {
    await rtdbRestPutWithTimeout(path, value, timeoutMs);
  }
}

export async function rtdbGetWithTimeout<T>(
  path: string,
  timeoutMs: number
): Promise<T | null> {
  const db = getRealtimeDb();
  if (!db) return null;
  if (shouldUseRestFallback()) {
    return rtdbRestGetWithTimeout<T>(path, timeoutMs);
  }
  try {
    const wsTimeout = rtdbSocketConnected ? timeoutMs : Math.min(timeoutMs, 4_000);
    const snapshot = await withTimeout(get(ref(db, path)), wsTimeout, `GET ${path}`);
    return snapshot.exists() ? (snapshot.val() as T) : null;
  } catch {
    return rtdbRestGetWithTimeout<T>(path, timeoutMs);
  }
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
