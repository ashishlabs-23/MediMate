/**
 * medicationReconciliation — Non-clinical schedule & duplicate safety checks.
 *
 * Detects duplicate medication names, overlapping exact times, and closely
 * spaced doses (<= 30 minutes) and surfaces gentle, non-prescriptive notices.
 */

import type { MedicationDocument } from '../types/firestore';

export interface ReconciliationWarning {
  code: 'duplicate_name' | 'duplicate_time' | 'close_spacing';
  message: string;
}

function parseMinutes(hhmm: string): number | null {
  const idx = hhmm.indexOf(':');
  if (idx <= 0) return null;
  const hh = Number(hhmm.slice(0, idx));
  const mm = Number(hhmm.slice(idx + 1));
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return hh * 60 + mm;
}

function schedulesOverlapDays(
  aFreq: 'daily' | 'specific_days',
  aDays: number[] | undefined,
  bFreq: 'daily' | 'specific_days',
  bDays: number[] | undefined
): boolean {
  if (aFreq === 'daily' || bFreq === 'daily') return true;
  if (!aDays || !bDays || aDays.length === 0 || bDays.length === 0) return true;
  return aDays.some((d) => bDays.includes(d));
}

export function checkMedicationConflicts(
  candidate: {
    id?: string;
    name: string;
    times: string[];
    frequency: 'daily' | 'specific_days';
    daysOfWeek?: number[];
  },
  existingMedications: MedicationDocument[],
  proximityMinutes = 30
): ReconciliationWarning[] {
  const warnings: ReconciliationWarning[] = [];
  const seenMessages = new Set<string>();
  const cleanName = candidate.name.trim().toLowerCase();

  const activeOthers = existingMedications.filter(
    (m) => m.active && (!candidate.id || m.id !== candidate.id)
  );

  for (const existing of activeOthers) {
    if (cleanName && existing.name.trim().toLowerCase() === cleanName) {
      const msg = `Another active schedule named "${existing.name}" already exists. Please confirm you are not adding a duplicate medicine.`;
      if (!seenMessages.has(msg)) {
        seenMessages.add(msg);
        warnings.push({ code: 'duplicate_name', message: msg });
      }
    }

    if (
      !schedulesOverlapDays(
        candidate.frequency,
        candidate.daysOfWeek,
        existing.schedule.frequency,
        existing.schedule.daysOfWeek
      )
    ) {
      continue;
    }

    for (const cTime of candidate.times) {
      const cMins = parseMinutes(cTime);
      if (cMins === null) continue;

      for (const eTime of existing.schedule.times) {
        const eMins = parseMinutes(eTime);
        if (eMins === null) continue;
        const diff = Math.abs(cMins - eMins);

        if (diff === 0) {
          const msg = `Scheduled at the same time (${cTime}) as "${existing.name}". Please confirm timing with a pharmacist or family caregiver.`;
          if (!seenMessages.has(msg)) {
            seenMessages.add(msg);
            warnings.push({ code: 'duplicate_time', message: msg });
          }
        } else if (diff <= proximityMinutes) {
          const msg = `Scheduled within ${diff} minutes of "${existing.name}" (${eTime}). Please confirm spacing with a pharmacist or family caregiver.`;
          if (!seenMessages.has(msg)) {
            seenMessages.add(msg);
            warnings.push({ code: 'close_spacing', message: msg });
          }
        }
      }
    }
  }

  return warnings;
}
