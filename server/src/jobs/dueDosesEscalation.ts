import * as admin from 'firebase-admin';

export const EARLY_WARNING_OFFSET_MS = 5 * 60 * 1000;
export const REPEAT_2M_OFFSET_MS = 2 * 60 * 1000;
export const REPEAT_5M_OFFSET_MS = 5 * 60 * 1000;
export const GENTLE_REMINDER_OFFSET_MS = 15 * 60 * 1000;
export const ESCALATION_OFFSET_MS = 30 * 60 * 1000;
export const ESCALATION_LOOKBACK_MS = 48 * 60 * 60 * 1000;
export const BATCH_LIMIT = 500;
export const FCM_MULTICAST_LIMIT = 500;

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export type DoseStatus = 'scheduled' | 'due' | 'taken' | 'snoozed' | 'unconfirmed' | 'missed';

export interface DoseLogData {
  status: DoseStatus;
  patientId: string;
  medicationName: string;
  dosage: string;
  scheduledTime: admin.firestore.Timestamp | Date | { seconds: number; nanoseconds?: number };
  snoozeCount: number;
  snoozeUntil?: admin.firestore.Timestamp | Date | { seconds: number; nanoseconds?: number } | null;
  escalationAlertSent: boolean;
  followUpSent: boolean;
  earlyWarningSent?: boolean;
  followUp2mSent?: boolean;
  followUp5mSent?: boolean;
  takenAt?: admin.firestore.Timestamp | Date | { seconds: number; nanoseconds?: number } | null;
}

export interface FCMSendResult {
  doseId: string;
  type: 'early_warning' | 'initial' | 'repeat_2m' | 'repeat_5m' | 'gentle' | 'escalation';
  success: boolean;
  error?: string;
}

export interface ProcessDueDosesResult {
  escalatedIds: string[];
  gentleReminderIds: string[];
  initialReminderIds: string[];
  fcmResults: FCMSendResult[];
}

function toMillis(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime();
  }
  if (typeof value === 'object') {
    const maybeTimestamp = value as {
      toMillis?: unknown;
      seconds?: unknown;
      nanoseconds?: unknown;
    };
    if (typeof maybeTimestamp.toMillis === 'function') {
      const ms = (maybeTimestamp as { toMillis: () => number }).toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof maybeTimestamp.seconds === 'number') {
      const nanos = typeof maybeTimestamp.nanoseconds === 'number' ? maybeTimestamp.nanoseconds : 0;
      return Math.floor(maybeTimestamp.seconds * 1000 + nanos / 1e6);
    }
  }
  return null;
}

function addTokensForOwner(
  tokenOwners: Map<string, Set<string>>,
  uid: string,
  tokens: unknown
): void {
  if (!Array.isArray(tokens)) return;
  for (const token of tokens) {
    if (typeof token !== 'string' || token.length === 0) continue;
    let owners = tokenOwners.get(token);
    if (!owners) {
      owners = new Set<string>();
      tokenOwners.set(token, owners);
    }
    owners.add(uid);
  }
}

/**
 * Evaluates all non-terminal dose_logs at `now` and commits updates in
 * chunks <= 500, dispatching FCM notifications and cleaning stale tokens.
 */
