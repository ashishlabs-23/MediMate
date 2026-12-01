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

/**
 * Clears demo store keys from localStorage so real authenticated sessions
 * never accidentally pick up or leak demo medications.
 */
export function clearDemoSessionStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(DEMO_MEDS_KEY);
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith(DEMO_DOSES_KEY_PREFIX) || key.startsWith('medimate_demo_'))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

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

export function toggleDemoMedicationActive(
  medicationId: string,
  active: boolean,
  currentDate?: string
): void {
  const meds = getDemoMedications();
  const targetMed = meds.find((m) => m.id === medicationId);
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

  // Synchronize today's dose logs for this paused/resumed medication
  const date = currentDate || new Date().toISOString().slice(0, 10);
  if (!active) {
    // If paused, remove untaken doses for this medication from today's active schedule
    const doses = getDemoDoseLogs(date, false);
    const filtered = doses.filter((d) => {
      const isMatch =
        d.medicationId === medicationId ||
        d.medicationId.endsWith(medicationId) ||
        medicationId.endsWith(d.medicationId) ||
        (targetMed && d.medicationName.toLowerCase() === targetMed.name.toLowerCase());
      return !isMatch || d.status === 'taken';
    });
    const key = `${DEMO_DOSES_KEY_PREFIX}${date}`;
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(key, JSON.stringify(filtered));
      } catch {
        // Ignore
      }
    }
  } else if (targetMed) {
    // If resumed, re-generate today's doses for this medication
    generateDemoDosesForMedication({ ...targetMed, active: true }, date);
  }

  notifyDemoSync();
}

export function updateDemoMedication(
  medicationId: string,
  patch: Partial<MedicationDocument>,
  currentDate?: string
): void {
  const meds = getDemoMedications();
  const targetMed = meds.find((m) => m.id === medicationId);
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

  // Find all dates stored in localStorage (and include current/today date)
  const targetDates = new Set<string>();
  if (currentDate) targetDates.add(currentDate);
  const todayStr = new Date().toISOString().slice(0, 10);
  targetDates.add(todayStr);

  if (typeof localStorage !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(DEMO_DOSES_KEY_PREFIX)) {
          const datePart = key.replace(DEMO_DOSES_KEY_PREFIX, '');
          if (datePart) targetDates.add(datePart);
        }
      }
    } catch {
      // Ignore
    }
  }

  const effectiveMedName = patch.name ?? targetMed?.name ?? '';
  const effectiveDosage = patch.dosage ?? targetMed?.dosage ?? '';
  const effectiveInstructions = patch.instructions ?? targetMed?.instructions ?? '';
  const effectiveColor = patch.color ?? targetMed?.color ?? '#0D9488';
  const effectiveShape = patch.shape ?? targetMed?.shape ?? 'round';
  const newTimes = patch.schedule?.times;

  for (const date of targetDates) {
    const key = `${DEMO_DOSES_KEY_PREFIX}${date}`;
    const doses = getDemoDoseLogs(date, false);
    const [y, m, d] = date.split('-').map(Number);

    const isMatch = (dose: DoseLogDocument) =>
      dose.medicationId === medicationId ||
      dose.medicationId.endsWith(medicationId) ||
      medicationId.endsWith(dose.medicationId) ||
      (Boolean(targetMed?.name) && dose.medicationName.trim().toLowerCase() === targetMed!.name.trim().toLowerCase()) ||
      (Boolean(effectiveMedName) && dose.medicationName.trim().toLowerCase() === effectiveMedName.trim().toLowerCase()) ||
      (Boolean(patch.name) && dose.medicationName.trim().toLowerCase() === patch.name!.trim().toLowerCase());

    const matchingDoses = doses.filter(isMatch);
    if (matchingDoses.length === 0 && !newTimes) continue;

    const nonMatchingDoses = doses.filter((dose) => !isMatch(dose));
    const takenDoses = matchingDoses.filter((dose) => dose.status === 'taken');

    // Update metadata on existing taken doses (preserve historical taken records)
    const updatedTakenDoses = takenDoses.map((dose) => ({
      ...dose,
      medicationName: effectiveMedName || dose.medicationName,
      dosage: effectiveDosage || dose.dosage,
      instructions: effectiveInstructions ?? dose.instructions,
      color: effectiveColor || dose.color,
      shape: effectiveShape || dose.shape,
      updatedAt: Timestamp.now(),
    }));

    let updatedUntakenDoses: DoseLogDocument[] = [];

    if (newTimes && Array.isArray(newTimes)) {
      // Reconcile times: generate doses for the updated schedule times
      for (const time of newTimes) {
        const timeKey = time.replace(':', '');
        // Check if there is already a taken dose matching this scheduled time
        const alreadyTaken = updatedTakenDoses.some((td) => {
          const dateObj = td.scheduledTime.toDate();
          const hh = String(dateObj.getHours()).padStart(2, '0');
          const mm = String(dateObj.getMinutes()).padStart(2, '0');
          return `${hh}:${mm}` === time || `${hh}${mm}` === timeKey || td.id.endsWith(timeKey);
        });

        if (!alreadyTaken) {
          const [hour, minute] = time.split(':').map(Number);
          const scheduledDateTime = new Date(y, m - 1, d, hour, minute, 0);
          const now = new Date();
          const isToday = date === todayStr;
          const isPast = isToday && scheduledDateTime.getTime() <= now.getTime();

          const doseId = `dose_${medicationId}_${date}_${timeKey}`;
          updatedUntakenDoses.push({
            id: doseId,
            patientId: 'patient_ramesh',
            medicationId,
            medicationName: effectiveMedName,
            dosage: effectiveDosage,
            instructions: effectiveInstructions,
            color: effectiveColor,
            shape: effectiveShape,
            scheduledDate: date,
            scheduledTime: Timestamp.fromDate(scheduledDateTime),
            status: isPast ? 'due' : 'scheduled',
            snoozeCount: 0,
            snoozedAt: null,
            snoozeUntil: null,
            takenAt: null,
            takenBy: null,
            followUpSent: false,
            escalationAlertSent: false,
            createdAt: Timestamp.now(),
            updatedAt: Timestamp.now(),
          });
        }
      }
    } else {
      // If times were not changed, simply update metadata on existing untaken doses
      const untakenDoses = matchingDoses.filter((dose) => dose.status !== 'taken');
      updatedUntakenDoses = untakenDoses.map((dose) => ({
        ...dose,
        medicationName: effectiveMedName || dose.medicationName,
        dosage: effectiveDosage || dose.dosage,
        instructions: effectiveInstructions ?? dose.instructions,
        color: effectiveColor || dose.color || '#0D9488',
        shape: effectiveShape || dose.shape,
        updatedAt: Timestamp.now(),
      }));
    }

    const allDoses = [...nonMatchingDoses, ...updatedTakenDoses, ...updatedUntakenDoses].sort(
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
      followUpSent: false,
      escalationAlertSent: false,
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
