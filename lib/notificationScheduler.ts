import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { USER_ROLE_KEY } from '../components/theme';
import { getCachedLiveNote, getSetting } from './db';
import {
  addDaysToDateKey,
  formatLocalDateKey,
  getEffectiveTodayKey,
  OJT_START_DATE,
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

let inFlightSync: Promise<SchedulerSyncResult> | null = null;
let pendingRerun = false;
let pendingNowOverride: Date | undefined = undefined;

async function cancelScheduledDailyNotes(): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const req of scheduled) {
    if (req.content?.data?.kind === 'diagnostic_test') continue;
    await Notifications.cancelScheduledNotificationAsync(req.identifier);
  }
}

async function runSyncRollingNotifications(
  nowOverride?: Date
): Promise<SchedulerSyncResult> {
  await ensureNotificationChannel();
  const role = await getSetting(USER_ROLE_KEY);
  if (role !== 'her') {
    await cancelScheduledDailyNotes();
    return { scheduledCount: 0, nextFireAt: null };
  }

  const perms = await Notifications.getPermissionsAsync();
  if (!perms.granted) {
    return { scheduledCount: 0, nextFireAt: null };
  }

  await cancelScheduledDailyNotes();

  const now = nowOverride ?? new Date();
  const effectiveTodayKey = nowOverride
    ? formatLocalDateKey(nowOverride)
    : await getEffectiveTodayKey();

  let scheduledCount = 0;
  let nextFireAt: number | null = null;

  const scheduleSlot = async (dateKey: string, slot: (typeof SLOTS)[number]) => {
    const fireDate = parseLocalDateTime(dateKey, SLOT_TIMES[slot]);
    if (fireDate.getTime() <= now.getTime() + 5000) return;

    const msg = await resolveDailyMessage(dateKey, slot);
    await Notifications.scheduleNotificationAsync({
      identifier: `ojt-daily-${dateKey}-${slot}`,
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
  };

  // Before OJT start date, still schedule any intentional custom live notes
  if (effectiveTodayKey < OJT_START_DATE) {
    let cursorKey = effectiveTodayKey;
    while (cursorKey < OJT_START_DATE) {
      for (const slot of SLOTS) {
        const live = await getCachedLiveNote(cursorKey, slot);
        if (live) {
          await scheduleSlot(cursorKey, slot);
        }
      }
      cursorKey = addDaysToDateKey(cursorKey, 1);
    }
  }

  // Anchor the 14-day rolling window to OJT_START_DATE when opened early
  const windowStartKey =
    effectiveTodayKey < OJT_START_DATE ? OJT_START_DATE : effectiveTodayKey;

  for (let dayOffset = 0; dayOffset < ROLLING_WINDOW_DAYS; dayOffset += 1) {
    const dateKey = addDaysToDateKey(windowStartKey, dayOffset);
    for (const slot of SLOTS) {
      await scheduleSlot(dateKey, slot);
    }
  }

  // Day-13 keep-alive top-up alert anchored to the active rolling window
  const keepAliveDateKey = addDaysToDateKey(windowStartKey, 13);
  const keepAliveDate = parseLocalDateTime(keepAliveDateKey, '19:00');
  if (keepAliveDate.getTime() > now.getTime() + 5000) {
    await Notifications.scheduleNotificationAsync({
      identifier: 'ojt-keep-alive',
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
 * Schedules a rolling 14-day window (max ~56 slot notifications) plus a Day-13
 * keep-alive top-up reminder using Android alarmClock exact delivery.
 * Serialized so overlapping triggers never interleave cancel/schedule calls,
 * and restricted to Her Mode so Me Mode never gets her daily OJT notes.
 */
export async function syncRollingNotifications(
  nowOverride?: Date
): Promise<SchedulerSyncResult> {
  if (inFlightSync) {
    pendingRerun = true;
    pendingNowOverride = nowOverride;
    return inFlightSync;
  }

  const run = runSyncRollingNotifications(nowOverride).finally(() => {
    inFlightSync = null;
    if (pendingRerun) {
      const rerunOverride = pendingNowOverride;
      pendingRerun = false;
      pendingNowOverride = undefined;
      void syncRollingNotifications(rerunOverride).catch(() => {});
    }
  });

  inFlightSync = run;
  return run;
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
