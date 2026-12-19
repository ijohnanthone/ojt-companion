import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  addDaysToDateKey,
  formatLocalDateKey,
  getEffectiveTodayKey,
  parseLocalDateTime,
  resolveDailyMessage,
  SLOTS,
  SLOT_TIMES,
} from './messageEngine';

export const NOTIFICATION_CHANNEL_ID = 'ojt-daily-notes';
export const COMPANION_ALERTS_CHANNEL_ID = 'companion-alerts-v2';
export const ROLLING_WINDOW_DAYS = 14;

export type SchedulerSyncResult = {
  scheduledCount: number;
  nextFireAt: number | null;
};

export type SchedulerDiagnostics = {
  permissionStatus: string;
  granted: boolean;
  exactAlarmDelivery: 'alarmClock';
  queuedCount: number;
  nextFireAt: number | null;
};

export async function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNEL_ID, {
    name: 'Daily OJT Notes',
    description: 'Morning, lunch, and night love notes scheduled locally.',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 220, 140, 220],
    lightColor: '#D48A8A',
    enableVibrate: true,
    enableLights: true,
  });
  await Notifications.setNotificationChannelAsync(COMPANION_ALERTS_CHANNEL_ID, {
    name: 'Companion Alerts',
    description: 'Messenger-style alerts for heart nudges, notes, doodles, and write-backs.',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'cute_chime.wav',
    vibrationPattern: [0, 180, 100, 180],
    lightColor: '#D48A8A',
    enableVibrate: true,
    enableLights: true,
  });
}

export async function requestNotificationPermissions(): Promise<Notifications.NotificationPermissionsStatus> {
  await ensureNotificationChannel();
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return existing;
  return await Notifications.requestPermissionsAsync();
}

function extractTriggerTimestamp(trigger: Notifications.NotificationTrigger | null): number | null {
  if (!trigger || typeof trigger !== 'object') return null;
  if ('value' in trigger && typeof (trigger as { value?: unknown }).value === 'number') {
    return (trigger as { value: number }).value;
  }
  if ('date' in trigger) {
    const raw = (trigger as { date?: unknown }).date;
    if (typeof raw === 'number') return raw;
    if (raw instanceof Date) return raw.getTime();
  }
  return null;
}

/**
 * Schedules a rolling 14-day window (max ~42 slot notifications) plus a Day-13
 * keep-alive top-up reminder using Android alarmClock exact delivery.
 */
export async function syncRollingNotifications(
  nowOverride?: Date
): Promise<SchedulerSyncResult> {
  await ensureNotificationChannel();
  const perms = await Notifications.getPermissionsAsync();
  if (!perms.granted) {
    return { scheduledCount: 0, nextFireAt: null };
  }

  await Notifications.cancelAllScheduledNotificationsAsync();

  const now = nowOverride ?? new Date();
  const effectiveTodayKey = nowOverride
    ? formatLocalDateKey(nowOverride)
    : await getEffectiveTodayKey();

  let scheduledCount = 0;
  let nextFireAt: number | null = null;

  for (let dayOffset = 0; dayOffset < ROLLING_WINDOW_DAYS; dayOffset += 1) {
    const dateKey = addDaysToDateKey(effectiveTodayKey, dayOffset);
    for (const slot of SLOTS) {
      const fireDate = parseLocalDateTime(dateKey, SLOT_TIMES[slot]);
      if (fireDate.getTime() <= now.getTime() + 5000) continue;

      const msg = await resolveDailyMessage(dateKey, slot);
      await Notifications.scheduleNotificationAsync({
        content: {
          title: msg.title,
          body: msg.body,
          data: {
            messageId: msg.id,
            dateKey,
            slot,
            route: `/message/${encodeURIComponent(msg.id)}`,
          },
          sound: true,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: fireDate,
          channelId: NOTIFICATION_CHANNEL_ID,
          delivery: 'alarmClock',
        },
      });

      scheduledCount += 1;
      if (nextFireAt === null || fireDate.getTime() < nextFireAt) {
        nextFireAt = fireDate.getTime();
      }
    }
  }

  // Day-13 keep-alive top-up alert
  const keepAliveDateKey = addDaysToDateKey(effectiveTodayKey, 13);
  const keepAliveDate = parseLocalDateTime(keepAliveDateKey, '19:00');
  if (keepAliveDate.getTime() > now.getTime() + 5000) {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Quick check-in to keep notes flowing',
        body: 'Open OJT Companion for a second so your next two weeks of notes stay queued.',
        data: {
          kind: 'keep_alive',
          dateKey: keepAliveDateKey,
          route: '/',
        },
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: keepAliveDate,
        channelId: NOTIFICATION_CHANNEL_ID,
        delivery: 'alarmClock',
      },
    });
    scheduledCount += 1;
    if (nextFireAt === null || keepAliveDate.getTime() < nextFireAt) {
      nextFireAt = keepAliveDate.getTime();
    }
  }

  return { scheduledCount, nextFireAt };
}

/**
 * Schedules a 1-minute exact alarm for offline / Airplane Mode testing from Diagnostics.
 */
export async function scheduleOneMinuteTestNotification(): Promise<Date> {
  await ensureNotificationChannel();
  const fireDate = new Date(Date.now() + 60 * 1000);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Offline test alert arrived',
      body: 'Exact local alarms are working even without signal.',
      data: {
        kind: 'diagnostic_test',
        route: '/',
      },
      sound: true,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: fireDate,
      channelId: NOTIFICATION_CHANNEL_ID,
      delivery: 'alarmClock',
    },
  });
  return fireDate;
}

export async function getSchedulerDiagnostics(): Promise<SchedulerDiagnostics> {
  const perms = await Notifications.getPermissionsAsync();
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();

  let nextFireAt: number | null = null;
  for (const req of scheduled) {
    const ts = extractTriggerTimestamp(req.trigger);
    if (ts !== null && (nextFireAt === null || ts < nextFireAt)) {
      nextFireAt = ts;
    }
  }

  return {
    permissionStatus: perms.status,
    granted: perms.granted,
    exactAlarmDelivery: 'alarmClock',
    queuedCount: scheduled.length,
    nextFireAt,
  };
}
