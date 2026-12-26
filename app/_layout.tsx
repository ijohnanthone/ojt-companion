import '../lib/backgroundSync';
import NetInfo from '@react-native-community/netinfo';
import * as Notifications from 'expo-notifications';
import { Href, router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { COLORS, USER_ROLE_KEY } from '../components/theme';
import { registerBackgroundSyncTask } from '../lib/backgroundSync';
import { getDb, getSetting } from '../lib/db';
import { formatLocalDateKey } from '../lib/messageEngine';
import {
  requestNotificationPermissions,
  syncRollingNotifications,
} from '../lib/notificationScheduler';
import { flushOutboxQuietly, startWeakSignalRestPoller } from '../lib/outboxSync';
import { registerPushTokenForRole } from '../lib/pushNotify';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

function extractRouteFromResponse(
  response: Notifications.NotificationResponse | null | undefined
): string | null {
  const rawRoute = response?.notification?.request?.content?.data?.route;
  if (typeof rawRoute === 'string' && rawRoute.startsWith('/')) {
    return rawRoute;
  }
  return null;
}

export default function RootLayout() {
  const handledNotificationIdsRef = useRef<Set<string>>(new Set());
  const lastAlarmSyncDateRef = useRef<string>(formatLocalDateKey(new Date()));

  useEffect(() => {
    let mounted = true;

    const navigateFromNotification = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const identifier = response.notification.request.identifier;
      if (handledNotificationIdsRef.current.has(identifier)) return;
      const route = extractRouteFromResponse(response);
      if (!route) return;
      handledNotificationIdsRef.current.add(identifier);
      setTimeout(() => {
        if (mounted) {
          router.push(route as Href);
        }
      }, 150);
    };

    (async () => {
      try {
        await getDb();
        await requestNotificationPermissions();
        const role = await getSetting(USER_ROLE_KEY);
        if (role === 'me' || role === 'her') {
          void registerPushTokenForRole(role);
        }
        await syncRollingNotifications();
        lastAlarmSyncDateRef.current = formatLocalDateKey(new Date());
        await registerBackgroundSyncTask();
        flushOutboxQuietly('cold_start');
      } catch {
        // Non-fatal init error; app remains usable offline
      }

      try {
        const lastResponse = await Notifications.getLastNotificationResponseAsync();
        navigateFromNotification(lastResponse);
      } catch {
        // Ignore unavailable notification response
      }
    })();

    const stopRestPoller = startWeakSignalRestPoller();

    const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        const curDate = formatLocalDateKey(new Date());
        if (curDate !== lastAlarmSyncDateRef.current) {
          lastAlarmSyncDateRef.current = curDate;
          void syncRollingNotifications().catch(() => {});
        }
        flushOutboxQuietly('app_active');
      }
    });

    const netInfoUnsub = NetInfo.addEventListener((state) => {
      if (state.isConnected !== false) {
        flushOutboxQuietly('netinfo_reconnect');
      }
    });

    const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      navigateFromNotification(response);
    });

    return () => {
      mounted = false;
      stopRestPoller();
      appStateSub.remove();
      netInfoUnsub();
      responseSub.remove();
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: COLORS.bg },
          }}
        />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
