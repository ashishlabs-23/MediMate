import { describe, expect, it, beforeEach, vi } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getLastSyncedAt,
  getOfflineQueue,
  getPendingOfflineCount,
  isRetryableNetworkError,
} from '../../src/lib/offlineQueue';
import { checkMedicationConflicts } from '../../src/lib/medicationReconciliation';
import type { MedicationDocument } from '../../src/types/firestore';

describe('Phase 3: offlineQueue', () => {
  const uid = 'patient_offline_1';

  beforeEach(() => {
    localStorage.clear();
  });

  it('enqueues actions idempotently and flushes them on reconnect', async () => {
    const first = enqueueOfflineAction({
      userId: uid,
      doseId: 'dose_1',
      actionType: 'taken',
      payload: { status: 'taken' },
    });
    const duplicate = enqueueOfflineAction({
      userId: uid,
      doseId: 'dose_1',
      actionType: 'taken',
      payload: { status: 'taken' },
    });

    expect(duplicate.actionId).toBe(first.actionId);
    expect(getPendingOfflineCount(uid)).toBe(1);
    expect(getOfflineQueue(uid)).toHaveLength(1);

    const executor = vi.fn().mockResolvedValue(undefined);
    const result = await flushOfflineQueue(uid, executor);

    expect(result).toEqual({ synced: 1, remaining: 0 });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(getPendingOfflineCount(uid)).toBe(0);
    expect(getLastSyncedAt(uid)).not.toBeNull();
  });

  it('retains failed items in the queue when executor rejects', async () => {
    enqueueOfflineAction({
      userId: uid,
      doseId: 'dose_fail',
      actionType: 'snooze',
      payload: { status: 'snoozed' },
    });

    const result = await flushOfflineQueue(uid, async () => {
      throw new Error('still offline');
    });

    expect(result).toEqual({ synced: 0, remaining: 1 });
    expect(getPendingOfflineCount(uid)).toBe(1);
  });
});

describe('Phase 4: checkMedicationConflicts', () => {
  const existing: MedicationDocument[] = [
    {
      id: 'med_1',
      patientId: 'p1',
      name: 'Metformin',
      dosage: '500mg',
      instructions: 'After breakfast',
      schedule: {
        times: ['08:00', '20:00'],
        frequency: 'daily',
        startDate: '2026-01-01',
        endDate: null,
      },
      color: '#0D9488',
      shape: 'round',
      active: true,
      createdBy: 'p1',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    },
    {
      id: 'med_2',
      patientId: 'p1',
      name: 'Vitamin D',
      dosage: '1000 IU',
      instructions: '',
      schedule: {
        times: ['14:00'],
        frequency: 'specific_days',
        daysOfWeek: [0],
        startDate: '2026-01-01',
        endDate: null,
      },
      color: '#2563EB',
      shape: 'capsule',
      active: true,
      createdBy: 'p1',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    },
  ];

  it('detects duplicate name, exact time overlap, and close spacing', () => {
    const warnings = checkMedicationConflicts(
      {
        name: 'metformin',
        times: ['08:00', '20:20'],
        frequency: 'daily',
      },
      existing
    );

    expect(warnings.some((w) => w.code === 'duplicate_name')).toBe(true);
    expect(warnings.some((w) => w.code === 'duplicate_time')).toBe(true);
    expect(warnings.some((w) => w.code === 'close_spacing')).toBe(true);
  });

  it('does not warn for non-overlapping specific weekdays', () => {
    const warnings = checkMedicationConflicts(
      {
        name: 'Calcium',
        times: ['14:00'],
        frequency: 'specific_days',
        daysOfWeek: [1, 3, 5],
      },
      existing
    );

    expect(warnings).toHaveLength(0);
  });
});

describe('Caregiver offlineQueue actions', () => {
  const cgUid = 'caregiver_offline_1';

  beforeEach(() => {
    localStorage.clear();
  });

  it('queues and flushes med_update and med_toggle_active actions', async () => {
    enqueueOfflineAction({
      userId: cgUid,
      doseId: 'med_101',
      actionType: 'med_update',
      payload: { updates: { dosage: '500mg' } },
    });
    enqueueOfflineAction({
      userId: cgUid,
      doseId: 'med_102',
      actionType: 'med_toggle_active',
      payload: { nextActive: false },
    });

    expect(getPendingOfflineCount(cgUid)).toBe(2);

    const processed: string[] = [];
    const result = await flushOfflineQueue(cgUid, async (item) => {
      processed.push(`${item.actionType}:${item.doseId}`);
    });

    expect(result).toEqual({ synced: 2, remaining: 0 });
    expect(processed).toEqual(['med_update:med_101', 'med_toggle_active:med_102']);
    expect(getPendingOfflineCount(cgUid)).toBe(0);
  });

  it('queues and flushes med_create and care_circle_phone actions', async () => {
    enqueueOfflineAction({
      userId: cgUid,
      doseId: 'offline_med_1',
      actionType: 'med_create',
      payload: { name: 'Eye Drops', dosage: '2 drops' },
    });
    enqueueOfflineAction({
      userId: cgUid,
      doseId: 'patient_ramesh',
      actionType: 'care_circle_phone',
      payload: { patientId: 'patient_ramesh', caregiverPhone: '+91 98765 43210' },
    });

    expect(getPendingOfflineCount(cgUid)).toBe(2);

    const processed: string[] = [];
    const result = await flushOfflineQueue(cgUid, async (item) => {
      processed.push(`${item.actionType}:${item.doseId}`);
    });

    expect(result).toEqual({ synced: 2, remaining: 0 });
    expect(processed).toEqual(['med_create:offline_med_1', 'care_circle_phone:patient_ramesh']);
    expect(getPendingOfflineCount(cgUid)).toBe(0);
  });

  it('treats permission-denied and validation errors as non-retryable', () => {
    expect(isRetryableNetworkError({ code: 'permission-denied' })).toBe(false);
    expect(isRetryableNetworkError({ code: 'invalid-argument' })).toBe(false);
    expect(isRetryableNetworkError({ code: 'unavailable' })).toBe(true);
  });
});