export async function processDueDoses(
  db: admin.firestore.Firestore,
  now: Date = new Date(),
  messaging: admin.messaging.Messaging | null = null
): Promise<ProcessDueDosesResult> {
  const nowMs = now.getTime();
  const escalatedIds: string[] = [];
  const gentleReminderIds: string[] = [];
  const initialReminderIds: string[] = [];
  const fcmResults: FCMSendResult[] = [];

  const cutoffTimestamp = admin.firestore.Timestamp.fromDate(
    new Date(nowMs - ESCALATION_LOOKBACK_MS)
  );
  const doseSnap = await db
    .collection('dose_logs')
    .where('status', 'in', ['scheduled', 'due', 'snoozed', 'unconfirmed'])
    .where('scheduledTime', '>=', cutoffTimestamp)
    .get();

  const pendingUpdates: Array<{
    ref: admin.firestore.DocumentReference;
    patch: Record<string, unknown>;
  }> = [];

  for (const snap of doseSnap.docs) {
    const doseId = snap.id;
    const data = snap.data() as DoseLogData;
    const scheduledMs = toMillis(data.scheduledTime);
    if (scheduledMs === null) {
      continue;
    }

    const earlyWarningMs = scheduledMs - EARLY_WARNING_OFFSET_MS;
    if (nowMs < scheduledMs) {
      if (
        data.status === 'scheduled' &&
        nowMs >= earlyWarningMs &&
        !data.earlyWarningSent
      ) {
        const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'early_warning');
        fcmResults.push({ doseId, type: 'early_warning', ...fcmResult });
        pendingUpdates.push({
          ref: snap.ref,
          patch: {
            earlyWarningSent: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
        });
      }
      continue;
    }

    const repeat2mMs = scheduledMs + REPEAT_2M_OFFSET_MS;
    const repeat5mMs = scheduledMs + REPEAT_5M_OFFSET_MS;
    const gentleMs = scheduledMs + GENTLE_REMINDER_OFFSET_MS;
    const escalationMs = scheduledMs + ESCALATION_OFFSET_MS;

    // 1. T+30m escalation ceiling overrides scheduled, due, and active snoozed doses
    if (nowMs >= escalationMs) {
      if (data.status !== 'unconfirmed' || !data.escalationAlertSent) {
        const patch: Record<string, unknown> = {
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (data.status !== 'unconfirmed') {
          patch.status = 'unconfirmed';
          patch.snoozeUntil = null;
        }
        if (!data.escalationAlertSent) {
          patch.escalationAlertSent = true;
          patch.escalatedAt = admin.firestore.FieldValue.serverTimestamp();
          escalatedIds.push(doseId);

          const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'escalation');
          fcmResults.push({ doseId, type: 'escalation', ...fcmResult });
        }
        pendingUpdates.push({ ref: snap.ref, patch });
      }
      continue;
    }

    // 2. Initial transition: scheduled -> due (also handles missed T+15m tick)
    if (data.status === 'scheduled') {
      const patch: Record<string, unknown> = {
        status: 'due',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (nowMs >= gentleMs && !data.followUpSent) {
        patch.followUpSent = true;
        gentleReminderIds.push(doseId);
        const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'gentle');
        fcmResults.push({ doseId, type: 'gentle', ...fcmResult });
      } else {
        initialReminderIds.push(doseId);
        const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'initial');
        fcmResults.push({ doseId, type: 'initial', ...fcmResult });
      }
      pendingUpdates.push({ ref: snap.ref, patch });
      continue;
    }

    // 3. Snoozed doses before T+30m: suppress while active, revert to due on expiry
    if (data.status === 'snoozed') {
      const snoozeUntilMs = toMillis(data.snoozeUntil);
      if (snoozeUntilMs === null || nowMs < snoozeUntilMs) {
        continue;
      }

      const patch: Record<string, unknown> = {
        status: 'due',
        snoozeUntil: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      if (nowMs >= gentleMs && !data.followUpSent) {
        patch.followUpSent = true;
        gentleReminderIds.push(doseId);
        const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'gentle');
        fcmResults.push({ doseId, type: 'gentle', ...fcmResult });
      } else {
        initialReminderIds.push(doseId);
        const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'initial');
        fcmResults.push({ doseId, type: 'initial', ...fcmResult });
      }
      pendingUpdates.push({ ref: snap.ref, patch });
      continue;
    }

    // 4. Due doses: T+2m / T+5m repeats and T+15m gentle reminder
    if (data.status === 'due' && nowMs >= gentleMs && !data.followUpSent) {
      const patch: Record<string, unknown> = {
        followUpSent: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      gentleReminderIds.push(doseId);
      const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'gentle');
      fcmResults.push({ doseId, type: 'gentle', ...fcmResult });
      pendingUpdates.push({ ref: snap.ref, patch });
    } else if (data.status === 'due' && nowMs >= repeat5mMs && !data.followUp5mSent) {
      const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'repeat_5m');
      fcmResults.push({ doseId, type: 'repeat_5m', ...fcmResult });
      pendingUpdates.push({
        ref: snap.ref,
        patch: {
          followUp5mSent: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
      });
    } else if (data.status === 'due' && nowMs >= repeat2mMs && !data.followUp2mSent) {
      const fcmResult = await sendFCMAlert(db, messaging, doseId, data, 'repeat_2m');
      fcmResults.push({ doseId, type: 'repeat_2m', ...fcmResult });
      pendingUpdates.push({
        ref: snap.ref,
        patch: {
          followUp2mSent: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
      });
    }
  }

  for (let i = 0; i < pendingUpdates.length; i += BATCH_LIMIT) {
    const chunk = pendingUpdates.slice(i, i + BATCH_LIMIT);
    const batch = db.batch();
    for (const { ref, patch } of chunk) {
      batch.update(ref, patch);
    }
    await batch.commit();
  }

  return {
    escalatedIds,
    gentleReminderIds,
    initialReminderIds,
    fcmResults,
  };
}

