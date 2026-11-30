/**
 * demoStore.ts — Unified reactive storage for Demo Mode (Ramesh & Priya).
 * Ensures medications added by Caregiver Priya are immediately visible and actionable
 * in Older Adult Ramesh's Today view (and vice versa), with cross-tab and cross-view sync.
 */

import { Timestamp } from 'firebase/firestore';
import type { DoseLogDocument, MedicationDocument } from '../types/firestore';
import { getMockDoses, getMockMedications } from './mockData';

const DEMO_MEDS_KEY = 'medimate_demo_medications_patient_ramesh';
const DEMO_DOSES_KEY_PREFIX = 'medimate_demo_dose_logs_patient_ramesh_';
export const DEMO_SYNC_EVENT = 'medimate_demo_sync';

export function getDemoMedications(patientId = 'patient_ramesh'): MedicationDocument[] {
  if (typeof localStorage === 'undefined') {
    return getMockMedications(patientId);
  }
  try {
    const raw = localStorage.getItem(DEMO_MEDS_KEY);
    if (!raw) {
      const seeded = getMockMedications(patientId);
      localStorage.setItem(DEMO_MEDS_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw) as (Omit<MedicationDocument, 'createdAt' | 'updatedAt'> & {
      createdAt?: { seconds: number; nanoseconds: number };
      updatedAt?: { seconds: number; nanoseconds: number };
    })[];
    return parsed.map((m) => ({
      ...m,
      createdAt: m.createdAt ? new Timestamp(m.createdAt.seconds, m.createdAt.nanoseconds) : Timestamp.now(),
      updatedAt: m.updatedAt ? new Timestamp(m.updatedAt.seconds, m.updatedAt.nanoseconds) : Timestamp.now(),
    }));
  } catch {
    return getMockMedications(patientId);
  }
}

export function saveDemoMedication(
  newMed: Omit<MedicationDocument, 'id' | 'createdAt' | 'updatedAt'>,
  date: string
): MedicationDocument {
  const currentMeds = getDemoMedications(newMed.patientId || 'patient_ramesh');
  const now = Timestamp.now();
  const id = `demo_med_${Date.now()}`;
  const created: MedicationDocument = {
    ...newMed,
    id,
    patientId: 'patient_ramesh',
    createdAt: now,
    updatedAt: now,
  };

  const updatedMeds = [created, ...currentMeds.filter((m) => m.id !== id)];
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DEMO_MEDS_KEY, JSON.stringify(updatedMeds));
    } catch {
      // Ignore quota errors in constrained environments
    }
  }

  // Automatically generate doses for today for this new medication
  generateDemoDosesForMedication(created, date);

  notifyDemoSync();
  return created;
}

export function toggleDemoMedicationActive(medicationId: string, active: boolean): void {
  const meds = getDemoMedications();
  const updated = meds.map((m) =>
    m.id === medicationId ? { ...m, active, updatedAt: Timestamp.now() } : m
  );
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DEMO_MEDS_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  }
  notifyDemoSync();
}

export function updateDemoMedication(
  medicationId: string,
  patch: Partial<MedicationDocument>
): void {
  const meds = getDemoMedications();
  const updated = meds.map((m) =>
    m.id === medicationId ? { ...m, ...patch, updatedAt: Timestamp.now() } : m
  );
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DEMO_MEDS_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  }
  notifyDemoSync();
}

export function getDemoDoseLogs(date: string, isCaregiver = false): DoseLogDocument[] {
  const key = `${DEMO_DOSES_KEY_PREFIX}${date}`;
  let doses: DoseLogDocument[] = [];
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        doses = parsed.map((d: any) => ({
          ...d,
          scheduledTime: d.scheduledTime
            ? new Timestamp(d.scheduledTime.seconds, d.scheduledTime.nanoseconds)
            : Timestamp.now(),
          takenAt: d.takenAt
            ? new Timestamp(d.takenAt.seconds, d.takenAt.nanoseconds)
            : null,
          snoozedAt: d.snoozedAt
            ? new Timestamp(d.snoozedAt.seconds, d.snoozedAt.nanoseconds)
            : null,
          snoozeUntil: d.snoozeUntil
            ? new Timestamp(d.snoozeUntil.seconds, d.snoozeUntil.nanoseconds)
            : null,
          createdAt: d.createdAt
            ? new Timestamp(d.createdAt.seconds, d.createdAt.nanoseconds)
            : Timestamp.now(),
          updatedAt: d.updatedAt
            ? new Timestamp(d.updatedAt.seconds, d.updatedAt.nanoseconds)
            : Timestamp.now(),
        }));
      }
    } catch {
      doses = [];
    }
  }

  // If no doses stored yet for this date, seed with default mock doses
  if (doses.length === 0) {
    return getMockDoses(date, isCaregiver);
  }

  return doses.sort((a, b) => a.scheduledTime.toMillis() - b.scheduledTime.toMillis());
}

export function updateDemoDoseLog(
  date: string,
  doseId: string,
  patch: Partial<DoseLogDocument>
): void {
  const doses = getDemoDoseLogs(date, false);
  const updated = doses.map((d) =>
    d.id === doseId ? { ...d, ...patch, updatedAt: Timestamp.now() } : d
  );
  const key = `${DEMO_DOSES_KEY_PREFIX}${date}`;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  }
  notifyDemoSync();
}

function generateDemoDosesForMedication(med: MedicationDocument, date: string): void {
  const key = `${DEMO_DOSES_KEY_PREFIX}${date}`;
  const currentDoses = getDemoDoseLogs(date, false);
  const [y, m, d] = date.split('-').map(Number);
  const times = med.schedule?.times ?? ['08:00'];
  const newDoses: DoseLogDocument[] = [];

  for (const time of times) {
    const doseId = `dose_${med.id}_${date}_${time.replace(':', '')}`;
    if (currentDoses.some((d) => d.id === doseId)) continue;
    const [hour, minute] = time.split(':').map(Number);
    const scheduledDate = new Date(y, m - 1, d, hour, minute, 0);

    newDoses.push({
      id: doseId,
      patientId: 'patient_ramesh',
      medicationId: med.id,
      medicationName: med.name,
      dosage: med.dosage,
      instructions: med.instructions,
      color: med.color,
      shape: med.shape,
      scheduledDate: date,
      scheduledTime: Timestamp.fromDate(scheduledDate),
      status: 'due',
      snoozeCount: 0,
      snoozedAt: null,
      snoozeUntil: null,
      takenAt: null,
      takenBy: null,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
  }

  if (newDoses.length > 0) {
    const allDoses = [...currentDoses, ...newDoses].sort(
      (a, b) => a.scheduledTime.toMillis() - b.scheduledTime.toMillis()
    );
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(key, JSON.stringify(allDoses));
      } catch {
        // Ignore
      }
    }
  }
}

function notifyDemoSync(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DEMO_SYNC_EVENT));
  }
}
