import { describe, expect, it, beforeEach } from 'vitest';
import {
  DEFAULT_ESCALATION_POLICY,
  evaluateEscalationTier,
  getEscalationPolicy,
  isWithinQuietHours,
  saveEscalationPolicy,
} from '../../src/lib/escalationPolicy';

describe('Phase 6: escalationPolicy & quiet hours', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('detects overnight quiet hours accurately', () => {
    const policy = {
      ...DEFAULT_ESCALATION_POLICY,
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
    };

    expect(isWithinQuietHours(new Date(2026, 11, 1, 23, 30), policy)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 1, 6, 15), policy)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 1, 10, 0), policy)).toBe(false);
  });

  it('evaluates escalation tiers and suppresses when acknowledged or in quiet hours', () => {
    const sched = new Date(2026, 11, 1, 8, 0, 0);
    const policy = { ...DEFAULT_ESCALATION_POLICY };

    expect(
      evaluateEscalationTier({
        scheduledTime: sched,
        now: new Date(2026, 11, 1, 8, 16, 0),
        status: 'due',
        policy,
      })
    ).toBe('gentle_patient');

    expect(
      evaluateEscalationTier({
        scheduledTime: sched,
        now: new Date(2026, 11, 1, 8, 35, 0),
        status: 'unconfirmed',
        policy,
      })
    ).toBe('caregiver_alert');

    expect(
      evaluateEscalationTier({
        scheduledTime: sched,
        now: new Date(2026, 11, 1, 9, 5, 0),
        status: 'unconfirmed',
        policy,
      })
    ).toBe('primary_escalation');

    expect(
      evaluateEscalationTier({
        scheduledTime: sched,
        now: new Date(2026, 11, 1, 9, 5, 0),
        status: 'unconfirmed',
        policy,
        acknowledged: true,
      })
    ).toBe('none');
  });

  it('persists and loads escalation policy per user', () => {
    const custom = {
      ...DEFAULT_ESCALATION_POLICY,
      quietHoursEnabled: true,
      quietHoursStart: '21:30',
    };
    saveEscalationPolicy('patient_ramesh', custom);
    expect(getEscalationPolicy('patient_ramesh')).toEqual(custom);
  });
});
