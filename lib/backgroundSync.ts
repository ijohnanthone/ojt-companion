import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { syncRollingNotifications } from './notificationScheduler';
import { flushOutbox } from './outboxSync';

export const OJT_BACKGROUND_SYNC_TASK = 'ojt-companion-background-sync';

/**
 * Defined at module top-level so Android WorkManager can invoke it cleanly
 * when the app is backgrounded or woken up on connectivity.
 */
if (!TaskManager.isTaskDefined(OJT_BACKGROUND_SYNC_TASK)) {
  TaskManager.defineTask(OJT_BACKGROUND_SYNC_TASK, async () => {
    try {
      await flushOutbox({ reason: 'background_task' });
      await syncRollingNotifications();
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

export async function registerBackgroundSyncTask(): Promise<boolean> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      return false;
    }
    const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(
      OJT_BACKGROUND_SYNC_TASK
    );
    if (!alreadyRegistered) {
      await BackgroundTask.registerTaskAsync(OJT_BACKGROUND_SYNC_TASK, {
        minimumInterval: 15,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export async function unregisterBackgroundSyncTask(): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(
      OJT_BACKGROUND_SYNC_TASK
    );
    if (registered) {
      await BackgroundTask.unregisterTaskAsync(OJT_BACKGROUND_SYNC_TASK);
    }
  } catch {
    // Non-fatal cleanup
  }
}
