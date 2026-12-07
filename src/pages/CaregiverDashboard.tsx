/**
 * CaregiverDashboard — Real-time dose monitoring, prescription management, 7-day history, and care circle.
 *
 * DESIGN.md Section 6:
 *   - Care Circle Header & Patient Switcher [Monitoring: Ramesh Sharma ▼]
 *   - Persistent Escalation Alert Banner (role="alert", aria-live="assertive")
 *   - 4 Compliance Summary Badges (Scheduled, Confirmed, Pending, Unconfirmed)
 *   - Real-Time Dose Timeline (Firestore onSnapshot live stream) with PillMarker
 *   - Prescriptions management (+ Add Medication, Edit, Pause/Resume soft-delete)
 *   - 7-Day Record Completion (AdherenceHistory)
 *   - Care Circle management and member status
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { CheckCircle2, PauseCircle, Pencil, PlayCircle, Plus } from 'lucide-react';
import { useModalDialog } from '../hooks/useModalDialog';
import {
  createMedication,
  getDoseLogsForDateRange,
  getUserDocument,
  inviteCareCircleMember,
  reconcileDoseLogsAfterEdit,
  setMedicationActive,
  subscribeToCareCircle,
  subscribeToDoseLogs,
  subscribeToMedications,
  updateDoseLog,
  updateMedication,
} from '../lib/firestore';
import {
  redeemCareInviteCode,
  subscribeToCareCirclesForCaregiver,
  updateCareCirclePhone,
} from '../lib/careCircleService';
import { estimateRefillStatus } from '../lib/refillEstimator';
import { formatTimestampInTimezone, todayInTimezone, weekdayInTimezone } from '../lib/timezone';
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  isRetryableNetworkError,
  markSyncedNow,
} from '../lib/offlineQueue';
import {
  generateTodayLogs,
  generateTodayLogsForMedication,
} from '../lib/generateTodayLogs';
import {
  getMockCareCircle,
  getMockDoseLogsForRange,
} from '../lib/mockData';
import { StatusChip } from '../components/dose/StatusChip';
import { PillMarker } from '../components/dose/PillMarker';
import {
  AddMedicationModal,
  type MedicationFormPayload,
} from '../components/caregiver/AddMedicationModal';
import {
  DEMO_SYNC_EVENT,
  getDemoDoseLogs,
  getDemoMedications,
  saveDemoMedication,
  toggleDemoMedicationActive,
  updateDemoMedication,
} from '../lib/demoStore';
import { AdherenceHistory } from '../components/caregiver/AdherenceHistory';
import { CareCircleInviteModal } from '../components/caregiver/CareCircleInviteModal';
import { AppShell } from '../components/layout/AppShell';
import { useAuthContext } from '../contexts/AuthContext';
import type {
  CareCircleDocument,
  CareCircleMember,
  DoseLogDocument,
  MedicationDocument,
  MedicationSchedule,
  UserDocument,
} from '../types/firestore';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 'permission-denied') return true;
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' && /permission[-_]denied|unauthorized/i.test(message);
}

function getLast7Dates(endDateStr: string): string[] {
  const [y, m, d] = endDateStr.split('-').map(Number);
  const result: string[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dt = new Date(y, m - 1, d - offset);
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    result.push(`${yy}-${mm}-${dd}`);
  }
  return result;
}

function formatScheduleSummary(schedule: MedicationSchedule): string {
  const timesText = schedule.times.join(', ');
  if (schedule.frequency === 'daily') {
    return `${timesText} · Every day`;
  }
  const daysText = (schedule.daysOfWeek ?? [])
    .map((d) => WEEKDAY_NAMES[d] ?? '')
    .filter(Boolean)
    .join(', ');
  return `${timesText} · ${daysText || 'Specific days'}`;
}

export function CaregiverDashboard() {
  const { userProfile, firebaseUser, isDemo } = useAuthContext();
  const [doses, setDoses] = useState<DoseLogDocument[]>([]);
  const [careCircle, setCareCircle] = useState<CareCircleDocument | null>(null);
  const [medications, setMedications] = useState<MedicationDocument[]>([]);
  const [historyDoses, setHistoryDoses] = useState<DoseLogDocument[]>([]);
  const [linkedCircles, setLinkedCircles] = useState<CareCircleDocument[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [acknowledgedDoseIds, setAcknowledgedDoseIds] = useState<Record<string, boolean>>({});
  const [patientProfile, setPatientProfile] = useState<UserDocument | null>(null);
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [isPairing, setIsPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isMedsLoading, setIsMedsLoading] = useState(true);
  const [isHistoryLoading, setIsHistoryLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMed, setEditingMed] = useState<MedicationDocument | null>(null);
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [caregiverPhoneInput, setCaregiverPhoneInput] = useState('');
  const [isSavingPhone, setIsSavingPhone] = useState(false);
  const [phoneSaveMsg, setPhoneSaveMsg] = useState<string | null>(null);
  const [pendingResolution, setPendingResolution] = useState<{
    dose: DoseLogDocument;
    action: 'taken' | 'missed';
  } | null>(null);
  const resolutionTriggerRef = useRef<HTMLElement | null>(null);

  const openResolutionConfirm = (dose: DoseLogDocument, action: 'taken' | 'missed') => {
    if (document.activeElement instanceof HTMLElement) {
      resolutionTriggerRef.current = document.activeElement;
    }
    setPendingResolution({ dose, action });
  };

  useEffect(() => {
    if (pendingResolution) {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setPendingResolution(null);
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
    if (resolutionTriggerRef.current) {
      resolutionTriggerRef.current.focus();
      resolutionTriggerRef.current = null;
    }
    return undefined;
  }, [pendingResolution]);

  const unsubDosesRef = useRef<(() => void) | null>(null);
  const unsubCircleRef = useRef<(() => void) | null>(null);
  const unsubMedsRef = useRef<(() => void) | null>(null);
  const demoMedMutatedRef = useRef(false);
  const demoDoseMutatedRef = useRef(false);
  const demoCircleMutatedRef = useRef(false);

  const currentUid = firebaseUser?.uid ?? '';
  const isCaregiverRole =
    userProfile?.role === 'caregiver' ||
    userProfile?.role === 'dual' ||
    currentUid.includes('caregiver');

  // Detect demo session: loginAsDemo() sets a mock uid that is not a real Firebase Auth token.
  // In test environment (Vitest), mockDb is used so we allow normal Firestore subscription flow.
  const isTestMode = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';
  const resolutionDialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(
    Boolean(pendingResolution),
    () => setPendingResolution(null),
    resolutionDialogRef
  );
  const isDemoSession =
    isDemo ||
    (!isTestMode &&
      (currentUid === 'patient_ramesh' ||
        currentUid === 'caregiver_priya' ||
        currentUid.startsWith('demo_')));

  // Auto-fill invite code from direct share link query params (?code= or ?invite=) or pending session
  useEffect(() => {
    let incomingCode: string | null = null;
    if (typeof window !== 'undefined' && window.location) {
      try {
        const params = new URLSearchParams(window.location.search);
        incomingCode = params.get('code') || params.get('invite');
        if (!incomingCode) {
          incomingCode = sessionStorage.getItem('medimate_pending_invite_code');
          if (incomingCode) {
            sessionStorage.removeItem('medimate_pending_invite_code');
          }
        }
      } catch {
        // Ignore parsing/storage errors
      }
    }
    if (incomingCode) {
      const clean = incomingCode.trim().toUpperCase();
      setInviteCodeInput((prev) => prev || clean);
      const inputEl = document.getElementById('invite-code-input');
      if (inputEl) {
        inputEl.focus();
      }
    }
  }, []);

  // Subscribe to caregiver's linked care circles
  useEffect(() => {
    if (!isCaregiverRole || !currentUid) {
      setLinkedCircles([]);
      return;
    }

    if (isDemoSession || (isTestMode && currentUid === 'caregiver_priya')) {
      const demoCircle = getMockCareCircle('patient_ramesh');
      setLinkedCircles([demoCircle]);
      return;
    }

    const unsub = subscribeToCareCirclesForCaregiver(
      currentUid,
      (circles) => {
        setLinkedCircles(circles);
      },
      (err) => {
        console.warn('Failed to subscribe to caregiver care circles:', err);
      }
    );

    return () => {
      unsub();
    };
  }, [isCaregiverRole, currentUid, isDemoSession, isTestMode]);

  // Determine active patientId
  const patientId = useMemo(() => {
    if (!isCaregiverRole) return currentUid;
    if (selectedPatientId && linkedCircles.some((c) => c.patientId === selectedPatientId)) {
      return selectedPatientId;
    }
    if (linkedCircles.length > 0) {
      return linkedCircles[0].patientId;
    }
    if (isDemoSession || (isTestMode && currentUid === 'caregiver_priya')) {
      return 'patient_ramesh';
    }
    return userProfile?.role === 'dual' ? currentUid : null;
  }, [isCaregiverRole, currentUid, selectedPatientId, linkedCircles, isDemoSession, isTestMode, userProfile?.role]);

  const isDemoOrMockPatient = isDemoSession || (isTestMode && patientId === 'patient_ramesh');

  // Keep selectedPatientId in sync when linkedCircles changes (e.g. mid-session revocation)
  useEffect(() => {
    if (linkedCircles.length > 0) {
      if (!selectedPatientId || !linkedCircles.some((c) => c.patientId === selectedPatientId)) {
        setSelectedPatientId(linkedCircles[0].patientId);
      }
    } else if (!isDemoSession && !(isTestMode && currentUid === 'caregiver_priya')) {
      setSelectedPatientId(null);
    }
  }, [linkedCircles, selectedPatientId, isDemoSession, isTestMode, currentUid]);

  // Fetch patient's UserDocument so we can display real displayName, @username, and timezone
  useEffect(() => {
    if (!patientId || isDemoSession || patientId === 'patient_ramesh') {
      setPatientProfile(null);
      return;
    }
    let cancelled = false;
    Promise.resolve(getUserDocument(patientId))
      .then((profile) => {
        if (!cancelled) {
          setPatientProfile(profile ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPatientProfile(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [patientId, isDemoSession]);

  const patientName =
    patientProfile?.displayName ||
    (careCircle?.patientName && careCircle.patientName !== 'Patient' ? careCircle.patientName : '') ||
    (patientProfile?.username ? `@${patientProfile.username}` : '') ||
    (patientId === 'patient_ramesh' ? 'Ramesh Sharma' : 'Patient');
  const patientUsername = patientProfile?.username ? `@${patientProfile.username}` : '';
  const patientPhone = careCircle?.patientPhone;
  const patientTimeZone = patientProfile?.timezone || 'Asia/Kolkata';
  const date = todayInTimezone(patientTimeZone);
  const last7Dates = useMemo(() => getLast7Dates(date), [date]);

  const canWriteSchedule = useMemo(() => {
    if (isDemoOrMockPatient) return true;
    if (!currentUid || currentUid === patientId) return true;
    const member = careCircle?.members?.find(
      (m) => m.userId === currentUid && m.status === 'active'
    );
    if (!member) return false;
    return Array.isArray(member.permissions) && member.permissions.includes('write_schedule');
  }, [isDemoOrMockPatient, currentUid, patientId, careCircle?.members]);

  const canConfirmDoses = useMemo(() => {
    if (isDemoOrMockPatient) return true;
    if (!currentUid || currentUid === patientId) return true;
    const member = careCircle?.members?.find(
      (m) => m.userId === currentUid && m.status === 'active'
    );
    if (!member) return false;
    return (
      Array.isArray(member.permissions) &&
      (member.permissions as string[]).includes('confirm_doses')
    );
  }, [isDemoOrMockPatient, currentUid, patientId, careCircle?.members]);

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = inviteCodeInput.trim().toUpperCase();
    if (!raw) {
      setPairError('Please enter the patient invite code (e.g. MED-AB12CD) before connecting.');
      return;
    }
    setIsPairing(true);
    setPairError(null);
    try {
      const caregiverInfo = {
        uid: currentUid || 'caregiver',
        displayName: userProfile?.displayName || firebaseUser?.displayName || 'Caregiver',
        email: userProfile?.email || firebaseUser?.email || '',
      };
      const circle = await redeemCareInviteCode(raw, caregiverInfo);
      setInviteCodeInput('');
      setLinkedCircles((prev) =>
        prev.some((c) => c.patientId === circle.patientId) ? prev : [...prev, circle]
      );
      setSelectedPatientId(circle.patientId);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to redeem invite code.';
      setPairError(message);
    } finally {
      setIsPairing(false);
    }
  };

  useEffect(() => {
    if (!patientId) {
      setDoses([]);
      setCareCircle(null);
      setMedications([]);
      setHistoryDoses([]);
      setIsLoading(false);
      setIsMedsLoading(false);
      setIsHistoryLoading(false);
      return;
    }

    let cancelled = false;
    demoMedMutatedRef.current = false;
    demoDoseMutatedRef.current = false;
    demoCircleMutatedRef.current = false;

    setIsLoading(true);
    setIsMedsLoading(true);
    setIsHistoryLoading(true);
    setErrorMsg(null);

    // Ensure today's logs exist for patient if connected
    void (generateTodayLogs(patientId) as Promise<unknown> | undefined)?.catch(() => null);

    // Subscribe to dose logs
    const unsubDoses = subscribeToDoseLogs(
      patientId,
      date,
      (updatedDoses) => {
        if (updatedDoses.length > 0) {
          setDoses(updatedDoses);
        } else if (isDemoOrMockPatient) {
          if (!demoDoseMutatedRef.current) {
            setDoses(getDemoDoseLogs(date, true));
          }
        } else if (!demoDoseMutatedRef.current) {
          setDoses([]);
        }
        setIsLoading(false);
        setErrorMsg(null);
      },
      (err) => {
        console.warn('Firestore subscription fallback (demo/unlinked):', err.message);
        if (isDemoOrMockPatient) {
          if (!demoDoseMutatedRef.current) {
            setDoses(getDemoDoseLogs(date, true));
          }
          setErrorMsg(null);
        } else {
          setErrorMsg(err.message);
        }
        setIsLoading(false);
      }
    );
    unsubDosesRef.current = unsubDoses;

    // Subscribe to care circle
    const unsubCircle = subscribeToCareCircle(
      patientId,
      (circle) => {
        if (circle) {
          setCareCircle(circle);
        } else if (isDemoOrMockPatient && !demoCircleMutatedRef.current) {
          setCareCircle(getMockCareCircle(patientId));
        }
      },
      (err) => {
        console.warn('Care circle subscription fallback:', err.message);
        if (isDemoOrMockPatient && !demoCircleMutatedRef.current) {
          setCareCircle(getMockCareCircle(patientId));
          setErrorMsg(null);
        }
      }
    );
    unsubCircleRef.current = unsubCircle;

    // Subscribe to medications (active and paused)
    const unsubMeds = subscribeToMedications(
      patientId,
      (meds) => {
        if (meds.length > 0) {
          demoMedMutatedRef.current = false;
          setMedications(meds);
        } else if (isDemoOrMockPatient) {
          if (!demoMedMutatedRef.current) {
            setMedications(getDemoMedications(patientId));
          }
        } else if (!demoMedMutatedRef.current) {
          setMedications([]);
        }
        setIsMedsLoading(false);
      },
      (err) => {
        console.warn('Medications subscription fallback:', err.message);
        if (isDemoOrMockPatient && !demoMedMutatedRef.current) {
          setMedications(getDemoMedications(patientId));
          setErrorMsg(null);
        }
        setIsMedsLoading(false);
      }
    );
    unsubMedsRef.current = unsubMeds;

    // Load 7-day adherence history
    const startDate = last7Dates[0] ?? date;
    const endDate = last7Dates[last7Dates.length - 1] ?? date;
    const historyPromise = getDoseLogsForDateRange(patientId, startDate, endDate) as
      | Promise<DoseLogDocument[]>
      | undefined;

    if (historyPromise && typeof historyPromise.then === 'function') {
      historyPromise
        .then((logs) => {
          if (cancelled) return;
          if (logs.length > 0) {
            setHistoryDoses(logs);
          } else if (isDemoOrMockPatient) {
            setHistoryDoses(getMockDoseLogsForRange(patientId, last7Dates));
          } else {
            setHistoryDoses([]);
          }
          setIsHistoryLoading(false);
        })
        .catch((err) => {
          console.warn('7-day history fallback:', err);
          if (cancelled) return;
          if (isDemoOrMockPatient) {
            setHistoryDoses(getMockDoseLogsForRange(patientId, last7Dates));
          } else {
            setHistoryDoses([]);
          }
          setIsHistoryLoading(false);
        });
    } else {
      if (isDemoOrMockPatient) {
        setHistoryDoses(getMockDoseLogsForRange(patientId, last7Dates));
      } else {
        setHistoryDoses([]);
      }
      setIsHistoryLoading(false);
    }

    return () => {
      cancelled = true;
      unsubDoses();
      unsubCircle();
      unsubMeds();
    };
  }, [patientId, date, last7Dates, isDemoOrMockPatient]);

  // Reactive cross-view sync for demo sessions (e.g. adult marks pill taken or adds med)
  useEffect(() => {
    if (!isDemoOrMockPatient) return;
    const handleSync = () => {
      setMedications(getDemoMedications(patientId || 'patient_ramesh'));
      setDoses(getDemoDoseLogs(date, true));
    };
    window.addEventListener(DEMO_SYNC_EVENT, handleSync);
    return () => window.removeEventListener(DEMO_SYNC_EVENT, handleSync);
  }, [isDemoOrMockPatient, patientId, date]);

  // Flush queued caregiver medication edits & active toggles when connectivity returns
  useEffect(() => {
    if (isDemoSession || !currentUid) return;

    const runFlush = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const result = await flushOfflineQueue(currentUid, async (item) => {
        if (item.actionType === 'med_create') {
          const medInput = item.payload as Parameters<typeof createMedication>[0];
          const created = await createMedication(medInput);
          await generateTodayLogsForMedication(created).catch(() => 0);
          return;
        }
        if (item.actionType === 'care_circle_phone') {
          const { patientId: targetPatientId, caregiverPhone } = item.payload as {
            patientId: string;
            caregiverPhone: string;
          };
          await updateCareCirclePhone(targetPatientId, caregiverPhone);
          return;
        }
        if (item.actionType === 'med_update') {
          const { updates, reconcile } = item.payload as {
            updates: Parameters<typeof updateMedication>[1];
            reconcile?: {
              patientId: string;
              date: string;
              options: Parameters<typeof reconcileDoseLogsAfterEdit>[3];
            };
          };
          await updateMedication(item.doseId, updates);
          if (reconcile) {
            await reconcileDoseLogsAfterEdit(
              item.doseId,
              reconcile.patientId,
              reconcile.date,
              reconcile.options
            );
          }
          return;
        }
        if (item.actionType === 'med_toggle_active') {
          const { nextActive, patientId: targetPatientId, date: targetDate, medForTodayLogs } =
            item.payload as {
              nextActive: boolean;
              patientId?: string;
              date: string;
              medForTodayLogs?: MedicationDocument | null;
            };
          await setMedicationActive(item.doseId, nextActive);
          if (nextActive && medForTodayLogs) {
            await generateTodayLogsForMedication({ ...medForTodayLogs, active: true }).catch(() => 0);
          } else if (targetPatientId) {
            await reconcileDoseLogsAfterEdit(item.doseId, targetPatientId, targetDate, {
              scheduleAppliesToTargetDate: false,
            }).catch(() => undefined);
          }
          return;
        }
        throw new Error('Unhandled action type in CaregiverDashboard');
      });
      if (result.synced > 0) {
        markSyncedNow(currentUid);
      }
    };

    void runFlush();
    const handleOnline = () => {
      void runFlush();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [isDemoSession, currentUid]);

  // Handler to manually resolve an unconfirmed dose
  const handleMarkResolved = async (doseId: string) => {
    if (!canConfirmDoses) return;
    const previousDose = doses.find((d) => d.id === doseId);
    demoDoseMutatedRef.current = true;
    const now = Timestamp.now();
    // Optimistic local state update
    setDoses((prev) =>
      prev.map((d) =>
        d.id === doseId
          ? {
              ...d,
              status: 'taken' as const,
              takenAt: now,
              takenBy: currentUid || 'caregiver',
            }
          : d
      )
    );

    if (isDemoSession) return;

    try {
      await updateDoseLog(doseId, {
        status: 'taken',
        takenAt: now,
        takenBy: currentUid || 'caregiver',
      });
    } catch (err) {
      console.warn('Dose resolution failed:', err);
      if (previousDose) {
        setDoses((prev) => prev.map((d) => (d.id === doseId ? previousDose : d)));
      }
      setErrorMsg('This change was not saved. Check your connection or permissions.');
    }
  };

  const handleMarkMissed = async (doseId: string) => {
    if (!canConfirmDoses) return;
    const previousDose = doses.find((d) => d.id === doseId);
    const now = Timestamp.now();
    setDoses((prev) =>
      prev.map((d) =>
        d.id === doseId ? { ...d, status: 'missed' as const, missedAt: now } : d
      )
    );
    if (isDemoSession) return;
    try {
      await updateDoseLog(doseId, { status: 'missed', missedAt: now });
    } catch (err) {
      console.warn('Mark missed failed:', err);
      if (previousDose) {
        setDoses((prev) => prev.map((d) => (d.id === doseId ? previousDose : d)));
      }
      setErrorMsg('Could not mark dose as missed. Check your connection or permissions.');
    }
  };

  const handleAcknowledgeAlert = async (doseId: string) => {
    setAcknowledgedDoseIds((prev) => ({ ...prev, [doseId]: true }));
    if (isDemoSession) return;
    try {
      await updateDoseLog(doseId, {
        acknowledgedBy: currentUid || 'caregiver',
        acknowledgedAt: Timestamp.now(),
        acknowledgementNote: 'Acknowledged by caregiver',
      });
    } catch (err) {
      console.warn('Alert acknowledgement persistence notice:', err);
    }
  };

  function openAddModal() {
    if (!canWriteSchedule) return;
    setEditingMed(null);
    setIsModalOpen(true);
  }

  function openEditModal(med: MedicationDocument) {
    if (!canWriteSchedule) return;
    setEditingMed(med);
    setIsModalOpen(true);
  }

  function closeModal() {
    setIsModalOpen(false);
    setEditingMed(null);
  }

  async function handleSaveMedication(
    payload: MedicationFormPayload,
    existingId?: string
  ): Promise<void> {
    if (!patientId || !canWriteSchedule) return;

    const existingMed = existingId
      ? medications.find((m) => m.id === existingId)
      : undefined;

    const schedule: MedicationSchedule = {
      times: payload.times,
      frequency: payload.frequency,
      ...(payload.frequency === 'specific_days' && payload.daysOfWeek
        ? { daysOfWeek: payload.daysOfWeek }
        : {}),
      startDate: existingMed?.schedule.startDate ?? date,
      endDate: existingMed?.schedule.endDate ?? null,
    };

    if (existingId) {
      demoMedMutatedRef.current = true;
      const now = Timestamp.now();
      setMedications((prev) =>
        prev.map((m) =>
          m.id === existingId
            ? {
                ...m,
                name: payload.name,
                dosage: payload.dosage,
                instructions: payload.instructions,
                schedule,
                shape: payload.shape,
                color: payload.color,
                ...(payload.tabletsRemaining !== undefined
                  ? { tabletsRemaining: payload.tabletsRemaining }
                  : {}),
                updatedAt: now,
              }
            : m
        )
      );

      if (isDemoOrMockPatient) {
        demoDoseMutatedRef.current = true;
        updateDemoMedication(
          existingId,
          {
            name: payload.name,
            dosage: payload.dosage,
            instructions: payload.instructions,
            schedule,
            shape: payload.shape,
            color: payload.color,
          },
          date
        );
        setDoses(getDemoDoseLogs(date, true));
        if (isDemoSession) return;
      }

      const updates = {
        name: payload.name,
        dosage: payload.dosage,
        instructions: payload.instructions,
        schedule,
        shape: payload.shape,
        color: payload.color,
        ...(payload.tabletsRemaining !== undefined
          ? { tabletsRemaining: payload.tabletsRemaining }
          : {}),
      };
      const reconcileOptions = {
        name: payload.name,
        dosage: payload.dosage,
        instructions: payload.instructions,
        color: payload.color,
        shape: payload.shape,
        newTimes: payload.times,
        timeZone: patientTimeZone,
        scheduleAppliesToTargetDate:
          schedule.startDate <= date &&
          (!schedule.endDate || schedule.endDate >= date) &&
          (schedule.frequency === 'daily' ||
            (schedule.daysOfWeek ?? []).includes(weekdayInTimezone(date, patientTimeZone))),
      };

      try {
        await updateMedication(existingId, updates);
        // Reconcile today's Firestore dose logs so the timeline reflects the new schedule times.
        await reconcileDoseLogsAfterEdit(existingId, patientId, date, reconcileOptions);
      } catch (err) {
        if (!isDemoSession && currentUid && isRetryableNetworkError(err)) {
          enqueueOfflineAction({
            userId: currentUid,
            doseId: existingId,
            actionType: 'med_update',
            payload: {
              updates,
              reconcile: {
                patientId,
                date,
                options: reconcileOptions,
              },
            },
          });
          return;
        }
        console.warn('Medication update failed:', err);
        throw err;
      }
      return;
    }

    const newMedBase = {
      patientId: patientId || (isDemoSession ? 'patient_ramesh' : currentUid),
      name: payload.name,
      dosage: payload.dosage,
      instructions: payload.instructions,
      schedule,
      shape: payload.shape,
      color: payload.color,
      ...(payload.tabletsRemaining !== undefined
        ? { tabletsRemaining: payload.tabletsRemaining }
        : {}),
      active: true,
      createdBy: currentUid || 'caregiver',
    };

    if (isDemoSession) {
      const created = saveDemoMedication(newMedBase, date);
      setMedications((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      setDoses(getDemoDoseLogs(date, true));
      return;
    }

    demoMedMutatedRef.current = true;

    try {
      const created = await createMedication(newMedBase);
      setMedications((prev) =>
        prev.some((m) => m.id === created.id) ? prev : [created, ...prev]
      );
      await generateTodayLogsForMedication(created).catch(() => 0);
    } catch (err) {
      if (!isDemoSession && currentUid && isRetryableNetworkError(err)) {
        const tempId = `offline_med_${Date.now()}`;
        const nowTs = Timestamp.now();
        setMedications((prev) => [
          {
            ...newMedBase,
            id: tempId,
            createdAt: nowTs,
            updatedAt: nowTs,
          } as MedicationDocument,
          ...prev,
        ]);
        enqueueOfflineAction({
          userId: currentUid,
          doseId: tempId,
          actionType: 'med_create',
          payload: newMedBase as unknown as Record<string, unknown>,
        });
        return;
      }
      console.warn('Medication create failed:', err);
      throw err;
    }
  }

  async function handleToggleActive(med: MedicationDocument) {
    if (!canWriteSchedule) return;
    const nextActive = !med.active;
    demoMedMutatedRef.current = true;

    setMedications((prev) =>
      prev.map((m) =>
        m.id === med.id ? { ...m, active: nextActive, updatedAt: Timestamp.now() } : m
      )
    );

    if (isDemoOrMockPatient) {
      toggleDemoMedicationActive(med.id, nextActive, date);
      setDoses(getDemoDoseLogs(date, true));
      if (isDemoSession) return;
    }

    try {
      await setMedicationActive(med.id, nextActive);
      if (nextActive) {
        await generateTodayLogsForMedication({ ...med, active: true }).catch(() => 0);
      } else if (patientId) {
        await reconcileDoseLogsAfterEdit(med.id, patientId, date, {
          scheduleAppliesToTargetDate: false,
        }).catch(() => undefined);
      }
    } catch (err) {
      if (!isDemoSession && currentUid && isRetryableNetworkError(err)) {
        enqueueOfflineAction({
          userId: currentUid,
          doseId: med.id,
          actionType: 'med_toggle_active',
          payload: {
            nextActive,
            patientId,
            date,
            medForTodayLogs: nextActive
              ? {
                  id: med.id,
                  patientId: med.patientId,
                  name: med.name,
                  dosage: med.dosage,
                  instructions: med.instructions,
                  schedule: med.schedule,
                  shape: med.shape,
                  color: med.color,
                  active: true,
                }
              : null,
          },
        });
        return;
      }
      console.warn('Medication active toggle failed:', err);
      setMedications((prev) =>
        prev.map((m) =>
          m.id === med.id ? { ...m, active: med.active } : m
        )
      );
      setErrorMsg('Unable to update prescription status. Please check your connection and try again.');
    }
  }

  const existingInviteEmails = useMemo(
    () => (careCircle?.members ?? []).map((m) => m.email).filter(Boolean),
    [careCircle]
  );

  async function handleInviteMember(member: CareCircleMember): Promise<void> {
    if (!patientId) return;
    const normalizedEmail = member.email.trim().toLowerCase();

    const applyOptimisticInvite = () => {
      demoCircleMutatedRef.current = true;
      setCareCircle((prev) => {
        const base: CareCircleDocument =
          prev ??
          (isDemoOrMockPatient
            ? getMockCareCircle(patientId)
            : {
                id: patientId,
                patientId,
                patientName,
                caregiverIds: isCaregiverRole && currentUid ? [currentUid] : [],
                members: [],
                ...(isDemoSession ? { inviteCode: 'MED-7892' } : {}),
                createdAt: Timestamp.now(),
                updatedAt: Timestamp.now(),
              });
        const filtered = base.members.filter(
          (m) => (m.email ?? '').trim().toLowerCase() !== normalizedEmail
        );
        return {
          ...base,
          members: [...filtered, member],
          updatedAt: Timestamp.now(),
        };
      });
    };

    try {
      await inviteCareCircleMember(patientId, member);
      applyOptimisticInvite();
    } catch (err) {
      if (isDemoSession) {
        applyOptimisticInvite();
        return;
      }
      if (isPermissionDeniedError(err)) {
        throw err;
      }
      console.warn('Care circle invite failed:', err);
      throw new Error('The invite was not saved. Please check your connection and try again.');
    }
  }

  // Merge today's live doses into 7-day history so resolving/adding doses reflects immediately
  const mergedHistoryDoses = useMemo(() => {
    const priorDays = historyDoses.filter((d) => d.scheduledDate !== date);
    return [...priorDays, ...doses];
  }, [historyDoses, doses, date]);

  // Compliance summary
  const summary = {
    scheduled: doses.length,
    taken: doses.filter((d) => d.status === 'taken').length,
    pending: doses.filter(
      (d) => d.status === 'scheduled' || d.status === 'due' || d.status === 'snoozed'
    ).length,
    unconfirmed: doses.filter((d) => d.status === 'unconfirmed').length,
  };

  const unconfirmedDoses = doses.filter((d) => d.status === 'unconfirmed');

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto px-4 py-6">
        {/* Page heading & Patient switcher */}
        <header className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-ink-primary">
              Caregiver Dashboard
            </h1>
            <p className="text-sm text-ink-secondary mt-1">
              Real-time adherence overview · {date}
            </p>
            {userProfile?.role === 'dual' && patientName && (
              <p className="text-sm font-semibold text-brand-teal mt-1">
                Currently monitoring: {patientName}
              </p>
            )}
          </div>

          {/* DESIGN.md §6.2: Patient Switcher Button */}
          <div className="flex items-center gap-3 max-w-full min-w-0">
            {isCaregiverRole && linkedCircles.length > 0 ? (
              <div className="inline-flex max-w-full min-w-0 items-center gap-2 px-3 py-1.5 rounded-btn bg-surface border border-slate-300 shadow-sm text-sm font-semibold text-ink-primary">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <label htmlFor="patient-switcher-select" className="text-ink-secondary text-xs font-bold uppercase tracking-wide shrink-0">
                  Monitoring:
                </label>
                <select
                  id="patient-switcher-select"
                  aria-label="Select patient"
                  value={patientId ?? ''}
                  onChange={(e) => setSelectedPatientId(e.target.value)}
                  className="min-w-0 max-w-full truncate bg-transparent font-bold text-brand-teal rounded focus:outline-none focus-visible:ring-[3px] focus-visible:ring-focus cursor-pointer py-1 pr-2"
                >
                  {linkedCircles.map((circle) => {
                    const isSelected = circle.patientId === patientId;
                    const optionName = isSelected ? patientName : circle.patientName;
                    const optionLabel =
                      isSelected && patientUsername && patientUsername !== optionName
                        ? `${optionName} (${patientUsername})`
                        : optionName;
                    return (
                      <option key={circle.patientId} value={circle.patientId}>
                        {optionLabel}
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : isCaregiverRole && !patientId ? null : (
              <div className="inline-flex items-center gap-2 px-3 py-2 rounded-btn bg-surface border border-slate-300 shadow-sm text-sm font-semibold text-ink-primary">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                Monitoring: <span className="text-brand-teal font-bold">{patientName}</span>
                {patientUsername && patientUsername !== patientName && (
                  <span className="text-xs text-ink-muted font-medium">{patientUsername}</span>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Error banner */}
        {errorMsg && (
          <div
            role="alert"
            aria-live="assertive"
            className="mb-4 rounded-md bg-alert-bg border border-alert-chip p-3 text-sm text-alert"
          >
            {errorMsg}
          </div>
        )}

        {!patientId ? (
          <div className="rounded-card bg-surface border border-slate-200 p-8 text-center space-y-4 max-w-xl mx-auto my-8">
            <h2 className="text-xl font-bold text-ink-primary">
              Link a Patient to Monitor
            </h2>
            <p className="text-sm text-ink-secondary">
              Enter the patient invite code (format MED-XXXXXX) shared by your loved one to connect your care circle and monitor daily adherence.
            </p>

            {pairError && (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-md bg-alert-bg border border-alert-chip p-3 text-sm text-alert font-medium"
              >
                {pairError}
              </div>
            )}

            <form onSubmit={handlePairSubmit} className="space-y-3 pt-2">
              <div className="text-left">
                <label
                  htmlFor="invite-code-input"
                  className="block text-xs font-bold text-ink-secondary mb-1 uppercase tracking-wider"
                >
                  Invite Code
                </label>
                <input
                  id="invite-code-input"
                  type="text"
                  value={inviteCodeInput}
                  onChange={(e) => {
                    setInviteCodeInput(e.target.value);
                    if (pairError) setPairError(null);
                  }}
                  placeholder="e.g. MED-AB12CD"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary placeholder:text-ink-muted text-sm uppercase font-mono tracking-wider focus:outline-none focus:ring-2 focus:ring-brand-teal"
                />
              </div>

              <button
                type="submit"
                disabled={isPairing}
                className="w-full min-h-[44px] px-5 py-2.5 rounded-btn bg-brand-teal text-white text-sm font-bold hover:bg-brand-teal-dark focus:outline-none focus:ring-2 focus:ring-brand-teal focus:ring-offset-2 transition-colors disabled:opacity-50"
              >
                {isPairing ? 'Connecting…' : 'Connect Patient'}
              </button>
            </form>
          </div>
        ) : (
          <>

        {/* DESIGN.md §6.3: High-Visibility Persistent Escalation Alert Banner */}
        {unconfirmedDoses.length > 0 && (
          <div
            id="unconfirmed-alert-banner"
            role="alert"
            aria-live="assertive"
            className="mb-6 rounded-card border-2 border-alert bg-alert-bg p-5 shadow-sm"
          >
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xl">⚠️</span>
              <h2 className="font-bold text-alert text-lg">
                URGENT ALERT: {patientName} has {unconfirmedDoses.length} unconfirmed dose{unconfirmedDoses.length > 1 ? 's' : ''}!
              </h2>
            </div>

            <div className="space-y-3 mt-3">
              {unconfirmedDoses.map((d) => {
                const overdueMinutes = Math.max(
                  1,
                  Math.round((Date.now() - d.scheduledTime.toMillis()) / 60000)
                );
                const isPrimaryEscalation = overdueMinutes >= 60;
                const isAcknowledged = Boolean(d.acknowledgedBy || acknowledgedDoseIds[d.id]);
                return (
                  <div
                    key={d.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-surface/90 rounded-btn border border-red-200"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-bold text-ink-primary text-base">
                          {d.medicationName} ({d.dosage})
                        </p>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            isPrimaryEscalation
                              ? 'bg-red-100 text-red-900 border border-red-300'
                              : 'bg-amber-100 text-amber-900 border border-amber-300'
                          }`}
                        >
                          {isPrimaryEscalation ? 'Primary Escalation (60m+)' : 'Care Circle Alert'}
                        </span>
                        {isAcknowledged && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-ink-secondary">
                            Acknowledged
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-alert font-medium mt-0.5">
                        Scheduled for {formatTimestampInTimezone(d.scheduledTime, patientTimeZone)} · Overdue by {overdueMinutes} minutes
                      </p>
                    </div>

                    {/* Action buttons: Call Patient + Acknowledge + Confirmed Taken + Mark Missed */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {patientPhone && (
                        <a
                          href={`tel:${patientPhone}`}
                          aria-label={`Call ${patientName.split(' ')[0]} now at ${patientPhone}`}
                          className="
                            min-h-[44px] px-4 py-2 rounded-btn
                            bg-alert text-white text-sm font-bold
                            flex items-center gap-1.5 hover:bg-red-900 active:bg-red-950
                            focus:outline-none focus:ring-2 focus:ring-alert focus:ring-offset-2
                            shadow-sm transition-colors
                          "
                        >
                          📞 Call {patientName.split(' ')[0]}
                        </a>
                      )}

                      {!isAcknowledged && (
                        <button
                          type="button"
                          onClick={() => void handleAcknowledgeAlert(d.id)}
                          className="
                            min-h-[44px] px-3 py-2 rounded-btn
                            bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold
                            hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-focus focus:ring-offset-2
                            transition-colors
                          "
                        >
                          Acknowledge
                        </button>
                      )}

                      {canConfirmDoses && (
                        <>
                          <button
                            type="button"
                            onClick={() => openResolutionConfirm(d, 'taken')}
                            className="
                              min-h-[44px] px-4 py-2 rounded-btn
                              bg-surface border border-slate-300 text-ink-primary text-sm font-semibold
                              hover:bg-slate-50 active:bg-slate-100
                              focus:outline-none focus:ring-2 focus:ring-focus focus:ring-offset-2
                              shadow-sm transition-colors
                            "
                          >
                            Confirmed Taken
                          </button>
                          <button
                            type="button"
                            onClick={() => openResolutionConfirm(d, 'missed')}
                            className="
                              min-h-[44px] px-3 py-2 rounded-btn
                              bg-surface border border-red-200 text-red-700 text-xs font-semibold
                              hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-focus focus:ring-offset-2
                              transition-colors
                            "
                          >
                            Mark Missed
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* DESIGN.md §6.3: Today's Compliance Summary Badges */}
        <section
          id="compliance-summary-badges"
          aria-label="Today's compliance summary"
          className="mb-6 grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4"
        >
          <div
            id="badge-scheduled"
            data-count={summary.scheduled}
            className="rounded-card bg-surface border border-slate-200 p-4 text-center shadow-sm"
          >
            <p className="text-3xl font-extrabold text-ink-primary">{summary.scheduled}</p>
            <p className="text-xs text-ink-secondary mt-1 uppercase font-semibold tracking-wider">Scheduled</p>
            <span className="text-[11px] text-ink-muted">Total Prescribed</span>
          </div>

          <div
            id="badge-taken"
            data-count={summary.taken}
            className="rounded-card bg-surface border border-emerald-200 p-4 text-center shadow-sm"
          >
            <p className="text-3xl font-extrabold text-emerald-700">{summary.taken}</p>
            <p className="text-xs text-emerald-700 mt-1 uppercase font-semibold tracking-wider">Confirmed</p>
            <span className="text-[11px] text-emerald-700">Taken on Time</span>
          </div>

          <div
            id="badge-pending"
            data-count={summary.pending}
            className="rounded-card bg-surface border border-sky-200 p-4 text-center shadow-sm"
          >
            <p className="text-3xl font-extrabold text-sky-700">{summary.pending}</p>
            <p className="text-xs text-sky-700 mt-1 uppercase font-semibold tracking-wider">Pending</p>
            <span className="text-[11px] text-sky-700">Upcoming Today</span>
          </div>

          <div
            id="badge-unconfirmed"
            data-count={summary.unconfirmed}
            className={`rounded-card bg-surface border p-4 text-center shadow-sm transition-all ${
              summary.unconfirmed > 0 ? 'border-alert bg-alert-bg' : 'border-slate-200'
            }`}
          >
            <p
              className={`text-3xl font-extrabold ${
                summary.unconfirmed > 0 ? 'text-alert' : 'text-ink-primary'
              }`}
            >
              {summary.unconfirmed}
            </p>
            <p
              className={`text-xs mt-1 uppercase font-semibold tracking-wider ${
                summary.unconfirmed > 0 ? 'text-alert' : 'text-ink-secondary'
              }`}
            >
              Unconfirmed
            </p>
            <span className={`text-[11px] ${summary.unconfirmed > 0 ? 'text-alert font-bold' : 'text-ink-muted'}`}>
              {summary.unconfirmed > 0 ? 'Overdue >30m' : 'All Clear'}
            </span>
          </div>
        </section>

        {/* Main Grid: Timeline (2 cols) & Care Circle (1 col) */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Dose timeline */}
          <section aria-label="Dose timeline" className="lg:col-span-2">
            <div className="flex items-center gap-2 mb-3">
              <h2 className="text-sm font-bold text-ink-secondary uppercase tracking-wider">
                Today&apos;s Live Dose Timeline
              </h2>
              {!canWriteSchedule && !canConfirmDoses && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-ink-secondary border border-slate-200">
                  View-only
                </span>
              )}
            </div>

            {/* Loading */}
            {isLoading && (
              <div
                role="status"
                aria-label="Loading dose timeline…"
                className="flex justify-center py-12"
              >
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-teal border-t-transparent" />
              </div>
            )}

            {/* Empty */}
            {!isLoading && doses.length === 0 && (
              <div className="rounded-card bg-surface border border-slate-200 p-8 text-center">
                <p className="text-ink-secondary text-base">No doses scheduled for today.</p>
              </div>
            )}

            {/* Timeline cards */}
            {!isLoading && doses.length > 0 && (
              <div id="dose-timeline" aria-live="polite" className="flex flex-col gap-3">
                {doses.map((dose) => (
                  <article
                    key={dose.id}
                    data-dose-id={dose.id}
                    data-status={dose.status}
                    className="flex items-center justify-between gap-4 p-4 rounded-card bg-surface border border-slate-200 shadow-sm hover:border-slate-300 transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <PillMarker
                        color={dose.color ?? '#0D9488'}
                        shape={dose.shape ?? 'round'}
                        name={dose.medicationName}
                        dosage={dose.dosage}
                        size={40}
                      />
                      <div className="min-w-0">
                        <p className="font-bold text-ink-primary text-base truncate">
                          {dose.medicationName} <span className="font-normal text-ink-secondary text-sm">({dose.dosage})</span>
                        </p>
                        <p className="text-xs text-ink-muted mt-0.5">
                          Scheduled: {formatTimestampInTimezone(dose.scheduledTime, patientTimeZone)}
                          {dose.takenAt && (
                            <span className="ml-2 font-semibold text-emerald-700">
                              ✓ Taken at {formatTimestampInTimezone(dose.takenAt, patientTimeZone)}
                            </span>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="shrink-0">
                      <StatusChip status={dose.status} />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Care Circle Sidebar */}
          <section aria-labelledby="care-circle-heading" className="lg:col-span-1">
            <h2
              id="care-circle-heading"
              className="text-sm font-bold text-ink-secondary uppercase tracking-wider mb-3"
            >
              Care Circle
            </h2>

            <div
              id="care-circle-members"
              className="rounded-card bg-surface border border-slate-200 p-5 shadow-sm"
            >
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
                <span className="text-xs font-semibold text-ink-secondary uppercase">
                  Active Members
                </span>
                {careCircle?.inviteCode ? (
                  <span className="text-xs text-brand-teal font-bold font-mono">
                    Code: {careCircle.inviteCode}
                  </span>
                ) : isDemoOrMockPatient ? (
                  <span className="text-xs text-brand-teal font-bold font-mono">
                    Code: MED-7892
                  </span>
                ) : null}
              </div>

              <div className="space-y-3">
                {careCircle?.members && careCircle.members.length > 0 ? (
                  careCircle.members.map((member) => (
                    <div key={member.userId || member.email} className="flex items-center gap-3 py-1.5">
                      <div className="h-9 w-9 rounded-full bg-brand-teal-light flex items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-brand-teal-dark">
                          {(member.displayName || member.email).charAt(0).toUpperCase()}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-ink-primary truncate">
                          {member.displayName || member.email}
                        </p>
                        <p className="text-xs text-ink-muted truncate">
                          {member.role === 'primary' ? 'Family Caregiver (Primary)' : 'Family Caregiver (Secondary)'}
                        </p>
                        {member.status === 'invited' && member.email && (
                          <p className="text-[11px] text-ink-muted truncate">{member.email}</p>
                        )}
                      </div>
                      <span
                        className={`ml-auto text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                          member.status === 'active'
                            ? 'bg-emerald-100 text-emerald-700'
                            : member.status === 'invited'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {member.status === 'active'
                          ? 'Active'
                          : member.status === 'invited'
                            ? 'Invited'
                            : 'Declined'}
                      </span>
                    </div>
                  ))
                ) : isDemoOrMockPatient ? (
                  /* Primary Caregiver Fallback */
                  <div className="flex items-center gap-3 py-1.5">
                    <div className="h-9 w-9 rounded-full bg-brand-teal-light flex items-center justify-center shrink-0">
                      <span className="text-xs font-bold text-brand-teal-dark">P</span>
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-ink-primary truncate">Priya Sharma</p>
                      <p className="text-xs text-ink-muted">Family Caregiver (Primary)</p>
                    </div>
                    <span className="ml-auto text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0">
                      Active
                    </span>
                  </div>
                ) : null}

                {/* Patient */}
                <div className="flex items-center gap-3 py-1.5">
                  <div className="h-9 w-9 rounded-full bg-slate-100 flex items-center justify-center shrink-0">
                    <span className="text-xs font-bold text-ink-primary">{patientName.charAt(0)}</span>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink-primary truncate">{patientName}</p>
                    <p className="text-xs text-ink-muted truncate">
                      {patientUsername && patientUsername !== patientName
                        ? `${patientUsername} · Patient (Self-monitoring)`
                        : 'Patient (Self-monitoring)'}
                    </p>
                  </div>
                  <span className="ml-auto text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
                    Patient
                  </span>
                </div>
              </div>

              {/* Caregiver Phone Number for Patient's "Need Help?" Call Button */}
              <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                <label
                  htmlFor="caregiver-help-phone"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink-secondary"
                >
                  Caregiver Help Phone
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="caregiver-help-phone"
                    type="tel"
                    value={caregiverPhoneInput}
                    onChange={(e) => {
                      setCaregiverPhoneInput(e.target.value);
                      setPhoneSaveMsg(null);
                    }}
                    placeholder={careCircle?.caregiverPhone || '+91 98765 43210'}
                    disabled={isDemoSession || isSavingPhone}
                    className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-btn border border-slate-300 bg-surface text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-focus"
                  />
                  <button
                    type="button"
                    disabled={isDemoSession || isSavingPhone || !patientId}
                    onClick={async () => {
                      if (!patientId) return;
                      setIsSavingPhone(true);
                      setPhoneSaveMsg(null);
                      try {
                        await updateCareCirclePhone(patientId, caregiverPhoneInput);
                        setPhoneSaveMsg('Saved.');
                      } catch (err) {
                        if (!isDemoSession && currentUid && isRetryableNetworkError(err)) {
                          const trimmed = caregiverPhoneInput.trim();
                          setCareCircle((prev) =>
                            prev ? { ...prev, caregiverPhone: trimmed } : prev
                          );
                          enqueueOfflineAction({
                            userId: currentUid,
                            doseId: patientId,
                            actionType: 'care_circle_phone',
                            payload: { patientId, caregiverPhone: trimmed },
                          });
                          setPhoneSaveMsg('Saved offline — will sync when online.');
                        } else {
                          setPhoneSaveMsg('Failed to save.');
                        }
                      } finally {
                        setIsSavingPhone(false);
                      }
                    }}
                    className="min-h-[44px] px-3.5 py-2 rounded-btn bg-brand-teal text-white text-xs font-semibold hover:bg-brand-teal-dark disabled:opacity-50 shrink-0"
                  >
                    {isSavingPhone ? 'Saving…' : 'Save'}
                  </button>
                </div>
                {phoneSaveMsg && (
                  <p className="text-xs text-ink-secondary">{phoneSaveMsg}</p>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsInviteModalOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={isInviteModalOpen}
                  className="w-full min-h-touch min-w-touch py-2 px-3 rounded-btn bg-slate-50 border border-slate-200 text-xs font-bold text-brand-teal hover:bg-slate-100 focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors"
                >
                  + Invite Another Family Member
                </button>
              </div>

              {isCaregiverRole && (
                <div className="mt-4 pt-3 border-t border-slate-100">
                  <p className="text-xs font-bold text-ink-secondary uppercase tracking-wider mb-2">
                    Link Another Patient
                  </p>
                  {pairError && (
                    <div
                      role="alert"
                      aria-live="assertive"
                      className="mb-2 p-2 rounded bg-alert-bg border border-alert-chip text-xs text-alert font-medium"
                    >
                      {pairError}
                    </div>
                  )}
                  <form onSubmit={handlePairSubmit} className="space-y-2">
                    <div>
                      <label
                        htmlFor="invite-code-input"
                        className="block text-xs font-medium text-ink-secondary mb-1"
                      >
                        Invite Code
                      </label>
                      <input
                        id="invite-code-input"
                        type="text"
                        value={inviteCodeInput}
                        onChange={(e) => {
                          setInviteCodeInput(e.target.value);
                          if (pairError) setPairError(null);
                        }}
                        placeholder="e.g. MED-AB12CD"
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        className="w-full min-h-[44px] px-3 py-1.5 border border-slate-300 bg-surface text-ink-primary placeholder:text-ink-muted rounded-btn text-xs font-mono uppercase tracking-wider focus:outline-none focus:ring-2 focus:ring-brand-teal"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isPairing}
                      className="w-full min-h-touch py-2 px-3 rounded-btn bg-brand-teal text-white text-xs font-bold hover:bg-brand-teal-dark focus:outline-none focus:ring-2 focus:ring-brand-teal focus:ring-offset-2 transition-colors disabled:opacity-50"
                    >
                      {isPairing ? 'Connecting…' : 'Connect Patient'}
                    </button>
                  </form>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Prescriptions Management Section */}
        <section
          id="prescriptions-section"
          aria-labelledby="prescriptions-heading"
          className="mt-8"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
            <div className="flex items-center gap-2">
              <h2
                id="prescriptions-heading"
                className="text-sm font-bold text-ink-secondary uppercase tracking-wider"
              >
                Prescriptions
              </h2>
              {!canWriteSchedule && !canConfirmDoses && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-ink-secondary border border-slate-200">
                  View-only
                </span>
              )}
            </div>
            {canWriteSchedule && (
              <button
                type="button"
                onClick={openAddModal}
                className="min-h-touch min-w-touch inline-flex items-center justify-center gap-2 px-4 py-2 rounded-btn bg-brand-teal text-white text-sm font-bold hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shrink-0"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Add Medication</span>
              </button>
            )}
          </div>

          {isMedsLoading ? (
            <div
              role="status"
              aria-label="Loading prescriptions…"
              className="flex justify-center py-8 rounded-card bg-surface border border-slate-200"
            >
              <div className="h-7 w-7 animate-spin rounded-full border-4 border-brand-teal border-t-transparent" />
            </div>
          ) : medications.length === 0 ? (
            <div
              data-testid="empty-medications-state"
              className="rounded-card bg-surface border-2 border-dashed border-slate-300 p-8 text-center space-y-3"
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-brand-teal">
                <Plus className="w-6 h-6" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-ink-primary">
                  No prescriptions added yet
                </h3>
                <p className="text-sm text-ink-secondary max-w-md mx-auto">
                  Add {patientName}&apos;s first medication schedule to track daily doses and adherence.
                </p>
              </div>
              {canWriteSchedule && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={openAddModal}
                    className="min-h-touch min-w-touch inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-btn bg-brand-teal text-white text-sm font-bold hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shadow-sm"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>Add First Medication</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {medications.map((med) => (
                <article
                  key={med.id}
                  data-medication-id={med.id}
                  data-active={String(med.active)}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-card bg-surface border shadow-sm transition-colors ${
                    med.active ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <PillMarker
                      color={med.color}
                      shape={med.shape}
                      name={med.name}
                      dosage={med.dosage}
                      size={40}
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-bold text-ink-primary text-base truncate">
                          {med.name}{' '}
                          <span className="font-normal text-ink-secondary text-sm">
                            ({med.dosage})
                          </span>
                        </h3>
                        {med.active ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-taken-bg text-taken">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-200 text-ink-secondary">
                            <PauseCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            Paused
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-secondary mt-1">
                        {formatScheduleSummary(med.schedule)}
                      </p>
                      {med.instructions && (
                        <p className="text-xs text-ink-muted mt-0.5">{med.instructions}</p>
                      )}
                      {(() => {
                        const refill = estimateRefillStatus(med);
                        if (!refill) return null;
                        return (
                          <p
                            className={`text-xs font-semibold mt-1 ${
                              refill.needsRefill ? 'text-amber-700' : 'text-ink-secondary'
                            }`}
                          >
                            {refill.needsRefill ? `Refill soon · ${refill.label}` : refill.label}
                          </p>
                        );
                      })()}
                    </div>
                  </div>

                  {canWriteSchedule && (
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditModal(med)}
                        aria-label={`Edit ${med.name}`}
                        className="min-h-touch min-w-touch inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors"
                      >
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                        Edit
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleActive(med)}
                        aria-label={med.active ? `Pause ${med.name}` : `Resume ${med.name}`}
                        className={`min-h-touch min-w-touch inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-btn border text-sm font-semibold focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors ${
                          med.active
                            ? 'border-slate-300 bg-surface text-ink-secondary hover:bg-slate-100'
                            : 'border-brand-teal bg-brand-teal-light/40 text-brand-teal-dark hover:bg-brand-teal-light'
                        }`}
                      >
                        {med.active ? (
                          <>
                            <PauseCircle className="w-4 h-4" aria-hidden="true" />
                            Pause
                          </>
                        ) : (
                          <>
                            <PlayCircle className="w-4 h-4" aria-hidden="true" />
                            Resume
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        {/* 7-Day Adherence History Section */}
        <AdherenceHistory
          doses={mergedHistoryDoses}
          dates={last7Dates}
          isLoading={isHistoryLoading}
        />

        {/* Add / Edit Medication Modal */}
        <AddMedicationModal
          isOpen={isModalOpen}
          onClose={closeModal}
          onSave={handleSaveMedication}
          initialMedication={editingMed}
          existingMedications={medications}
        />

        {/* Care Circle Invite Modal — Phase 4D */}
        <CareCircleInviteModal
          isOpen={isInviteModalOpen}
          onClose={() => setIsInviteModalOpen(false)}
          inviteCode={
            careCircle?.inviteCode || (isDemoOrMockPatient ? 'MED-7892' : '')
          }
          existingEmails={existingInviteEmails}
          onInviteMember={handleInviteMember}
          patientName={patientName}
        />

        {/* Explicit Confirmation Dialog for Caregiver Dose Resolution */}
        {pendingResolution && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setPendingResolution(null);
            }}
          >
            <div
              ref={resolutionDialogRef}
              tabIndex={-1}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="dose-resolution-confirm-title"
              className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-card bg-surface border border-slate-200 shadow-2xl p-6 space-y-4"
            >
              <h2
                id="dose-resolution-confirm-title"
                className="text-lg font-bold text-ink-primary"
              >
                {pendingResolution.action === 'taken'
                  ? 'Confirm Dose as Taken?'
                  : 'Confirm Dose as Missed?'}
              </h2>
              <p className="text-sm text-ink-secondary leading-relaxed">
                This updates <strong>{patientName}</strong>&apos;s adherence record for{' '}
                <strong>
                  {pendingResolution.dose.medicationName} ({pendingResolution.dose.dosage})
                </strong>{' '}
                scheduled at{' '}
                <strong>
                  {formatTimestampInTimezone(
                    pendingResolution.dose.scheduledTime,
                    patientTimeZone
                  )}
                </strong>
                .
              </p>
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setPendingResolution(null)}
                  className="min-h-touch px-4 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-focus"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const { dose, action } = pendingResolution;
                    setPendingResolution(null);
                    if (action === 'taken') {
                      void handleMarkResolved(dose.id);
                    } else {
                      void handleMarkMissed(dose.id);
                    }
                  }}
                  className={`min-h-[44px] px-4 py-2 rounded-btn text-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-offset-2 ${
                    pendingResolution.action === 'taken'
                      ? 'bg-brand-teal hover:bg-brand-teal/90 focus:ring-brand-teal'
                      : 'bg-red-600 hover:bg-red-700 focus:ring-red-600'
                  }`}
                >
                  {pendingResolution.action === 'taken'
                    ? 'Confirm Taken'
                    : 'Confirm Missed'}
                </button>
              </div>
            </div>
          </div>
        )}
        </>
      )}
      </div>
    </AppShell>
  );
}

export default CaregiverDashboard;