/**
 * Looks up patient (and caregiver on escalation) FCM tokens, dispatches multicast push,
 * and cleans up unregistered/invalid tokens from users/{uid}.fcmTokens.
 */
async function sendFCMAlert(
  db: admin.firestore.Firestore,
  messaging: admin.messaging.Messaging | null,
  doseId: string,
  dose: DoseLogData,
  type: 'early_warning' | 'initial' | 'repeat_2m' | 'repeat_5m' | 'gentle' | 'escalation'
): Promise<{ success: boolean; error?: string }> {
  try {
    const tokenOwners = new Map<string, Set<string>>();

    const collectTokensForUid = async (uid: string): Promise<boolean> => {
      const userDoc = db.collection('users').doc(uid);
      const userSnap = await userDoc.get();
      if (userSnap.exists) {
        const userData = userSnap.data() as { fcmTokens?: unknown };
        addTokensForOwner(tokenOwners, uid, userData?.fcmTokens);
      }
      try {
        const privateSnap = await userDoc.collection('private').doc('push_tokens').get();
        if (privateSnap.exists) {
          const privateData = privateSnap.data() as { fcmTokens?: unknown };
          addTokensForOwner(tokenOwners, uid, privateData?.fcmTokens);
        }
      } catch {
        // Mock DBs in unit/boundary tests may not implement subcollections.
      }
      return userSnap.exists;
    };

    const patientDocExists = await collectTokensForUid(dose.patientId);

    if (type === 'escalation') {
      const circleSnap = await db.collection('care_circles').doc(dose.patientId).get();
      if (circleSnap.exists) {
        const circleData = circleSnap.data() as { caregiverIds?: unknown };
        const caregiverIds = Array.isArray(circleData?.caregiverIds)
          ? circleData.caregiverIds.filter((id: unknown): id is string => typeof id === 'string')
          : [];
        for (const cgId of caregiverIds) {
          await collectTokensForUid(cgId);
        }
      }
    }

    if (!patientDocExists && tokenOwners.size === 0) {
      return { success: false, error: 'Patient user document not found' };
    }

    const uniqueTokens = Array.from(tokenOwners.keys());
    if (uniqueTokens.length === 0) {
      return { success: false, error: 'No FCM tokens registered for patient or caregivers' };
    }

    if (!messaging) {
      return { success: false, error: 'FCM messaging not initialized' };
    }

    const titleMap: Record<
      'early_warning' | 'initial' | 'repeat_2m' | 'repeat_5m' | 'gentle' | 'escalation',
      string
    > = {
      early_warning: `⏰ Upcoming in 5 min: ${dose.medicationName}`,
      initial: `Time for ${dose.medicationName}`,
      repeat_2m: `🔔 Reminder: ${dose.medicationName} is due`,
      repeat_5m: `🔔 Please take ${dose.medicationName}`,
      gentle: `Reminder: ${dose.medicationName} is overdue`,
      escalation: `URGENT: ${dose.medicationName} not taken`,
    };
    const bodyMap: Record<
      'early_warning' | 'initial' | 'repeat_2m' | 'repeat_5m' | 'gentle' | 'escalation',
      string
    > = {
      early_warning: `${dose.dosage} is scheduled in 5 minutes.`,
      initial: `${dose.dosage} — please take now.`,
      repeat_2m: `Your ${dose.dosage} dose was due 2 minutes ago.`,
      repeat_5m: `Your ${dose.dosage} dose is waiting to be confirmed.`,
      gentle: `You haven't confirmed ${dose.dosage} yet. Please take or snooze.`,
      escalation: `${dose.dosage} has not been confirmed. Your caregiver has been notified.`,
    };

    let totalSuccessCount = 0;
    let totalFailedCount = 0;
    const badTokensByUid = new Map<string, Set<string>>();

    for (let i = 0; i < uniqueTokens.length; i += FCM_MULTICAST_LIMIT) {
      const tokenChunk = uniqueTokens.slice(i, i + FCM_MULTICAST_LIMIT);
      const message: admin.messaging.MulticastMessage = {
        tokens: tokenChunk,
        notification: {
          title: titleMap[type],
          body: bodyMap[type],
        },
        data: {
          type,
          doseId,
          notificationId: `${doseId}:${type}`,
          medicationName: dose.medicationName,
          dosage: dose.dosage,
        },
        android: {
          priority: 'high',
        },
        apns: {
          payload: {
            aps: {
              sound: 'default',
              badge: 1,
            },
          },
        },
      };

      const response = await messaging.sendEachForMulticast(message);
      totalSuccessCount += response.successCount;

      response.responses.forEach((resp: admin.messaging.SendResponse, idx: number) => {
        if (!resp.success) {
          totalFailedCount += 1;
          const errorCode = resp.error?.code;
          if (errorCode && INVALID_TOKEN_CODES.has(errorCode)) {
            const badToken = tokenChunk[idx];
            const owners = tokenOwners.get(badToken);
            if (owners) {
              for (const uid of owners) {
                let badSet = badTokensByUid.get(uid);
                if (!badSet) {
                  badSet = new Set<string>();
                  badTokensByUid.set(uid, badSet);
                }
                badSet.add(badToken);
              }
            }
          }
        }
      });
    }

    if (totalFailedCount > 0) {
      console.warn(
        `[dueDosesEscalation] FCM: ${totalFailedCount}/${uniqueTokens.length} tokens failed for dose ${doseId}`
      );
    }

    for (const [uid, badTokensSet] of badTokensByUid.entries()) {
      const badTokens = Array.from(badTokensSet);
      const userDoc = db.collection('users').doc(uid);
      try {
        await userDoc.update({
          fcmTokens: admin.firestore.FieldValue.arrayRemove(...badTokens),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } catch (cleanupErr) {
        const cleanupMsg =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        console.warn(
          `[dueDosesEscalation] Failed to clean stale FCM tokens for user ${uid}: ${cleanupMsg}`
        );
      }
      try {
        const privateRef = userDoc.collection('private').doc('push_tokens');
        const privateSnap = await privateRef.get();
        if (privateSnap.exists) {
          await privateRef.update({
            fcmTokens: admin.firestore.FieldValue.arrayRemove(...badTokens),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      } catch {
        // Mock DBs or missing private/push_tokens doc can be ignored safely.
      }
    }

    return {
      success: totalSuccessCount > 0,
      ...(totalFailedCount > 0 && totalSuccessCount === 0
        ? { error: 'All FCM token deliveries failed' }
        : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[dueDosesEscalation] FCM send failed: ${message}`);
    return { success: false, error: message };
  }
}
