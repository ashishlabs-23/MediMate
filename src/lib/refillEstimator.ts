/**
 * refillEstimator — Pure estimation of remaining medication supply days.
 * Explicitly framed as an estimate based on scheduled frequency.
 */

import type { MedicationDocument } from '../types/firestore';

export interface RefillEstimate {
  tabletsRemaining: number;
  estimatedDaysRemaining: number;
  needsRefill: boolean;
  label: string;
}

export function estimateRefillStatus(med: MedicationDocument): RefillEstimate | null {
  if (typeof med.tabletsRemaining !== 'number' || med.tabletsRemaining < 0) {
    return null;
  }

  const perDose =
    typeof med.tabletsPerDose === 'number' && med.tabletsPerDose > 0 ? med.tabletsPerDose : 1;
  const timesCount = Math.max(1, med.schedule?.times?.length ?? 1);
  const dosesPerDay =
    med.schedule?.frequency === 'specific_days' &&
    Array.isArray(med.schedule.daysOfWeek) &&
    med.schedule.daysOfWeek.length > 0
      ? (timesCount * med.schedule.daysOfWeek.length) / 7
      : timesCount;

  const dailyUsage = dosesPerDay * perDose;
  const estimatedDaysRemaining = dailyUsage > 0 ? Math.floor(med.tabletsRemaining / dailyUsage) : 0;
  const threshold =
    typeof med.refillThresholdDays === 'number' && med.refillThresholdDays > 0
      ? med.refillThresholdDays
      : 5;

  return {
    tabletsRemaining: med.tabletsRemaining,
    estimatedDaysRemaining,
    needsRefill: estimatedDaysRemaining <= threshold,
    label: `Est. ${estimatedDaysRemaining} day${estimatedDaysRemaining === 1 ? '' : 's'} left (${med.tabletsRemaining} tablets)`,
  };
}
