/**
 * offlineQueue — Local-first idempotent action queue for offline dose confirmations/snoozes.
 */

export type OfflineActionType =
  | 'taken'
  | 'snooze'
  | 'med_create'
  | 'med_update'
  | 'med_toggle_active'
  | 'care_circle_phone';

export interface OfflineActionItem {
  actionId: string;
  userId: string;
  doseId: string;
  actionType: OfflineActionType;
  payload: Record<string, unknown>;
  createdAt: string;
  deviceId: string;
  syncStatus: 'pending' | 'synced';
}

export const OFFLINE_QUEUE_EVENT = 'medimate:offline-queue-updated';

const NON_RETRYABLE_CODES = new Set([
  'permission-denied',
  'invalid-argument',
  'not-found',
  'failed-precondition',
  'already-exists',
  'unauthenticated',
]);

const RETRYABLE_CODES = new Set([
  'unavailable',
  'deadline-exceeded',
  'aborted',
  'resource-exhausted',
]);

export function isRetryableNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code ?? '').toLowerCase();
    if (NON_RETRYABLE_CODES.has(code)) return false;
    if (RETRYABLE_CODES.has(code)) return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes('permission') || msg.includes('insufficient')) {
      return false;
    }
    if (
      msg.includes('network') ||
      msg.includes('offline') ||
      msg.includes('fetch') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }
  return false;
}

function queueKey(userId: string): string {
  return `medimate_offline_queue_${userId}`;
}

function lastSyncedKey(userId: string): string {
  return `medimate_last_synced_${userId}`;
}

function getDeviceId(): string {
  if (typeof localStorage === 'undefined') return 'device-web';
  const key = 'medimate_device_id';
  let id = localStorage.getItem(key);
  if (!id) {
    id = `dev_${Math.random().toString(36).slice(2, 10)}`;
    try {
      localStorage.setItem(key, id);
    } catch {
      // Ignore storage errors
    }
  }
  return id;
}

function emitQueueUpdate(userId: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT, { detail: { userId } }));
  }
}

export function getOfflineQueue(userId: string): OfflineActionItem[] {
  if (!userId || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(queueKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getPendingOfflineCount(userId: string): number {
  return getOfflineQueue(userId).filter((item) => item.syncStatus === 'pending').length;
}

export function getLastSyncedAt(userId: string): string | null {
  if (!userId || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(lastSyncedKey(userId));
  } catch {
    return null;
  }
}

export function markSyncedNow(userId: string): string {
  const nowIso = new Date().toISOString();
  if (userId && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(lastSyncedKey(userId), nowIso);
    } catch {
      // Ignore
    }
  }
  emitQueueUpdate(userId);
  return nowIso;
}

export function enqueueOfflineAction(input: {
  userId: string;
  doseId: string;
  actionType: OfflineActionType;
  payload: Record<string, unknown>;
}): OfflineActionItem {
  const current = getOfflineQueue(input.userId);
  // Idempotent deduplication by doseId + actionType while pending
  const existing = current.find(
    (item) =>
      item.doseId === input.doseId &&
      item.actionType === input.actionType &&
      item.syncStatus === 'pending'
  );
  if (existing) {
    return existing;
  }

  const item: OfflineActionItem = {
    actionId: `${input.doseId}_${input.actionType}_${Date.now()}`,
    userId: input.userId,
    doseId: input.doseId,
    actionType: input.actionType,
    payload: input.payload,
    createdAt: new Date().toISOString(),
    deviceId: getDeviceId(),
    syncStatus: 'pending',
  };

  const next = [...current, item];
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(queueKey(input.userId), JSON.stringify(next));
    } catch {
      // Ignore
    }
  }
  emitQueueUpdate(input.userId);
  return item;
}

export async function flushOfflineQueue(
  userId: string,
  executor: (item: OfflineActionItem) => Promise<void>
): Promise<{ synced: number; remaining: number }> {
  const current = getOfflineQueue(userId);
  const pending = current.filter((item) => item.syncStatus === 'pending');
  if (pending.length === 0) {
    return { synced: 0, remaining: 0 };
  }

  let synced = 0;
  const remainingItems: OfflineActionItem[] = [];

  for (const item of pending) {
    try {
      await executor(item);
      synced++;
    } catch {
      remainingItems.push(item);
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      if (remainingItems.length === 0) {
        localStorage.removeItem(queueKey(userId));
      } else {
        localStorage.setItem(queueKey(userId), JSON.stringify(remainingItems));
      }
      if (synced > 0) {
        localStorage.setItem(lastSyncedKey(userId), new Date().toISOString());
      }
    } catch {
      // Ignore
    }
  }

  emitQueueUpdate(userId);
  return { synced, remaining: remainingItems.length };
}
