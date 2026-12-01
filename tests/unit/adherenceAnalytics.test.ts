import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import { computeAdherenceAnalytics } from '../../src/lib/adherenceAnalytics';
import { getMockDoseLogsForRange } from '../../src/lib/mockData';

describe('Phase 5: computeAdherenceAnalytics', () => {
  it('computes completion rate, avg delay, snooze count, streak, and per-medication breakdown', () => {
    const dates = [
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
    ];
    const doses = getMockDoseLogsForRange('patient_ramesh', dates);
    const summary = computeAdherenceAnalytics(doses, dates);

    expect(summary.totalLogged).toBe(doses.length);
    expect(summary.completionPercent).toBeGreaterThan(0);
    expect(summary.completionPercent).toBeLessThanOrEqual(100);
    expect(summary.snoozeTotal).toBe(1);
    expect(summary.avgDelayMinutes).not.toBeNull();
    expect(summary.bestPeriod).toBe('Morning');
    expect(summary.perMedication.length).toBe(3);
  });

  it('handles empty dose arrays safely', () => {
    const summary = computeAdherenceAnalytics([], ['2026-12-01']);
    expect(summary.totalLogged).toBe(0);
    expect(summary.completionPercent).toBe(0);
    expect(summary.avgDelayMinutes).toBeNull();
    expect(summary.perMedication).toEqual([]);
  });

  it('computes positive streak for consecutive 100% days', () => {
    const makeTaken = (date: string, hour: number) => {
      const sched = new Date(2026, 11, Number(date.slice(-2)), hour, 0, 0);
      return {
        id: `${date}_${hour}`,
        patientId: 'p1',
        medicationId: 'm1',
        medicationName: 'Aspirin',
        dosage: '75mg',
        instructions: '',
        color: '#0D9488',
        shape: 'round' as const,
        scheduledDate: date,
        scheduledTime: Timestamp.fromDate(sched),
        status: 'taken' as const,
        snoozeCount: 0,
        snoozedAt: null,
        snoozeUntil: null,
        takenAt: Timestamp.fromDate(new Date(sched.getTime() + 10 * 60000)),
        takenBy: 'p1',
        escalatedAt: null,
        missedAt: null,
        followUpSent: false,
        escalationAlertSent: false,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      };
    };

    const dates = ['2026-11-29', '2026-11-30', '2026-12-01'];
    const summary = computeAdherenceAnalytics(
      [makeTaken('2026-11-29', 8), makeTaken('2026-11-30', 8), makeTaken('2026-12-01', 8)],
      dates
    );

    expect(summary.streakDays).toBe(3);
    expect(summary.avgDelayMinutes).toBe(10);
    expect(summary.completionPercent).toBe(100);
  });
});
