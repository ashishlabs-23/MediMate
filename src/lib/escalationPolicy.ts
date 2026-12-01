/**
 * escalationPolicy — Configurable multi-tier reminder escalation & quiet-hours logic.
 */

import type { DoseStatus } from '../types/dose';

export interface EscalationPolicy {
  gentleReminderMinutes: number;
  caregiverAlertMinutes: number;
  primaryEscalationMinutes: number;
  quietHoursEnabled: boolean;
  quietHoursStart: string; // HH:mm
  quietHoursEnd: string;   // HH:mm
}

export const DEFAULT_ESCALATION_POLICY: EscalationPolicy = {
  gentleReminderMinutes: 15,
  caregiverAlertMinutes: 30,
  primaryEscalationMinutes: 60,
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
};

export type EscalationTier =
  | 'none'
  | 'gentle_patient'
  | 'caregiver_alert'
  | 'primary_escalation';

function parseMinutesOfDay(hhmm: string): number | null {
  const idx = hhmm.indexOf(':');
  if (idx <= 0) return null;
  const hh = Number(hhmm.slice(0, idx));
  const mm = Number(hhmm.slice(idx + 1));
  if (Number.isNaN(hh) || Number.isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

export function isWithinQuietHours(
  now: Date,
  policy: EscalationPolicy,
  timeZone?: string
): boolean {
  if (!policy.quietHoursEnabled) return false;
  const startMins = parseMinutesOfDay(policy.quietHoursStart);
  const endMins = parseMinutesOfDay(policy.quietHoursEnd);
  if (startMins === null || endMins === null || startMins === endMins) return false;

  let currentMins = now.getHours() * 60 + now.getMinutes();
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const hh = Number(parts.find((p) => p.type === 'hour')?.value);
      const mm = Number(parts.find((p) => p.type === 'minute')?.value);
      if (!Number.isNaN(hh) && !Number.isNaN(mm)) {
        currentMins = hh * 60 + mm;
      }
    } catch {
      // Fallback to local time
    }
  }

  if (startMins < endMins) {
    return currentMins >= startMins && currentMins < endMins;
  }
  // Overnight quiet hours (e.g., 22:00 -> 07:00)
  return currentMins >= startMins || currentMins < endMins;
}

export function evaluateEscalationTier(input: {
  scheduledTime: Date;
  now: Date;
  status: DoseStatus;
  policy: EscalationPolicy;
  acknowledged?: boolean;
  highPriority?: boolean;
  timeZone?: string;
}): EscalationTier {
  if (input.status === 'taken' || input.status === 'missed' || input.acknowledged) {
    return 'none';
  }
  if (!input.highPriority && isWithinQuietHours(input.now, input.policy, input.timeZone)) {
    return 'none';
  }

  const elapsedMinutes = Math.floor(
    (input.now.getTime() - input.scheduledTime.getTime()) / 60000
  );
  if (elapsedMinutes >= input.policy.primaryEscalationMinutes) {
    return 'primary_escalation';
  }
  if (elapsedMinutes >= input.policy.caregiverAlertMinutes) {
    return 'caregiver_alert';
  }
  if (elapsedMinutes >= input.policy.gentleReminderMinutes) {
    return 'gentle_patient';
  }
  return 'none';
}

function policyStorageKey(uid: string): string {
  return `medimate_escalation_policy_${uid}`;
}

export function getEscalationPolicy(uid?: string): EscalationPolicy {
  if (!uid || typeof localStorage === 'undefined') {
    return { ...DEFAULT_ESCALATION_POLICY };
  }
  try {
    const raw = localStorage.getItem(policyStorageKey(uid));
    if (!raw) return { ...DEFAULT_ESCALATION_POLICY };
    const parsed = JSON.parse(raw) as Partial<EscalationPolicy>;
    return {
      ...DEFAULT_ESCALATION_POLICY,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_ESCALATION_POLICY };
  }
}

export function saveEscalationPolicy(uid: string, policy: EscalationPolicy): void {
  if (!uid || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(policyStorageKey(uid), JSON.stringify(policy));
  } catch {
    // Ignore storage errors
  }
}
