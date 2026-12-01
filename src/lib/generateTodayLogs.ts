/**
 * generateTodayLogs — Client-side replacement for the generateDailyDoseLogs Cloud Function.
 *
 * Runs idempotently on the patient's browser when TodayView or CaregiverDashboard mounts.
 * Creates today's dose_log documents for all active medications that:
 *   - Are not already created (idempotency check via document ID)
 *   - Have started (startDate <= today)
 *   - Have not ended (endDate is null or >= today)
 *   - Are scheduled for today's day-of-week (specific_days frequency)
 *
 * Document ID format: {patientId}_{medicationId}_{YYYY-MM-DD}_{HHmm}
 * e.g. uid123_med456_2026-11-25_0800
 *
 * Uses Firebase SDK v10 modular API (Spark plan compatible — no Cloud Functions needed).
 */

import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { getUserDocument } from './firestore';
import { createOrSyncCareInvite, generateInviteCode } from './careCircleService';
import {
  todayInTimezone,
  weekdayInTimezone,
  zonedDateTimeToDate,
} from './timezone';
import type { MedicationDocument, DoseLogDocument } from '../types/firestore';

const BATCH_LIMIT = 490; // Keep below Firestore 500-write batch limit

/** Returns today's date string in the patient's IANA timezone. */
export function todayDateString(timeZone = 'Asia/Kolkata'): string {
  return todayInTimezone(timeZone);
}

export interface GenerateResult {
  created: number;
  skipped: number;
}

interface PendingDoseWrite {
  doseId: string;
  data: Omit<DoseLogDocument, 'id'>;
}

function isMedicationScheduledForDate(
  med: MedicationDocument,
  targetDate: string,
  targetDayOfWeek: number
): boolean {
  if (!med.active) return false;
  if (med.schedule.startDate > targetDate) return false;
  if (med.schedule.endDate && med.schedule.endDate < targetDate) return false;
  if (
    med.schedule.frequency === 'specific_days' &&
    (!med.schedule.daysOfWeek || !med.schedule.daysOfWeek.includes(targetDayOfWeek))
  ) {
    return false;
  }
  return true;
}

async function collectPendingWritesForMedication(
  med: MedicationDocument,
  targetDate: string,
  timeZone: string,
  targetDayOfWeek: number,
  existingDoseIds?: Set<string>
): Promise<{ pendingWrites: PendingDoseWrite[]; skipped: number }> {
  if (!isMedicationScheduledForDate(med, targetDate, targetDayOfWeek)) {
    return { pendingWrites: [], skipped: 0 };
  }

  const pendingWrites: PendingDoseWrite[] = [];
  let skipped = 0;

  for (const timeStr of med.schedule.times) {
    const colonIdx = timeStr.indexOf(':');
    if (colonIdx <= 0) continue;
    const hh = Number(timeStr.slice(0, colonIdx));
    const mm = Number(timeStr.slice(1 + colonIdx));
    if (Number.isNaN(hh) || Number.isNaN(mm)) continue;

    const timeKey = timeStr.replace(':', '');
    const doseId = `${med.patientId}_${med.id}_${targetDate}_${timeKey}`;

    // Idempotency: skip if document already exists
    if (existingDoseIds) {
      if (existingDoseIds.has(doseId)) {
        skipped++;
        continue;
      }
    } else {
      const existing = await getDoc(doc(collection(db, 'dose_logs'), doseId));
      if (existing.exists()) {
        skipped++;
        continue;
      }
    }

    const scheduledTime = zonedDateTimeToDate(targetDate, timeStr, timeZone);

    pendingWrites.push({
      doseId,
      data: {
        patientId: med.patientId,
        medicationId: med.id,
        medicationName: med.name,
        dosage: med.dosage,
        instructions: med.instructions ?? '',
        color: med.color ?? '#0D9488',
        shape: med.shape ?? 'round',
        scheduledDate: targetDate,
        scheduledTime: Timestamp.fromDate(scheduledTime),
        status: 'scheduled',
        snoozeCount: 0,
        snoozedAt: null,
        snoozeUntil: null,
        takenAt: null,
        takenBy: null,
        escalatedAt: null,
        missedAt: null,
        followUpSent: false,
        escalationAlertSent: false,
        createdAt: serverTimestamp() as Timestamp,
        updatedAt: serverTimestamp() as Timestamp,
      },
    });
  }

  return { pendingWrites, skipped };
}

