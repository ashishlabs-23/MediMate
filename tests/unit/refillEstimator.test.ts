import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import { estimateRefillStatus } from '../../src/lib/refillEstimator';
import type { MedicationDocument } from '../../src/types/firestore';

describe('Phase 8: estimateRefillStatus', () => {
  const baseMed: MedicationDocument = {
    id: 'm1',
    patientId: 'p1',
    name: 'Amlodipine',
    dosage: '5 mg',
    instructions: '',
    schedule: {
      times: ['08:00', '20:00'],
      frequency: 'daily',
      startDate: '2026-01-01',
      endDate: null,
    },
    color: '#059669',
    shape: 'round',
    active: true,
    createdBy: 'p1',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };

  it('estimates remaining days and flags refill soon when at or below threshold', () => {
    const low = estimateRefillStatus({ ...baseMed, tabletsRemaining: 8, tabletsPerDose: 1 });
    expect(low?.estimatedDaysRemaining).toBe(4);
    expect(low?.needsRefill).toBe(true);

    const healthy = estimateRefillStatus({ ...baseMed, tabletsRemaining: 30, tabletsPerDose: 1 });
    expect(healthy?.estimatedDaysRemaining).toBe(15);
    expect(healthy?.needsRefill).toBe(false);
  });

  it('returns null when tabletsRemaining is not set', () => {
    expect(estimateRefillStatus(baseMed)).toBeNull();
  });
});
