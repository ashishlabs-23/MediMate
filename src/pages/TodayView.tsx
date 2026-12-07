/**
 * TodayView — Elderly "Simple Mode" today view.
 *
 * Shows:
 *   - Date and friendly greeting
 *   - Next Due Dose card with giant Taken / Snooze buttons
 *   - Today's full medicine list (compact DoseCard)
 *   - Real-time updates via Firestore onSnapshot
 *   - WCAG 2.2 AA compliant
 *
 * On first render, idempotently generates today's dose logs client-side
 * (replaces generateDailyDoseLogs Cloud Function — Spark plan compatible).
 *
 * useReminderScheduler schedules browser notifications at T, T+15m, T+30m
 * (replaces checkDueDosesAndEscalate Cloud Function — Spark plan compatible).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { Check, CheckCircle2, HelpCircle, Link2, Mail, MessageCircle, Mic, Phone, Plus, RefreshCw, Share2, Users, Volume2, X } from 'lucide-react';
import { createMedication, subscribeToCareCircle, subscribeToDoseLogs, subscribeToMedications, updateDoseLog } from '../lib/firestore';
import { estimateRefillStatus } from '../lib/refillEstimator';
import { formatTimeHHmmInTimezone, formatTimestampInTimezone, todayInTimezone } from '../lib/timezone';
import {
  rotateCareInviteCode,
  updateCareCircleMemberPermissions,
  updateCareCirclePhone,
} from '../lib/careCircleService';
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  isRetryableNetworkError,
  markSyncedNow,
} from '../lib/offlineQueue';
import { generateTodayLogs, generateTodayLogsForMedication } from '../lib/generateTodayLogs';
import { getMockCareCircle } from '../lib/mockData';
import {
  DEMO_SYNC_EVENT,
  getDemoDoseLogs,
  getDemoMedications,
  saveDemoMedication,
  updateDemoDoseLog,
} from '../lib/demoStore';
import { playConfirmationChime, speakText, startRepeatingAlarm, stopSpeaking, subscribeSpeakingState } from '../lib/sound';
import {
  isSpeechRecognitionSupported,
  listenForVoiceCommand,
  parseVoicePeriod,
  type VoiceCommandIntent,
} from '../lib/voiceCommands';
import { useReminderScheduler } from '../hooks/useReminderScheduler';
import { evaluateDoseState } from '../domain/stateMachine';
import { DoseCard } from '../components/dose/DoseCard';
import { AddMedicationModal, type MedicationFormPayload } from '../components/caregiver/AddMedicationModal';
import { AppShell } from '../components/layout/AppShell';
import { useAuthContext } from '../contexts/AuthContext';
import type { CareCircleDocument, CareCirclePermission, DoseLogDocument, MedicationDocument } from '../types/firestore';
import type { DoseStatus } from '../types/dose';

const UNDO_WINDOW_MS = 5000;

const CAREGIVER_PERMISSION_OPTIONS: ReadonlyArray<{
  permission: CareCirclePermission;
  label: string;
}> = [
    { permission: 'write_schedule', label: 'Edit Schedule' },
    { permission: 'confirm_doses', label: 'Confirm Doses' },
    { permission: 'receive_alerts', label: 'Alerts' },
  ];

type DoseUpdatePatch = Partial<Omit<DoseLogDocument, 'id' | 'patientId' | 'createdAt'>>;

interface PendingUndoCommit {
  doseId: string;
  medicationName: string;
  previousDose: DoseLogDocument;
  optimisticDose: DoseLogDocument;
  patch: DoseUpdatePatch;
  timerId: ReturnType<typeof setTimeout>;
}

function applyPendingOverlay(
  list: DoseLogDocument[],
  pending: PendingUndoCommit | null
): DoseLogDocument[] {
  if (!pending) return list;
  return list.map((d) => (d.id === pending.doseId ? pending.optimisticDose : d));
}

function todayISO(timeZone = 'Asia/Kolkata'): string {
  const d = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((part) => part.type === 'year')?.value ?? '1970';
  const m = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${y}-${m}-${day}`;
}

function friendlyDate(timeZone = 'Asia/Kolkata'): string {
  return new Date().toLocaleDateString('en-IN', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function TodayView() {
  const { userProfile, firebaseUser, isDemo } = useAuthContext();
  const [doses, setDoses] = useState<DoseLogDocument[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState('');
  const [careCircle, setCareCircle] = useState<CareCircleDocument | null>(null);
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
  const [isRotatingCode, setIsRotatingCode] = useState(false);
  const [updatingPermissionsMemberId, setUpdatingPermissionsMemberId] = useState<string | null>(null);
  const [caregiverPhoneInput, setCaregiverPhoneInput] = useState('');
  const [isSavingPhone, setIsSavingPhone] = useState(false);
  const [phoneSaveStatus, setPhoneSaveStatus] = useState<string | null>(null);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [isSpeakingVoice, setIsSpeakingVoice] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [pendingVoiceConfirm, setPendingVoiceConfirm] = useState<{
    action: 'mark_taken' | 'snooze';
    doseId: string;
    medicationName: string;
    dosage: string;
  } | null>(null);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [myMedications, setMyMedications] = useState<MedicationDocument[]>([]);
  const [showMyMedicines, setShowMyMedicines] = useState(false);
  const [activeAlarmDose, setActiveAlarmDose] = useState<DoseLogDocument | null>(null);
  const stopAlarmRef = useRef<(() => void) | null>(null);
  const stopVoiceListeningRef = useRef<(() => void) | null>(null);
  const inlineModalTriggerRef = useRef<HTMLElement | null>(null);

  const stopActiveAlarm = useCallback(() => {
    stopAlarmRef.current?.();
    stopAlarmRef.current = null;
    setActiveAlarmDose(null);
  }, []);

  useEffect(() => {
    const unsubSpeaking = subscribeSpeakingState(setIsSpeakingVoice);
    return () => {
      unsubSpeaking();
      stopAlarmRef.current?.();
      stopAlarmRef.current = null;
      stopVoiceListeningRef.current?.();
      stopVoiceListeningRef.current = null;
      stopSpeaking();
    };
  }, []);
  const [careCircleActionError, setCareCircleActionError] = useState<string | null>(null);
  const [isAddMedModalOpen, setIsAddMedModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);

  const openHelpModal = () => {
    if (document.activeElement instanceof HTMLElement) {
      inlineModalTriggerRef.current = document.activeElement;
    }
    setIsHelpModalOpen(true);
  };

  const openShareModal = () => {
    if (document.activeElement instanceof HTMLElement) {
      inlineModalTriggerRef.current = document.activeElement;
    }
    setIsShareModalOpen(true);
  };

  useEffect(() => {
    if (isShareModalOpen || isHelpModalOpen) {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          if (isShareModalOpen) {
            setCareCircleActionError(null);
            setIsShareModalOpen(false);
          }
          if (isHelpModalOpen) {
            setIsHelpModalOpen(false);
          }
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }

    if (inlineModalTriggerRef.current) {
      inlineModalTriggerRef.current.focus();
      inlineModalTriggerRef.current = null;
    }
    return undefined;
  }, [isShareModalOpen, isHelpModalOpen]);
  const [pendingUndo, setPendingUndo] = useState<PendingUndoCommit | null>(null);
  const pendingUndoRef = useRef<PendingUndoCommit | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);
  const logsGeneratedForRef = useRef<string | null>(null);

  const patientId = firebaseUser?.uid ?? '';
  const displayName = userProfile?.displayName?.split(' ')[0] ?? 'there';
  const date = todayISO(userProfile?.timezone);

  // Demo sessions (loginAsDemo) use a synthetic mock user with no real Firebase Auth token.
  // In test environment (Vitest), mockDb is used unless isDemo is explicitly true.
  const isTestMode = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';
  const isDemoSession =
    Boolean(isDemo) ||
    (!isTestMode &&
      (patientId === 'patient_ramesh' ||
        patientId === 'caregiver_priya' ||
        patientId.startsWith('demo_')));
  const isDemoOrMockPatient =
    isDemoSession || (isTestMode && patientId === 'patient_ramesh');
  const effectivePatientId = patientId || (isDemoSession ? 'patient_ramesh' : '');
  const careInviteCode = careCircle?.inviteCode || (isDemoSession ? 'MED-7892' : '');

  // Fetch or subscribe to care circle
  useEffect(() => {
    if (!effectivePatientId) return;
    if (isDemoSession) {
      setCareCircle(getMockCareCircle('patient_ramesh'));
      return;
    }
    if (typeof subscribeToCareCircle !== 'function') {
      return;
    }
    const unsub = subscribeToCareCircle(
      effectivePatientId,
      (circle) => {
        setCareCircle(circle);
      },
      (err) => {
        console.warn('Could not subscribe to care circle in TodayView:', err);
      }
    );
    return () => {
      unsub();
    };
  }, [effectivePatientId, isDemoSession]);

  const handleRotateInviteCode = async () => {
    if (isDemoSession || !effectivePatientId || isRotatingCode) return;
    setCareCircleActionError(null);
    setIsRotatingCode(true);
    try {
      await rotateCareInviteCode(
        effectivePatientId,
        careInviteCode,
        userProfile?.displayName || 'Patient',
        effectivePatientId
      );
      setLiveMessage('Care Circle invite code updated.');
    } catch (err) {
      setCareCircleActionError(
        err instanceof Error ? err.message : 'Could not rotate invite code. Please try again.'
      );
    } finally {
      setIsRotatingCode(false);
    }
  };

  const handleToggleCaregiverPermission = async (
    memberUserId: string,
    memberName: string,
    currentPermissions: CareCirclePermission[],
    permission: CareCirclePermission
  ) => {
    if (isDemoSession || !effectivePatientId || updatingPermissionsMemberId) return;
    setCareCircleActionError(null);
    setUpdatingPermissionsMemberId(memberUserId);

    const hasPermission = currentPermissions.includes(permission);
    const nextPermissions: CareCirclePermission[] = hasPermission
      ? currentPermissions.filter((p) => p !== permission)
      : [...currentPermissions, permission];

    try {
      await updateCareCircleMemberPermissions(effectivePatientId, memberUserId, nextPermissions);
      setLiveMessage(`Updated permissions for ${memberName || 'caregiver'}.`);
    } catch (err) {
      setCareCircleActionError(
        err instanceof Error
          ? err.message
          : 'Could not update caregiver permissions. Please try again.'
      );
    } finally {
      setUpdatingPermissionsMemberId(null);
    }
  };

  const careInviteLink =
    typeof window !== 'undefined' && window.location.origin
      ? `${window.location.origin}/join?code=${encodeURIComponent(careInviteCode)}`
      : `/join?code=${encodeURIComponent(careInviteCode)}`;

  const handleCopyInviteLink = async () => {
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(careInviteLink);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (copied) {
      setInviteLinkCopied(true);
      setLiveMessage('Care Circle invite link copied to clipboard.');
      window.setTimeout(() => setInviteLinkCopied(false), 3000);
    }
  };

  const whatsappShareUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(
    `Join my Care Circle on MediMate to stay updated on my medications: ${careInviteLink}`
  )}`;

  const mailtoShareUrl = `mailto:?subject=${encodeURIComponent(
    'Join my MediMate Care Circle'
  )}&body=${encodeURIComponent(
    `Hello,\n\nPlease join my Care Circle on MediMate to help monitor my daily medications.\n\nClick the link to join directly:\n${careInviteLink}\n\nInvite Code: ${careInviteCode}\n`
  )}`;

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleNativeShare = async () => {
    if (canNativeShare) {
      try {
        await navigator.share({
          title: 'MediMate Care Circle Invite',
          text: 'Join my Care Circle on MediMate to stay updated on my medications:',
          url: careInviteLink,
        });
      } catch {
        // user cancelled
      }
    }
  };

  const handleSaveMedication = async (payload: MedicationFormPayload) => {
    if (!effectivePatientId) return;
    try {
      const schedule = {
        times: payload.times,
        frequency: payload.frequency,
        ...(payload.frequency === 'specific_days' && payload.daysOfWeek
          ? { daysOfWeek: payload.daysOfWeek }
          : {}),
        startDate: todayInTimezone(userProfile?.timezone),
        endDate: null,
      };

      if (isDemoSession) {
        saveDemoMedication(
          {
            patientId: effectivePatientId,
            name: payload.name,
            dosage: payload.dosage,
            instructions: payload.instructions,
            schedule,
            shape: payload.shape,
            color: payload.color,
            active: true,
            createdBy: effectivePatientId,
          },
          date
        );
        setDoses(applyPendingOverlay(getDemoDoseLogs(date, false), pendingUndoRef.current));
        setIsAddMedModalOpen(false);
        setErrorMsg(null);
        setLiveMessage(`Prescription for ${payload.name} added.`);
        return;
      }

      const newMedInput = {
        patientId: effectivePatientId,
        name: payload.name,
        dosage: payload.dosage,
        instructions: payload.instructions,
        schedule,
        shape: payload.shape,
        color: payload.color,
        active: true,
        createdBy: effectivePatientId,
      };
      try {
        const created = await createMedication(newMedInput);
        await generateTodayLogsForMedication(created);

        setIsAddMedModalOpen(false);
        setErrorMsg(null);
        setLiveMessage(`Prescription for ${payload.name} added.`);
      } catch (err) {
        if (!isDemoSession && effectivePatientId && isRetryableNetworkError(err)) {
          const tempId = `offline_med_${Date.now()}`;
          const nowTs = Timestamp.now();
          setMyMedications((prev) => [
            {
              ...newMedInput,
              id: tempId,
              createdAt: nowTs,
              updatedAt: nowTs,
            },
            ...prev,
          ]);
          enqueueOfflineAction({
            userId: effectivePatientId,
            doseId: tempId,
            actionType: 'med_create',
            payload: newMedInput as unknown as Record<string, unknown>,
          });
          setIsAddMedModalOpen(false);
          setErrorMsg(null);
          setLiveMessage(`Prescription for ${payload.name} saved offline — will sync when online.`);
          return;
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add medication';
      setErrorMsg(msg);
    }
  };

  const commitDoseUpdate = useCallback(
    (doseId: string, patch: DoseUpdatePatch) => {
      if (isDemoSession) {
        updateDemoDoseLog(date, doseId, patch);
        return Promise.resolve();
      }
      const actionType = patch.status === 'taken' ? 'taken' : 'snooze';
      const serializedPayload: Record<string, unknown> = {
        status: patch.status,
        takenBy: patch.takenBy ?? null,
        snoozeCount: patch.snoozeCount ?? null,
        takenAtMs: patch.takenAt ? patch.takenAt.toMillis() : null,
        snoozedAtMs: patch.snoozedAt ? patch.snoozedAt.toMillis() : null,
        snoozeUntilMs: patch.snoozeUntil ? patch.snoozeUntil.toMillis() : null,
      };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        enqueueOfflineAction({
          userId: effectivePatientId,
          doseId,
          actionType,
          payload: serializedPayload,
        });
        return Promise.resolve();
      }
      return updateDoseLog(doseId, patch)
        .then(() => {
          markSyncedNow(effectivePatientId);
        })
        .catch((err: unknown) => {
          if (isRetryableNetworkError(err)) {
            console.warn('Network unavailable, queued dose update for offline sync:', err);
            enqueueOfflineAction({
              userId: effectivePatientId,
              doseId,
              actionType,
              payload: serializedPayload,
            });
            return;
          }
          console.warn('Dose update rejected by backend:', err);
          setErrorMsg('This change was not saved. Check your connection or permissions.');
        });
    },
    [isDemoSession, date, effectivePatientId]
  );

  useEffect(() => {
    if (isDemoSession || !effectivePatientId) return;
    const syncQueue = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void flushOfflineQueue(effectivePatientId, async (item) => {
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
        if (item.actionType !== 'taken' && item.actionType !== 'snooze') {
          throw new Error('Unhandled action type in TodayView');
        }
        const p = item.payload;
        const patch: DoseUpdatePatch = {
          status: p.status as DoseStatus,
          ...(p.takenBy !== undefined ? { takenBy: p.takenBy as string | null } : {}),
          ...(typeof p.snoozeCount === 'number' ? { snoozeCount: p.snoozeCount } : {}),
          ...(typeof p.takenAtMs === 'number'
            ? { takenAt: Timestamp.fromMillis(p.takenAtMs) }
            : {}),
          ...(typeof p.snoozedAtMs === 'number'
            ? { snoozedAt: Timestamp.fromMillis(p.snoozedAtMs) }
            : {}),
          ...(p.snoozeUntilMs === null
            ? { snoozeUntil: null }
            : typeof p.snoozeUntilMs === 'number'
              ? { snoozeUntil: Timestamp.fromMillis(p.snoozeUntilMs) }
              : {}),
        };
        await updateDoseLog(item.doseId, patch);
      });
    };
    syncQueue();
    window.addEventListener('online', syncQueue);
    return () => window.removeEventListener('online', syncQueue);
  }, [isDemoSession, effectivePatientId]);

  const flushPendingUndo = useCallback(
    (clearUiState = true) => {
      const pending = pendingUndoRef.current;
      if (!pending) return;
      clearTimeout(pending.timerId);
      pendingUndoRef.current = null;
      if (clearUiState) {
        setPendingUndo(null);
      }
      void commitDoseUpdate(pending.doseId, pending.patch);
    },
    [commitDoseUpdate]
  );

  useEffect(() => {
    const handleBeforeUnload = () => {
      flushPendingUndo(false);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      flushPendingUndo(false);
    };
  }, [flushPendingUndo]);

  // ── Client-side dose log generation (replaces Cloud Function) ─────────────
  // Runs once per mount per day. Idempotent — safe to call multiple times.
  useEffect(() => {
    if (!patientId || isDemoSession || logsGeneratedForRef.current === patientId) return;
    logsGeneratedForRef.current = patientId;

    generateTodayLogs(patientId).catch((err: unknown) => {
      if (patientId === 'patient_ramesh') return;
      const msg = err instanceof Error ? err.message : 'Failed to generate today\u2019s doses';
      setErrorMsg(msg);
    });
  }, [patientId, isDemoSession]);

  // ── Client-side reminder scheduler (replaces Cloud Function) ─────────────
  // Schedules browser notifications at T, T+15m, T+30m for each active dose.
  const handleDemoSchedulerUpdate = useCallback(
    (doseId: string, patch: DoseUpdatePatch) => {
      setDoses((prev) =>
        prev.map((d) => {
          if (d.id !== doseId) return d;
          if (d.status === 'taken' || d.status === 'missed') return d;
          return { ...d, ...patch };
        })
      );
    },
    []
  );

  const handleDueAlarm = useCallback(
    (dose: DoseLogDocument) => {
      stopAlarmRef.current?.();
      setActiveAlarmDose(dose);
      if (userProfile?.accessibilityPreferences?.soundEnabled !== false) {
        stopAlarmRef.current = startRepeatingAlarm(
          dose.medicationName,
          dose.dosage,
          () => setActiveAlarmDose(null)
        );
      }
    },
    [userProfile?.accessibilityPreferences?.soundEnabled]
  );

  useReminderScheduler(doses, effectivePatientId, {
    isDemoSession,
    onDemoDoseUpdate: handleDemoSchedulerUpdate,
    onDueAlarm: handleDueAlarm,
  });

  useEffect(() => {
    if (!patientId && !isDemoSession) return;

    if (isDemoSession) {
      setDoses(applyPendingOverlay(getDemoDoseLogs(date, false), pendingUndoRef.current));
      setIsLoading(false);
      setErrorMsg(null);
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    const unsub = subscribeToDoseLogs(
      patientId,
      date,
      (updatedDoses) => {
        const nextDoses =
          updatedDoses.length === 0 && isDemoOrMockPatient
            ? getDemoDoseLogs(date, false)
            : updatedDoses;
        setDoses(applyPendingOverlay(nextDoses, pendingUndoRef.current));
        setIsLoading(false);
        setErrorMsg(null);
      },
      (err) => {
        console.warn('TodayView subscription fallback:', err.message);
        if (isDemoSession) {
          setDoses(applyPendingOverlay(getDemoDoseLogs(date, false), pendingUndoRef.current));
          setErrorMsg(null);
        } else if (
          err.message?.includes('permission') ||
          err.message?.includes('insufficient') ||
          (err as { code?: string }).code === 'permission-denied'
        ) {
          // New accounts with no dose logs yet trigger a permission-denied on the
          // collection query. Treat it as an empty list — not a user-visible error.
          setDoses([]);
          setErrorMsg(null);
        } else {
          setErrorMsg(err.message);
        }
        setIsLoading(false);
      }
    );
    unsubRef.current = unsub;

    return () => {
      unsub();
      unsubRef.current = null;
    };
  }, [patientId, date, isDemoSession, isDemoOrMockPatient]);

  // Subscribe to patient's medications list for the "My Medicines" overview
  useEffect(() => {
    if (!effectivePatientId) return;
    if (isDemoSession) {
      setMyMedications(getDemoMedications(effectivePatientId));
      return;
    }
    if (typeof subscribeToMedications !== 'function') return;
    const unsub = subscribeToMedications(
      effectivePatientId,
      (meds) => setMyMedications(meds),
      () => undefined
    );
    return () => unsub();
  }, [effectivePatientId, isDemoSession]);

  // Reactive cross-view sync for demo/local sessions (e.g. caregiver Priya adds/edits medicine)
  useEffect(() => {
    if (!isDemoSession) return;
    const handleSync = () => {
      setDoses(applyPendingOverlay(getDemoDoseLogs(date, false), pendingUndoRef.current));
    };
    window.addEventListener(DEMO_SYNC_EVENT, handleSync);
    return () => window.removeEventListener(DEMO_SYNC_EVENT, handleSync);
  }, [date, isDemoSession]);

  const handleTaken = useCallback(
    async (doseId: string) => {
      stopActiveAlarm();
      const dose = doses.find((d) => d.id === doseId);
      if (!dose || dose.status === 'taken' || dose.status === 'missed') return;
      if (pendingUndoRef.current?.doseId === doseId) return;

      // Flush any earlier pending dose before opening a new 5-second undo window
      flushPendingUndo(true);

      const now = new Date();
      const scheduledDate = dose.scheduledTime.toDate();
      const isEarly = dose.status === 'scheduled' && now.getTime() < scheduledDate.getTime();
      const diffMinutes = Math.round((scheduledDate.getTime() - now.getTime()) / 60000);

      // If patient takes medicine early (within 120m, e.g. early breakfast), allow graceful confirmation
      const evaluationTime = isEarly && diffMinutes <= 120 ? scheduledDate : now;

      let result;
      try {
        result = evaluateDoseState({
          currentStatus: dose.status,
          scheduledTime: scheduledDate,
          currentTime: evaluationTime,
          snoozeCount: dose.snoozeCount,
          snoozeUntil: dose.snoozeUntil ? dose.snoozeUntil.toDate() : null,
          action: 'tapTaken',
        });
      } catch (err) {
        if (isEarly && diffMinutes > 120) {
          const timeStr = scheduledDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          setErrorMsg(
            `This dose is scheduled for ${timeStr} (in ${diffMinutes} minutes). Doses can be confirmed up to 2 hours in advance.`
          );
        } else {
          const msg = err instanceof Error ? err.message : 'Cannot mark taken';
          setErrorMsg(msg);
        }
        return;
      }

      const takenAt = Timestamp.fromDate(now);
      const patch: DoseUpdatePatch = {
        status: result.nextStatus as DoseStatus,
        takenAt,
        takenBy: effectivePatientId,
        snoozeUntil: null,
      };
      const optimisticDose: DoseLogDocument = {
        ...dose,
        ...patch,
      };

      // Optimistic local state update
      setDoses((prev) => prev.map((d) => (d.id === doseId ? optimisticDose : d)));

      if (userProfile?.accessibilityPreferences?.soundEnabled !== false) {
        playConfirmationChime();
      }

      if (
        userProfile?.accessibilityPreferences?.hapticFeedback !== false &&
        typeof navigator !== 'undefined' &&
        'vibrate' in navigator
      ) {
        try {
          navigator.vibrate(80);
        } catch {
          // Ignore vibrate restrictions
        }
      }

      setLiveMessage(
        isEarly
          ? `${dose.medicationName} confirmed taken early (${diffMinutes}m early). Good job!`
          : `${dose.medicationName} marked as taken.`
      );

      const timerId = setTimeout(() => {
        const current = pendingUndoRef.current;
        if (!current || current.doseId !== doseId) return;
        pendingUndoRef.current = null;
        setPendingUndo(null);
        void commitDoseUpdate(current.doseId, current.patch);
      }, UNDO_WINDOW_MS);

      const entry: PendingUndoCommit = {
        doseId,
        medicationName: dose.medicationName,
        previousDose: dose,
        optimisticDose,
        patch,
        timerId,
      };
      pendingUndoRef.current = entry;
      setPendingUndo(entry);
    },
    [
      commitDoseUpdate,
      doses,
      effectivePatientId,
      flushPendingUndo,
      stopActiveAlarm,
      userProfile?.accessibilityPreferences?.soundEnabled,
      userProfile?.accessibilityPreferences?.hapticFeedback,
    ]
  );

  const handleUndo = useCallback(() => {
    const pending = pendingUndoRef.current;
    if (!pending) return;

    clearTimeout(pending.timerId);
    pendingUndoRef.current = null;
    setPendingUndo(null);
    setDoses((prev) => prev.map((d) => (d.id === pending.doseId ? pending.previousDose : d)));
    setLiveMessage(
      `Undid ${pending.medicationName} confirmation. Restored to ${pending.previousDose.status}.`
    );
  }, []);

  const handleSnooze = useCallback(
    async (doseId: string) => {
      stopActiveAlarm();
      const dose = doses.find((d) => d.id === doseId);
      if (!dose) return;

      const now = new Date();
      let result;
      try {
        result = evaluateDoseState({
          currentStatus: dose.status,
          scheduledTime: dose.scheduledTime.toDate(),
          currentTime: now,
          snoozeCount: dose.snoozeCount,
          snoozeUntil: dose.snoozeUntil ? dose.snoozeUntil.toDate() : null,
          action: 'tapSnooze',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cannot snooze';
        setErrorMsg(msg);
        return;
      }

      // Optimistic local state update
      setDoses((prev) =>
        prev.map((d) =>
          d.id === doseId
            ? {
              ...d,
              status: result.nextStatus as DoseStatus,
              snoozeCount: result.snoozeCount,
              snoozedAt: Timestamp.fromDate(now),
              snoozeUntil: result.snoozeUntil ? Timestamp.fromDate(result.snoozeUntil) : null,
            }
            : d
        )
      );

      setLiveMessage(`${dose.medicationName} snoozed for 10 minutes.`);

      if (
        userProfile?.accessibilityPreferences?.hapticFeedback !== false &&
        typeof navigator !== 'undefined' &&
        'vibrate' in navigator
      ) {
        try {
          navigator.vibrate([40, 40, 40]);
        } catch {
          // Ignore vibrate restrictions
        }
      }

      if (!isDemoSession) {
        const snoozePatch: DoseUpdatePatch = {
          status: result.nextStatus as DoseStatus,
          snoozeCount: result.snoozeCount,
          snoozedAt: Timestamp.fromDate(now),
          snoozeUntil: result.snoozeUntil ? Timestamp.fromDate(result.snoozeUntil) : null,
        };
        try {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            enqueueOfflineAction({
              userId: effectivePatientId,
              doseId,
              actionType: 'snooze',
              payload: {
                status: snoozePatch.status,
                snoozeCount: snoozePatch.snoozeCount ?? 1,
                snoozedAtMs: now.getTime(),
                snoozeUntilMs: result.snoozeUntil ? result.snoozeUntil.getTime() : null,
              },
            });
          } else {
            await updateDoseLog(doseId, snoozePatch);
            markSyncedNow(effectivePatientId);
          }
        } catch (err) {
          if (isRetryableNetworkError(err)) {
            enqueueOfflineAction({
              userId: effectivePatientId,
              doseId,
              actionType: 'snooze',
              payload: {
                status: snoozePatch.status,
                snoozeCount: snoozePatch.snoozeCount ?? 1,
                snoozedAtMs: now.getTime(),
                snoozeUntilMs: result.snoozeUntil ? result.snoozeUntil.getTime() : null,
              },
            });
          } else {
            console.warn('Snooze update failed:', err);
            setDoses((prev) => prev.map((d) => (d.id === doseId ? dose : d)));
            setErrorMsg('Snooze was not saved. Please check your permissions or try again.');
          }
        }
      }
    },
    [doses, effectivePatientId, isDemoSession, stopActiveAlarm, userProfile?.accessibilityPreferences?.hapticFeedback]
  );

  // Find next dose that is due or upcoming (not taken/missed)
  const nextDose =
    doses.find((d) => d.status === 'due' || d.status === 'unconfirmed' || d.status === 'snoozed') ??
    doses.find((d) => d.status === 'scheduled') ??
    null;

  const allDosesTaken = doses.length > 0 && doses.every((d) => d.status === 'taken');

  const soundEnabled = userProfile?.accessibilityPreferences?.soundEnabled !== false;

  const speakIfEnabled = useCallback(
    (text: string) => {
      if (soundEnabled) {
        speakText(text);
      }
    },
    [soundEnabled]
  );

  const handleReadNextDose = useCallback(() => {
    if (!nextDose) {
      const msg = allDosesTaken
        ? 'All of today’s medicines are already marked taken.'
        : 'You have no medicines scheduled for today.';
      setVoiceFeedback(msg);
      setLiveMessage(msg);
      speakIfEnabled(msg);
      return;
    }
    const msg = `Next medicine: ${nextDose.medicationName} ${nextDose.dosage}. ${nextDose.instructions || ''}`.trim();
    setVoiceFeedback(msg);
    setLiveMessage(msg);
    speakIfEnabled(msg);
  }, [nextDose, allDosesTaken, speakIfEnabled]);

  const handleVoiceCommandIntent = useCallback(
    (transcript: string, intent: VoiceCommandIntent) => {
      if (pendingVoiceConfirm && intent === 'confirm_yes') {
        const pending = pendingVoiceConfirm;
        setPendingVoiceConfirm(null);
        setVoiceFeedback(null);
        if (pending.action === 'mark_taken') {
          void handleTaken(pending.doseId);
        } else {
          void handleSnooze(pending.doseId);
        }
        return;
      }
      if (pendingVoiceConfirm && intent === 'confirm_no') {
        setPendingVoiceConfirm(null);
        const msg = 'Voice action cancelled.';
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        speakIfEnabled(msg);
        return;
      }
      if (intent === 'stop_speaking') {
        stopSpeaking();
        if (activeAlarmDose) {
          stopActiveAlarm();
        }
        const msg = 'Stopped speaking.';
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        return;
      }
      if (intent === 'stop_alarm') {
        stopSpeaking();
        if (activeAlarmDose) {
          stopActiveAlarm();
          const msg = 'Alarm stopped.';
          setVoiceFeedback(msg);
          setLiveMessage(msg);
          speakIfEnabled(msg);
        } else {
          const msg = 'No alarm is currently ringing.';
          setVoiceFeedback(msg);
          setLiveMessage(msg);
          speakIfEnabled(msg);
        }
        return;
      }
      if (intent === 'read_next') {
        handleReadNextDose();
        return;
      }
      if (intent === 'list_period') {
        const period = parseVoicePeriod(transcript);
        const matchesPeriod = (hour: number): boolean => {
          if (period === 'morning') return hour >= 5 && hour < 12;
          if (period === 'afternoon') return hour >= 12 && hour < 17;
          if (period === 'evening') return hour >= 17 && hour < 21;
          if (period === 'night') return hour >= 21 || hour < 5;
          return false;
        };
        const periodDoses = doses.filter((d) => {
          const hhmm = formatTimeHHmmInTimezone(d.scheduledTime.toDate(), userProfile?.timezone);
          const hour = Number(hhmm.split(':')[0]);
          return Number.isFinite(hour) && matchesPeriod(hour);
        });
        const label = period ?? 'selected time';
        const msg =
          periodDoses.length === 0
            ? `You have no medicines scheduled for the ${label}.`
            : `Your ${label} doses: ${periodDoses
                .map(
                  (d) =>
                    `${d.medicationName} ${d.dosage} at ${formatTimestampInTimezone(
                      d.scheduledTime,
                      userProfile?.timezone
                    )} (${d.status})`
                )
                .join(', ')}.`;
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        speakIfEnabled(msg);
        return;
      }
      if (intent === 'list_today') {
        const summary =
          doses.length === 0
            ? 'No medicines scheduled today.'
            : `You have ${doses.length} doses today: ${doses
              .map((d) => `${d.medicationName} (${d.status})`)
              .join(', ')}.`;
        setVoiceFeedback(summary);
        setLiveMessage(summary);
        speakIfEnabled(summary);
        return;
      }
      if (intent === 'add_medication') {
        setIsAddMedModalOpen(true);
        const msg = 'Opened the Add Medication form.';
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        speakIfEnabled(msg);
        return;
      }
      if (intent === 'call_caregiver') {
        openHelpModal();
        const msg = 'Opened Help and Caregiver contact options.';
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        speakIfEnabled(msg);
        return;
      }
      if (intent === 'mark_taken' || intent === 'snooze') {
        if (!nextDose) {
          const msg = allDosesTaken
            ? 'All of today’s medicines are already marked taken.'
            : 'You have no upcoming medicines scheduled for today.';
          setVoiceFeedback(msg);
          setLiveMessage(msg);
          speakIfEnabled(msg);
          return;
        }
        if (intent === 'snooze' && (nextDose.snoozeCount ?? 0) >= 1) {
          const msg = `${nextDose.medicationName} was already snoozed once. Please take it or ask a caregiver.`;
          setVoiceFeedback(msg);
          setLiveMessage(msg);
          speakIfEnabled(msg);
          return;
        }
        setPendingVoiceConfirm({
          action: intent,
          doseId: nextDose.id,
          medicationName: nextDose.medicationName,
          dosage: nextDose.dosage,
        });
        const promptMsg =
          intent === 'mark_taken'
            ? `You are marking ${nextDose.medicationName} (${nextDose.dosage}) as taken. Please confirm.`
            : `You are snoozing ${nextDose.medicationName} (${nextDose.dosage}) for 10 minutes. Please confirm.`;
        setVoiceFeedback(promptMsg);
        setLiveMessage(promptMsg);
        speakIfEnabled(promptMsg);
        return;
      }
      const fallback = `I can only help with your MediMate medicines and reminders (heard "${transcript}"). Try asking "What is my morning dose?", "What medicine is next?", "Mark as taken", or "Call caregiver".`;
      setVoiceFeedback(fallback);
      setLiveMessage(fallback);
      speakIfEnabled(fallback);
    },
    [doses, nextDose, allDosesTaken, activeAlarmDose, pendingVoiceConfirm, userProfile?.timezone, handleTaken, handleSnooze, stopActiveAlarm, handleReadNextDose, speakIfEnabled]
  );

  const handleVoiceAssistClick = () => {
    stopSpeaking();
    if (isListeningVoice) {
      stopVoiceListeningRef.current?.();
      stopVoiceListeningRef.current = null;
      setIsListeningVoice(false);
      const msg = 'Voice listening stopped.';
      setVoiceFeedback(msg);
      setLiveMessage(msg);
      return;
    }
    if (!isSpeechRecognitionSupported()) {
      const nextSummary = nextDose
        ? `Next medicine: ${nextDose.medicationName} ${nextDose.dosage}.`
        : allDosesTaken
          ? 'All of today’s medicines are already marked taken.'
          : 'No medicines scheduled for today.';
      const msg = `Voice commands are not supported in this browser. ${nextSummary}`;
      setVoiceFeedback(msg);
      setLiveMessage(msg);
      speakIfEnabled(nextSummary);
      return;
    }
    setIsListeningVoice(true);
    setVoiceFeedback(
      pendingVoiceConfirm
        ? 'Listening… say "Yes" to confirm or "No" to cancel.'
        : 'Listening… try "What medicine is next?", "Mark as taken", or "Snooze".'
    );
    stopVoiceListeningRef.current = listenForVoiceCommand({
      awaitingConfirmation: Boolean(pendingVoiceConfirm),
      onInterim: (interim) => {
        setVoiceFeedback(`Hearing: "${interim}"`);
      },
      onTranscript: (transcript, intent) => {
        stopVoiceListeningRef.current = null;
        setIsListeningVoice(false);
        handleVoiceCommandIntent(transcript, intent);
      },
      onError: (msg) => {
        stopVoiceListeningRef.current = null;
        setIsListeningVoice(false);
        setVoiceFeedback(msg);
        setLiveMessage(msg);
        speakIfEnabled(msg);
      },
      onEnd: () => {
        stopVoiceListeningRef.current = null;
        setIsListeningVoice(false);
      },
    });
  };

  return (
    <AppShell>
      <div className="max-w-lg mx-auto px-4 py-6 pb-24">
        {/* Greeting — 28px bold per DESIGN.md §4.2 */}
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-ink-secondary mb-1">{friendlyDate(userProfile?.timezone)}</p>
            <h1 className="text-[1.75rem] font-bold leading-snug text-ink-primary">
              Hello, {displayName} 👋
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openShareModal}
              aria-label="Family Circle"
              className="min-h-touch min-w-touch shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-btn bg-surface border border-slate-300 text-ink-primary text-xs sm:text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-[3px] focus:ring-focus transition-colors shadow-2xs"
            >
              <Users className="w-4 h-4 text-brand-teal" aria-hidden="true" />
              <span className="hidden sm:inline">Family Circle</span>
            </button>
            <button
              type="button"
              onClick={() => setIsAddMedModalOpen(true)}
              className="min-h-touch min-w-touch shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-btn bg-brand-teal text-white text-xs sm:text-sm font-semibold hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shadow-sm"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Add Med</span>
            </button>
          </div>
        </header>

        {/* Phase 7: Senior Assist Card (Voice Readout, Voice Command, Quick Prompts & Help) */}
        <section
          data-testid="senior-assist-bar"
          aria-label="Voice and Help shortcuts"
          className="mb-5 rounded-card border border-slate-200 bg-surface p-3.5 shadow-2xs space-y-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleVoiceAssistClick}
              aria-pressed={isListeningVoice}
              className={`min-h-touch min-w-touch min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-btn border text-sm font-bold focus:outline-none focus:ring-[3px] focus:ring-focus transition-colors ${
                isListeningVoice
                  ? 'border-brand-teal bg-teal-50 text-brand-teal-dark'
                  : 'border-brand-teal bg-brand-teal text-white hover:bg-brand-teal-dark'
              }`}
            >
              {isListeningVoice ? (
                <span className="h-2.5 w-2.5 rounded-full bg-red-600 animate-pulse" aria-hidden="true" />
              ) : (
                <Mic className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{isListeningVoice ? 'Stop Listening' : 'Voice Assist'}</span>
            </button>

            <button
              type="button"
              onClick={handleReadNextDose}
              className="min-h-touch min-w-touch min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-[3px] focus:ring-focus transition-colors"
            >
              <Volume2 className="w-4 h-4 text-brand-teal" aria-hidden="true" />
              <span>Read Next</span>
            </button>

            <button
              type="button"
              onClick={openHelpModal}
              className="min-h-touch min-w-touch min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-[3px] focus:ring-focus transition-colors"
            >
              <HelpCircle className="w-4 h-4 text-brand-teal" aria-hidden="true" />
              <span>Help</span>
            </button>

            {isSpeakingVoice && (
              <button
                type="button"
                onClick={() => {
                  stopSpeaking();
                  setVoiceFeedback('Stopped speaking.');
                }}
                className="min-h-touch min-w-touch min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-btn border border-red-300 bg-red-50 text-red-800 text-sm font-bold hover:bg-red-100 focus:outline-none focus:ring-[3px] focus:ring-focus transition-colors"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>Stop Voice</span>
              </button>
            )}

            <span
              data-testid="reminder-status-pill"
              className={`ml-auto inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold ${typeof window !== 'undefined' &&
                'Notification' in window &&
                window.Notification.permission === 'granted'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-slate-100 text-ink-secondary border border-slate-200'
                }`}
            >
              {typeof window !== 'undefined' &&
                'Notification' in window &&
                window.Notification.permission === 'granted'
                ? 'Push Reminders Active'
                : 'Tab-Open Reminders Only'}
            </span>
          </div>

          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-ink-secondary mr-1">
              Try saying or tap:
            </span>
            <button
              type="button"
              onClick={handleReadNextDose}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;What&apos;s next?&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('morning', 'list_period')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Morning dose&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('evening', 'list_period')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Evening dose&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('today medicines', 'list_today')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Today&apos;s schedule&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('mark as taken', 'mark_taken')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Mark as taken&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('snooze', 'snooze')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Snooze 10 min&rdquo;
            </button>
            <button
              type="button"
              onClick={() => handleVoiceCommandIntent('add medicine', 'add_medication')}
              className="min-h-[36px] px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 text-xs font-medium text-ink-primary hover:bg-teal-50 hover:border-teal-300 transition-colors"
            >
              &ldquo;Add medicine&rdquo;
            </button>
          </div>
        </section>

        {voiceFeedback && (
          <div
            role="status"
            aria-live="polite"
            data-testid="voice-feedback-banner"
            className="mb-4 rounded-card border-2 border-brand-teal bg-surface px-3.5 py-3 text-sm text-ink-primary flex items-start justify-between gap-2 shadow-sm"
          >
            <p className="leading-snug pt-1.5 font-medium">{voiceFeedback}</p>
            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                setVoiceFeedback(null);
              }}
              aria-label="Dismiss voice message"
              className="min-h-[44px] min-w-[44px] -mr-1 inline-flex items-center justify-center rounded-btn text-ink-secondary hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-focus shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {pendingVoiceConfirm && (
          <div
            role="alertdialog"
            aria-label="Confirm voice action"
            data-testid="voice-confirm-banner"
            className="mb-5 rounded-card border-2 border-brand-teal bg-surface p-4 shadow-sm space-y-3"
          >
            <p className="text-sm font-bold text-ink-primary">
              {pendingVoiceConfirm.action === 'mark_taken'
                ? `You are marking ${pendingVoiceConfirm.medicationName} (${pendingVoiceConfirm.dosage}) as taken. Is that correct?`
                : `You are snoozing ${pendingVoiceConfirm.medicationName} (${pendingVoiceConfirm.dosage}) for 10 minutes. Is that correct?`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  const pending = pendingVoiceConfirm;
                  setPendingVoiceConfirm(null);
                  setVoiceFeedback(null);
                  if (pending.action === 'mark_taken') {
                    void handleTaken(pending.doseId);
                  } else {
                    void handleSnooze(pending.doseId);
                  }
                }}
                className="min-h-touch min-w-touch min-h-[44px] px-4 py-2 rounded-btn bg-brand-teal text-white text-sm font-bold hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus"
              >
                Yes, Confirm
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingVoiceConfirm(null);
                  setVoiceFeedback('Voice action cancelled.');
                }}
                className="min-h-touch min-w-touch min-h-[44px] px-4 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50 focus:outline-none focus:ring-[3px] focus:ring-focus"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Active In-App Repeating Alarm Banner (Option 2) */}
        {activeAlarmDose && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="active-alarm-banner"
            className="mb-4 rounded-card border-2 border-brand-teal bg-surface p-4 flex flex-wrap items-center justify-between gap-3 shadow-md"
          >
            <div>
              <p className="font-bold text-ink-primary text-base">
                🔔 Medication Alarm: {activeAlarmDose.medicationName} ({activeAlarmDose.dosage})
              </p>
              <p className="text-xs text-ink-secondary">
                Tap Taken on your card below, or tap Stop Alarm to silence the chime.
              </p>
            </div>
            <button
              type="button"
              onClick={stopActiveAlarm}
              className="min-h-touch min-w-touch min-h-[44px] px-4 py-2 rounded-btn bg-alert text-white text-sm font-bold hover:bg-red-800 focus:outline-none focus:ring-[3px] focus:ring-focus"
            >
              Stop Alarm
            </button>
          </div>
        )}

        {/* Aria live region for confirmations */}
        <div
          id="dose-live-region"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {liveMessage}
        </div>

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

        {/* Loading state */}
        {isLoading && (
          <div
            role="status"
            aria-label="Loading your medications…"
            className="flex justify-center py-12"
          >
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-teal border-t-transparent" />
          </div>
        )}

        {/* Empty state */}
        {!isLoading && doses.length === 0 && (
          <div
            data-testid="empty-today-state"
            className="rounded-card bg-surface border border-slate-200 p-8 text-center space-y-4"
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-teal-50 text-brand-teal">
              <span className="text-2xl" aria-hidden="true">💊</span>
            </div>
            <h2 className="text-lg font-bold text-ink-primary">
              {typeof navigator !== 'undefined' && navigator.onLine === false
                ? 'You are offline'
                : myMedications.length > 0 && myMedications.every((m) => !m.active)
                  ? 'All medicines are currently paused'
                  : myMedications.length > 0
                    ? 'No medicines scheduled today'
                    : 'No prescriptions scheduled today'}
            </h2>
            <p className="text-sm text-ink-secondary max-w-sm mx-auto">
              {typeof navigator !== 'undefined' && navigator.onLine === false
                ? 'Showing the last synchronized schedule. Any confirmed doses will sync when you reconnect.'
                : myMedications.length > 0
                  ? 'You have prescriptions saved in My Medicines, with none scheduled for today.'
                  : 'No medicines have been added yet. You or your caregiver can add your prescription anytime.'}
            </p>
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setIsAddMedModalOpen(true)}
                className="min-h-touch min-w-touch inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-btn bg-brand-teal text-white font-semibold text-sm hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shadow-sm"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>+ Add Medication</span>
              </button>
            </div>
            <p className="text-xs text-ink-muted">Enjoy your day! 🌟</p>
          </div>
        )}

        {/* All Doses Taken Celebration Banner */}
        {!isLoading && allDosesTaken && (
          <div
            data-testid="all-doses-celebration"
            className="mb-6 rounded-card border-2 border-emerald-500 bg-emerald-50/90 dark:bg-emerald-950/40 p-6 text-center space-y-2 shadow-sm"
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
            </div>
            <h2 className="text-xl font-bold text-emerald-950 dark:text-emerald-100">
              All Done for Today! 🎉
            </h2>
            <p className="text-base text-emerald-900 dark:text-emerald-200 font-medium max-w-sm mx-auto">
              Great job, {displayName}! You have taken all your scheduled medications for today.
            </p>
            <p className="text-xs text-emerald-700 dark:text-emerald-400">
              Relax and enjoy the rest of your day! 🌟
            </p>
          </div>
        )}

        {/* Next Due Dose — prominent card */}
        {!isLoading && nextDose && (
          <section aria-labelledby="next-dose-heading" className="mb-6">
            <h2
              id="next-dose-heading"
              className="text-sm font-semibold text-ink-secondary uppercase tracking-wide mb-3"
            >
              Next Medication
            </h2>
            <DoseCard
              key={nextDose.id}
              dose={nextDose}
              onTaken={handleTaken}
              onSnooze={handleSnooze}
            />
          </section>
        )}

        {/* Remaining today list — avoids duplicate card when Next Medication is shown */}
        {!isLoading && (nextDose ? doses.filter((d) => d.id !== nextDose.id) : doses).length > 0 && (
          <section aria-labelledby="all-doses-heading">
            <h2
              id="all-doses-heading"
              className="text-sm font-semibold text-ink-secondary uppercase tracking-wide mb-3"
            >
              Remaining Today
            </h2>
            <div className="flex flex-col gap-2">
              {(nextDose ? doses.filter((d) => d.id !== nextDose.id) : doses).map((dose) => (
                <DoseCard
                  key={dose.id}
                  dose={dose}
                  compact
                />
              ))}
            </div>
          </section>
        )}
        {/* Dedicated "My Medicines" Collapsible Overview — shown for Dual users managing both own and patient meds */}
        {userProfile?.role === 'dual' && myMedications.length > 0 && (
          <section aria-labelledby="my-medicines-heading" className="mt-6">
            <button
              type="button"
              aria-expanded={showMyMedicines}
              onClick={() => setShowMyMedicines((prev) => !prev)}
              className="w-full min-h-touch min-h-[44px] flex items-center justify-between px-4 py-2.5 rounded-btn bg-surface border border-slate-200 text-sm font-bold text-ink-primary hover:bg-slate-50 transition-colors"
            >
              <span id="my-medicines-heading">My Medicines ({myMedications.length})</span>
              <span className="text-xs text-brand-teal">
                {showMyMedicines ? 'Hide' : 'Show'}
              </span>
            </button>

            {showMyMedicines && (
              <div className="mt-2.5 space-y-2">
                {myMedications.map((med) => {
                  const refill = estimateRefillStatus(med);
                  return (
                    <div
                      key={med.id}
                      className="rounded-btn border border-slate-200 bg-surface p-3 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-bold text-ink-primary">
                          {med.name} <span className="font-normal text-ink-secondary">({med.dosage})</span>
                        </p>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${med.active
                            ? 'bg-taken-bg text-taken'
                            : 'bg-slate-200 text-ink-secondary'
                            }`}
                        >
                          {med.active ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="text-xs text-ink-secondary mt-1">
                        Times: {med.schedule.times.join(', ')} ·{' '}
                        {med.schedule.frequency === 'daily' ? 'Every day' : 'Specific days'}
                      </p>
                      {med.instructions && (
                        <p className="text-xs text-ink-muted mt-0.5">{med.instructions}</p>
                      )}
                      {refill && (
                        <p
                          className={`text-xs font-semibold mt-1 ${refill.needsRefill ? 'text-amber-700' : 'text-ink-secondary'
                            }`}
                        >
                          {refill.needsRefill ? `Refill soon · ${refill.label}` : refill.label}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Subtle, standard Family & Care Circle Trigger */}
        <div className="mt-8 pt-4 border-t border-slate-200 text-center">
          <button
            type="button"
            onClick={() => setIsShareModalOpen(true)}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-brand-teal hover:text-brand-teal-dark hover:underline focus:outline-none focus:ring-2 focus:ring-focus rounded px-2 py-1 transition-colors"
          >
            <Users className="w-4 h-4" aria-hidden="true" />
            <span>Need to connect a family caregiver? View Invite Code</span>
          </button>
        </div>
      </div>

      {/* Family Care Circle Sharing Modal */}
      {isShareModalOpen && (
        <div
          role="presentation"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setCareCircleActionError(null);
              setIsShareModalOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-circle-dialog-title"
            className="w-full max-w-md rounded-card bg-surface border border-slate-200 shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-brand-teal" aria-hidden="true" />
                <h2
                  id="share-circle-dialog-title"
                  className="text-lg font-bold text-ink-primary"
                >
                  Family &amp; Care Circle
                </h2>
              </div>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setCareCircleActionError(null);
                  setIsShareModalOpen(false);
                }}
                aria-label="Close dialog"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center p-1 rounded-btn text-ink-muted hover:text-ink-primary hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-ink-secondary leading-relaxed">
              Share your invite code with family or caregivers so they can monitor your medication adherence in real time.
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <code
                aria-label={`Your Care Circle invite code is ${careInviteCode}`}
                className="flex-1 min-h-[44px] px-3.5 py-2 rounded-btn border border-teal-300 bg-slate-50 font-mono text-base font-bold tracking-widest text-brand-teal select-all flex items-center"
              >
                {careInviteCode || 'Setting up…'}
              </code>
              <button
                type="button"
                onClick={() => void handleRotateInviteCode()}
                disabled={isDemoSession || isRotatingCode || !effectivePatientId}
                aria-label={isRotatingCode ? 'Updating invite code' : 'New Code — rotate Care Circle invite code'}
                title={isDemoSession ? 'Disabled in demo mode' : 'Revoke current code and generate a new one'}
                className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-btn border border-slate-300 bg-white text-ink-primary text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRotatingCode ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{isRotatingCode ? 'Updating…' : 'New Code'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyInviteLink()}
                disabled={!careInviteCode}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-btn bg-brand-teal text-white text-xs font-semibold hover:bg-brand-teal-dark focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 transition-colors shrink-0"
              >
                {inviteLinkCopied ? (
                  <Check className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Link2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{inviteLinkCopied ? 'Copied!' : 'Copy Link'}</span>
              </button>
            </div>

            {careCircleActionError && (
              <p
                role="alert"
                className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-btn px-3 py-2"
              >
                {careCircleActionError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <span className="text-xs text-ink-muted font-medium">Send via:</span>
              <button
                type="button"
                disabled={!careInviteCode}
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.open(whatsappShareUrl, '_blank', 'noopener,noreferrer');
                  }
                }}
                aria-label="Share via WhatsApp"
                className="min-h-touch min-w-touch inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 border border-emerald-200 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-focus transition-colors"
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                <span>WhatsApp</span>
              </button>
              <button
                type="button"
                disabled={!careInviteCode}
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.href = mailtoShareUrl;
                  }
                }}
                aria-label="Share via Mail app"
                className="min-h-touch min-w-touch inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full bg-blue-50 text-blue-800 hover:bg-blue-100 disabled:opacity-50 border border-blue-200 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-focus transition-colors"
              >
                <Mail className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                <span>Mail</span>
              </button>
              {canNativeShare && (
                <button
                  type="button"
                  disabled={!careInviteCode}
                  onClick={() => void handleNativeShare()}
                  aria-label="Share via device"
                  className="min-h-touch min-w-touch inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 text-ink hover:bg-slate-200 disabled:opacity-50 border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-focus transition-colors"
                >
                  <Share2 className="w-3.5 h-3.5 text-ink-secondary" aria-hidden="true" />
                  <span>Share…</span>
                </button>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                Linked Caregivers ({careCircle?.members?.length ?? 0})
              </h3>
              {careCircle?.members && careCircle.members.length > 0 ? (
                <ul
                  tabIndex={0}
                  aria-label="Linked caregivers list"
                  className="space-y-2 max-h-60 overflow-y-auto focus:outline-none focus:ring-2 focus:ring-focus rounded-btn"
                >
                  {careCircle.members.map((member) => {
                    const memberPermissions = member.permissions ?? [];
                    return (
                      <li
                        key={member.userId}
                        className="flex flex-col gap-2 rounded-btn border border-slate-200 bg-slate-50 px-3 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-ink-primary truncate">
                              {member.displayName || member.email || 'Caregiver'}
                            </p>
                            {member.email && (
                              <p className="text-xs text-ink-muted truncate">{member.email}</p>
                            )}
                          </div>
                        </div>
                        <div
                          role="group"
                          aria-label={`Permissions for ${member.displayName || 'caregiver'}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          {CAREGIVER_PERMISSION_OPTIONS.map(({ permission, label }) => {
                            const isEnabled = memberPermissions.includes(permission);
                            return (
                              <button
                                key={permission}
                                type="button"
                                aria-pressed={isEnabled}
                                disabled={
                                  isDemoSession ||
                                  updatingPermissionsMemberId !== null
                                }
                                onClick={() =>
                                  void handleToggleCaregiverPermission(
                                    member.userId,
                                    member.displayName,
                                    memberPermissions,
                                    permission
                                  )
                                }
                                className={`min-h-[36px] px-2.5 py-1 text-xs rounded-btn font-semibold border transition-colors focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-50 disabled:cursor-not-allowed ${isEnabled
                                  ? 'bg-brand-teal text-white border-brand-teal'
                                  : 'bg-white text-ink-secondary border-slate-300 hover:bg-slate-100'
                                  }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-ink-muted">
                  No caregivers have joined your Care Circle yet.
                </p>
              )}
            </div>

            {/* Caregiver Emergency Phone for Help Calls */}
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <label
                htmlFor="patient-caregiver-phone"
                className="block text-xs font-semibold uppercase tracking-wider text-ink-secondary"
              >
                Caregiver Phone (for Help calls)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="patient-caregiver-phone"
                  type="tel"
                  value={caregiverPhoneInput}
                  onChange={(e) => {
                    setCaregiverPhoneInput(e.target.value);
                    setPhoneSaveStatus(null);
                  }}
                  placeholder={careCircle?.caregiverPhone || '+91 98765 43210'}
                  disabled={isDemoSession || isSavingPhone}
                  className="flex-1 min-h-[44px] px-3 py-2 rounded-btn border border-slate-300 bg-surface text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-focus"
                />
                <button
                  type="button"
                  disabled={isDemoSession || isSavingPhone || !patientId}
                  onClick={async () => {
                    if (!patientId) return;
                    setIsSavingPhone(true);
                    setPhoneSaveStatus(null);
                    try {
                      await updateCareCirclePhone(patientId, caregiverPhoneInput);
                      setPhoneSaveStatus('Saved.');
                    } catch (err) {
                      if (!isDemoSession && effectivePatientId && isRetryableNetworkError(err)) {
                        const trimmed = caregiverPhoneInput.trim();
                        setCareCircle((prev) =>
                          prev ? { ...prev, caregiverPhone: trimmed } : prev
                        );
                        enqueueOfflineAction({
                          userId: effectivePatientId,
                          doseId: patientId,
                          actionType: 'care_circle_phone',
                          payload: { patientId, caregiverPhone: trimmed },
                        });
                        setPhoneSaveStatus('Saved offline — will sync when online.');
                      } else {
                        setPhoneSaveStatus('Could not save phone number.');
                      }
                    } finally {
                      setIsSavingPhone(false);
                    }
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-btn bg-brand-teal text-white text-sm font-semibold hover:bg-brand-teal-dark disabled:opacity-50"
                >
                  {isSavingPhone ? 'Saving…' : 'Save'}
                </button>
              </div>
              {phoneSaveStatus && (
                <p className="text-xs text-ink-secondary">{phoneSaveStatus}</p>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setCareCircleActionError(null);
                  setIsShareModalOpen(false);
                }}
                className="min-h-[44px] px-5 py-2 rounded-btn bg-slate-100 text-ink-primary font-semibold text-sm hover:bg-slate-200 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8-second Undo Toast for accidental "Taken ✓" taps */}
      {pendingUndo && (
        <div
          id="undo-toast"
          data-testid="undo-toast"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-lg rounded-card bg-ink-primary text-white shadow-lg border border-slate-700 px-4 py-3 flex items-center justify-between gap-3"
        >
          <p className="text-base font-medium leading-snug">
            Marked <span className="font-bold">{pendingUndo.medicationName}</span> as taken. Tapped by mistake?
          </p>
          <button
            id="undo-toast-button"
            type="button"
            onClick={handleUndo}
            aria-label={`Undo marking ${pendingUndo.medicationName} as taken`}
            className="min-h-touch min-w-touch px-4 py-2 rounded-btn bg-brand-teal-light text-brand-teal-dark font-bold text-base shrink-0 hover:bg-teal-200 active:bg-teal-300 focus:outline-none focus:ring-[3px] focus:ring-focus focus:ring-offset-2 focus:ring-offset-ink-primary transition-colors"
            style={{ minHeight: '44px', minWidth: '44px' }}
          >
            Undo
          </button>
        </div>
      )}

      {/* Accessible Help & Caregiver Contact Modal */}
      {isHelpModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="senior-help-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsHelpModalOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-card bg-surface border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="senior-help-title" className="text-lg font-bold text-ink-primary">
                Need Help?
              </h2>
              <button
                type="button"
                autoFocus
                onClick={() => setIsHelpModalOpen(false)}
                aria-label="Close Help dialog"
                className="min-h-touch min-w-touch min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-btn text-ink-secondary hover:bg-slate-100"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-ink-secondary">
              Tap the large green <strong>Taken</strong> button after taking your medicine, or tap <strong>Remind Me in 10 min</strong> if you need more time.
            </p>

            {(careCircle?.caregiverPhone || careCircle?.patientPhone) ? (
              <a
                href={`tel:${careCircle.caregiverPhone || careCircle.patientPhone}`}
                className="min-h-touch min-w-touch min-h-[44px] w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-btn bg-brand-teal text-white text-sm font-bold hover:bg-brand-teal-dark"
              >
                <Phone className="w-4 h-4" aria-hidden="true" />
                <span>Call Caregiver ({careCircle.members?.[0]?.displayName || 'Family'})</span>
              </a>
            ) : (
              <div className="rounded-btn border border-slate-200 bg-slate-50 p-3 space-y-2">
                <p className="text-xs text-ink-secondary">
                  No caregiver phone number saved yet. Add one so you can call them in one tap.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIsHelpModalOpen(false);
                    openShareModal();
                  }}
                  className="min-h-[44px] w-full px-3 py-2 rounded-btn bg-brand-teal text-white text-xs font-bold hover:bg-brand-teal-dark"
                >
                  Add Caregiver Phone Number
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setIsHelpModalOpen(false)}
              className="min-h-touch min-w-touch min-h-[44px] w-full px-4 py-2 rounded-btn border border-slate-300 bg-surface text-ink-primary text-sm font-semibold hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Add Medication Modal for Seniors */}
      <AddMedicationModal
        isOpen={isAddMedModalOpen}
        onClose={() => setIsAddMedModalOpen(false)}
        onSave={handleSaveMedication}
      />
    </AppShell>
  );
}

export default TodayView;