async function commitPendingDoseLogs(pendingWrites: PendingDoseWrite[]): Promise<number> {
  let created = 0;
  for (let i = 0; i < pendingWrites.length; i += BATCH_LIMIT) {
    const chunk = pendingWrites.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const { doseId, data } of chunk) {
      batch.set(doc(collection(db, 'dose_logs'), doseId), data);
      created++;
    }
    await batch.commit();
  }
  return created;
}

/**
 * Idempotently generates today's dose log documents for a single medication.
 * Returns the number of newly created dose log documents.
 */
export async function generateTodayLogsForMedication(
  medication: MedicationDocument
): Promise<number> {
  if (!medication.active) return 0;

  const profile = await getUserDocument(medication.patientId).catch(() => null);
  const timeZone = profile?.timezone || 'Asia/Kolkata';
  const targetDate = todayDateString(timeZone);
  const targetDayOfWeek = weekdayInTimezone(targetDate, timeZone);

  const { pendingWrites } = await collectPendingWritesForMedication(
    medication,
    targetDate,
    timeZone,
    targetDayOfWeek
  );

  return commitPendingDoseLogs(pendingWrites);
}

/**
 * Idempotently generates today's dose log documents for the given patient.
 * Safe to call multiple times — existing documents are never overwritten.
 */
export async function generateTodayLogs(patientId: string): Promise<GenerateResult> {
  const profile = await getUserDocument(patientId).catch(() => null);
  const timeZone = profile?.timezone || 'Asia/Kolkata';
  const targetDate = todayDateString(timeZone);
  const targetDayOfWeek = weekdayInTimezone(targetDate, timeZone);

  // Check if ANY medication exists for this patient (regardless of active status)
  // so pausing all medications does not re-seed default sample medications.
  const existingAnyMedSnap = await getDocs(
    query(
      collection(db, 'medications'),
      where('patientId', '==', patientId),
      limit(1)
    )
  );

  // Never invent prescriptions for a real account. Fictional medicines are
  // appropriate only in the explicit demo store, not in a patient's Firestore
  // record where an older adult could mistake them for prescribed treatment.
  if (existingAnyMedSnap.empty) {
    // Initialize only the empty care circle needed for optional family sharing.
    const circleDoc = doc(collection(db, 'care_circles'), patientId);
    const existingCircle = await getDoc(circleDoc);
    if (!existingCircle.exists()) {
      const inviteCode = generateInviteCode();
      const patientName =
        profile?.displayName ||
        (profile?.username ? '@' + profile.username : '') ||
        (patientId === 'patient_ramesh' ? 'Ramesh Sharma' : 'Patient');
      await setDoc(circleDoc, {
        id: patientId,
        patientId,
        patientName,
        caregiverIds: [],
        members: [],
        inviteCode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => null);

      await createOrSyncCareInvite({
        code: inviteCode,
        patientId,
        patientName,
        createdBy: patientId,
        active: true,
      }).catch(() => null);
    }
  }

  // Load all active medications for this patient
  const medsSnap = await getDocs(
    query(
      collection(db, 'medications'),
      where('patientId', '==', patientId),
      where('active', '==', true)
    )
  );

  if (medsSnap.empty) {
    return { created: 0, skipped: 0 };
  }

  const medications = medsSnap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Omit<MedicationDocument, 'id'>),
  }));

  // Batch-fetch today's existing dose logs in a single query instead of sequential getDoc() calls
  const existingDoseSnap = await getDocs(
    query(
      collection(db, 'dose_logs'),
      where('patientId', '==', patientId),
      where('scheduledDate', '==', targetDate)
    )
  ).catch(() => null);
  const existingDoseIds = existingDoseSnap
    ? new Set(existingDoseSnap.docs.map((d) => d.id))
    : undefined;

  let skipped = 0;
  const pendingWrites: PendingDoseWrite[] = [];

  for (const med of medications) {
    const res = await collectPendingWritesForMedication(
      med,
      targetDate,
      timeZone,
      targetDayOfWeek,
      existingDoseIds
    );
    pendingWrites.push(...res.pendingWrites);
    skipped += res.skipped;
  }

  const created = await commitPendingDoseLogs(pendingWrites);
  return { created, skipped };
}
