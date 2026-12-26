import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  isFirebaseConfigured,
  ROOM_PATHS,
  rtdbGetWithTimeout,
  rtdbSetWithTimeout,
  withTimeout,
} from './firebase';
import { COMPANION_ALERTS_CHANNEL_ID, ensureNotificationChannel } from './notificationScheduler';

export type PushRole = 'me' | 'her';
export type PushAlertKind = 'heart_nudge' | 'live_note' | 'doodle' | 'write_back';

type StoredTokenRecord = {
  token: string;
  updatedAt: number;
  platform: string;
};

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const TOKEN_TIMEOUT_MS = 15_000;
const PUSH_TIMEOUT_MS = 20_000;

function getEasProjectId(): string | null {
  const fromExtra = (
    Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined
  )?.eas?.projectId;
  const fromEasConfig = (Constants.easConfig as { projectId?: string } | undefined)?.projectId;
  const id = fromExtra ?? fromEasConfig;
  return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
}

/**
 * Registers the device's Expo push token and saves it under
 * `room/${ROOM_ID}/tokens/{role}`. Fails silently when offline or unconfigured.
 */
export async function registerPushTokenForRole(role: PushRole): Promise<string | null> {
  try {
    if (!isFirebaseConfigured()) return null;
    await ensureNotificationChannel();

    const perms = await Notifications.getPermissionsAsync();
    if (!perms.granted) return null;

    const projectId = getEasProjectId();
    if (!projectId) return null;

    const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
    const token = tokenResp?.data?.trim();
    if (!token) return null;

    const record: StoredTokenRecord = {
      token,
      updatedAt: Date.now(),
      platform: Platform.OS,
    };
    await rtdbSetWithTimeout(ROOM_PATHS.token(role), record, TOKEN_TIMEOUT_MS);
    return token;
  } catch {
    return null;
  }
}

/**
 * Sends a messenger-style Expo push alert to the partner device using
 * channel `companion-alerts-v2` and `cute_chime.wav`. Always fails silently
 * so offline or slow signal never blocks local/RTDB writes.
 */
export async function notifyPartnerPush(input: {
  senderRole: PushRole;
  kind: PushAlertKind;
  title: string;
  body: string;
  route?: string;
}): Promise<void> {
  try {
    if (!isFirebaseConfigured()) return;

    const partnerRole: PushRole = input.senderRole === 'me' ? 'her' : 'me';
    const raw = await rtdbGetWithTimeout<StoredTokenRecord | string>(
      ROOM_PATHS.token(partnerRole),
      PUSH_TIMEOUT_MS
    );

    const token = typeof raw === 'string' ? raw : raw?.token;
    if (
      !token ||
      (!token.startsWith('ExponentPushToken[') && !token.startsWith('ExpoPushToken['))
    ) {
      return;
    }

    const payload = {
      to: token,
      title: input.title,
      body: input.body,
      sound: 'cute_chime.wav',
      channelId: COMPANION_ALERTS_CHANNEL_ID,
      priority: 'high',
      data: {
        kind: input.kind,
        route: input.route ?? '/',
      },
    };

    await withTimeout(
      fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }),
      PUSH_TIMEOUT_MS,
      'EXPO_PUSH_SEND'
    );
  } catch {
    // Silent by design: push alerts never block offline-first writes
  }
}
