/**
 * adherenceAnalytics — Pure computation of 7-day reminder completion metrics.
 * Framed strictly as reminder logging analytics (non-clinical).
 */

import type { DoseLogDocument } from '../types/firestore';

export type DayPeriod = 'Morning' | 'Afternoon' | 'Evening' | 'Bedtime';

export interface MedicationAdherenceStat {
  medicationName: string;
  total: number;
  taken: number;
  missedOrUnconfirmed: number;
  ratePercent: number;
}

export interface AdherenceAnalyticsSummary {
  totalLogged: number;
  takenCount: number;
  missedCount: number;
  unconfirmedCount: number;
  snoozeTotal: number;
  completionPercent: number;
  avgDelayMinutes: number | null;
  streakDays: number;
  bestPeriod: DayPeriod | null;
  needsAttentionPeriod: DayPeriod | null;
  perMedication: MedicationAdherenceStat[];
}

function getPeriodFromHour(hour: number): DayPeriod {
  if (hour >= 5 && hour < 12) return 'Morning';
  if (hour >= 12 && hour < 17) return 'Afternoon';
  if (hour >= 17 && hour < 20) return 'Evening';
  return 'Bedtime';
}

function toMillis(ts: unknown): number | null {
  if (!ts) return null;
  if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (ts instanceof Date) return ts.getTime();
  return null;
}

export function computeAdherenceAnalytics(
  doses: DoseLogDocument[],
  dates: string[]
): AdherenceAnalyticsSummary {
  const dateSet = new Set(dates);
  const relevant = doses.filter((d) => dateSet.has(d.scheduledDate));

  const totalLogged = relevant.length;
  const takenCount = relevant.filter((d) => d.status === 'taken').length;
  const missedCount = relevant.filter((d) => d.status === 'missed').length;
  const unconfirmedCount = relevant.filter((d) => d.status === 'unconfirmed').length;
  const snoozeTotal = relevant.reduce((sum, d) => sum + (d.snoozeCount ?? 0), 0);
  const completionPercent = totalLogged > 0 ? Math.round((takenCount / totalLogged) * 100) : 0;

  let delaySum = 0;
  let delaySamples = 0;

  const periodTotals = new Map<DayPeriod, { total: number; taken: number; issues: number }>();
  const medTotals = new Map<string, { total: number; taken: number; issues: number }>();

  for (const dose of relevant) {
    const schedMs = toMillis(dose.scheduledTime);
    const takenMs = toMillis(dose.takenAt);
    if (dose.status === 'taken' && schedMs !== null && takenMs !== null) {
      const diffMin = Math.max(0, Math.round((takenMs - schedMs) / 60000));
      delaySum += diffMin;
      delaySamples++;
    }

    const hour = schedMs !== null ? new Date(schedMs).getHours() : 8;
    const period = getPeriodFromHour(hour);
    const pStat = periodTotals.get(period) ?? { total: 0, taken: 0, issues: 0 };
    pStat.total++;
    if (dose.status === 'taken') pStat.taken++;
    if (dose.status === 'missed' || dose.status === 'unconfirmed') pStat.issues++;
    periodTotals.set(period, pStat);

    const mStat = medTotals.get(dose.medicationName) ?? { total: 0, taken: 0, issues: 0 };
    mStat.total++;
    if (dose.status === 'taken') mStat.taken++;
    if (dose.status === 'missed' || dose.status === 'unconfirmed') mStat.issues++;
    medTotals.set(dose.medicationName, mStat);
  }

  const avgDelayMinutes = delaySamples > 0 ? Math.round(delaySum / delaySamples) : null;

  let streakDays = 0;
  for (let i = dates.length - 1; i >= 0; i--) {
    const dayDoses = relevant.filter((d) => d.scheduledDate === dates[i]);
    if (dayDoses.length === 0) continue;
    const allTaken = dayDoses.every((d) => d.status === 'taken');
    if (allTaken) {
      streakDays++;
    } else if (i < dates.length - 1) {
      break;
    }
  }

  let bestPeriod: DayPeriod | null = null;
  let bestRate = -1;
  let needsAttentionPeriod: DayPeriod | null = null;
  let worstRate = 101;

  for (const [period, stat] of periodTotals.entries()) {
    if (stat.total === 0) continue;
    const rate = (stat.taken / stat.total) * 100;
    if (rate > bestRate) {
      bestRate = rate;
      bestPeriod = period;
    }
    if (stat.issues > 0 && rate < worstRate) {
      worstRate = rate;
      needsAttentionPeriod = period;
    }
  }

  const perMedication: MedicationAdherenceStat[] = Array.from(medTotals.entries())
    .map(([medicationName, stat]) => ({
      medicationName,
      total: stat.total,
      taken: stat.taken,
      missedOrUnconfirmed: stat.issues,
      ratePercent: stat.total > 0 ? Math.round((stat.taken / stat.total) * 100) : 0,
    }))
    .sort((a, b) => a.ratePercent - b.ratePercent);

  return {
    totalLogged,
    takenCount,
    missedCount,
    unconfirmedCount,
    snoozeTotal,
    completionPercent,
    avgDelayMinutes,
    streakDays,
    bestPeriod,
    needsAttentionPeriod,
    perMedication,
  };
}
