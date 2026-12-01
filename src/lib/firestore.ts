/**
 * Typed Firestore helpers for all MediMate collections.
 * Uses Firebase SDK v10 modular imports with FirestoreDataConverter for type safety.
 *
 * Collections:
 *   users        → UserDocument
 *   care_circles → CareCircleDocument
 *   medications  → MedicationDocument
 *   dose_logs    → DoseLogDocument
 */

import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type FirestoreDataConverter,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type SnapshotOptions,
  type Unsubscribe,
  type WithFieldValue,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import type {
  AccessibilityPreferences,
  CareCircleDocument,
  CareCircleMember,
  DoseLogDocument,
  MedicationDocument,
  UserDocument,
} from '../types/firestore';
import { isValidUsername, normalizeUsername, sanitizePlainText } from './authValidation';
import { generateInviteCode } from './careCircleService';

// ============================================================================
// Generic converter factories
// ============================================================================

function makeConverter<T extends DocumentData>(): FirestoreDataConverter<T> {
  return {
    toFirestore(data: WithFieldValue<T>): DocumentData {
      return data as DocumentData;
    },
    fromFirestore(snap: QueryDocumentSnapshot, options?: SnapshotOptions): T {
      return snap.data(options) as T;
    },
  };
}

function makeIdConverter<T extends DocumentData & { id: string }>(): FirestoreDataConverter<T> {
  return {
    toFirestore(data: WithFieldValue<T>): DocumentData {
      return data as DocumentData;
    },
    fromFirestore(snap: QueryDocumentSnapshot, options?: SnapshotOptions): T {
      return { ...(snap.data(options) as T), id: snap.id };
    },
  };
}

// ============================================================================
// Typed collection references
// ============================================================================

const userConverter = makeConverter<UserDocument>();
const careCircleConverter = makeIdConverter<CareCircleDocument>();
const medicationConverter = makeIdConverter<MedicationDocument>();
const doseLogConverter = makeIdConverter<DoseLogDocument>();

export const usersCol = () => collection(db, 'users').withConverter(userConverter);
export const careCirclesCol = () => collection(db, 'care_circles').withConverter(careCircleConverter);
export const medicationsCol = () => collection(db, 'medications').withConverter(medicationConverter);
export const doseLogsCol = () => collection(db, 'dose_logs').withConverter(doseLogConverter);

// ============================================================================
// User helpers
// ============================================================================

export async function getUserDocument(uid: string): Promise<UserDocument | null> {
  const snap = await getDoc(doc(usersCol(), uid));
  return snap.exists() ? snap.data() : null;
}

export async function upsertUserDocument(
  uid: string,
  data: Omit<UserDocument, 'createdAt' | 'updatedAt'>
): Promise<void> {
  const ref = doc(usersCol(), uid);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    await updateDoc(ref, {
      ...data,
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(ref, {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    } as WithFieldValue<UserDocument>);
  }
}

export async function saveUserProfileWithUsername(
  uid: string,
  rawUsername: string,
  initialProfile?: Omit<UserDocument, 'createdAt' | 'updatedAt' | 'username'>
): Promise<void> {
  const username = sanitizePlainText(rawUsername);
  if (!isValidUsername(username)) {
    throw new Error('Username must be 2–30 characters using letters, numbers, spaces, or underscores.');
  }

  const usernameKey = normalizeUsername(username);
  const userRef = doc(usersCol(), uid);
  const usernameRef = doc(collection(db, 'usernames'), usernameKey);

  await runTransaction(db, async (transaction) => {
    const [usernameSnapshot, userSnapshot] = await Promise.all([
      transaction.get(usernameRef),
      transaction.get(userRef),
    ]);

    if (usernameSnapshot.exists() && usernameSnapshot.data().uid !== uid) {
      throw new Error('USERNAME_TAKEN');
    }

    const existingProfile = userSnapshot.exists() ? userSnapshot.data() : null;
    if (
      existingProfile?.username &&
      normalizeUsername(existingProfile.username) !== usernameKey
    ) {
      throw new Error('USERNAME_ALREADY_SET');
    }

    if (!usernameSnapshot.exists()) {
      transaction.set(usernameRef, {
        uid,
        username,
        createdAt: serverTimestamp(),
      });
    }

    if (existingProfile) {
      transaction.update(userRef, {
        username,
        displayName: username,
        updatedAt: serverTimestamp(),
      });
    } else if (initialProfile) {
      transaction.set(userRef, {
        ...initialProfile,
        uid,
        username,
        displayName: username,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      throw new Error('USER_PROFILE_REQUIRED');
    }
  });
}

export async function updateUserAccessibilityPreferences(
  uid: string,
  accessibilityPreferences: AccessibilityPreferences
): Promise<void> {
  const ref = doc(usersCol(), uid);
  await updateDoc(ref, {
    accessibilityPreferences,
    updatedAt: serverTimestamp(),
  });
}

// ============================================================================
// Care circle helpers
// ============================================================================

export async function getCareCircle(patientId: string): Promise<CareCircleDocument | null> {
  const snap = await getDoc(doc(careCirclesCol(), patientId));
  return snap.exists() ? snap.data() : null;
}

export function subscribeToCareCircle(
  patientId: string,
  callback: (circle: CareCircleDocument | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    doc(careCirclesCol(), patientId),
    (snap) => callback(snap.exists() ? snap.data() : null),
    onError
  );
}

// ============================================================================
// Medication helpers
// ============================================================================

function sortMedications(meds: MedicationDocument[]): MedicationDocument[] {
  return [...meds].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export async function getActiveMedications(patientId: string): Promise<MedicationDocument[]> {
  const q = query(medicationsCol(), where('patientId', '==', patientId), where('active', '==', true));
  const snap: QuerySnapshot<MedicationDocument> = await getDocs(q);
  return snap.docs.map((d) => d.data());
}

/**
 * Fetch all medications (active and paused) for a patient.
 */
export async function getMedications(patientId: string): Promise<MedicationDocument[]> {
  const q = query(medicationsCol(), where('patientId', '==', patientId));
  const snap: QuerySnapshot<MedicationDocument> = await getDocs(q);
  return sortMedications(snap.docs.map((d) => d.data()));
}

/**
 * Subscribe to real-time medication updates (active and paused) for a patient.
 */
export function subscribeToMedications(
  patientId: string,
  callback: (meds: MedicationDocument[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(medicationsCol(), where('patientId', '==', patientId));
  return onSnapshot(
    q,
    (snap: QuerySnapshot<MedicationDocument>) => {
      callback(sortMedications(snap.docs.map((d) => d.data())));
    },
    onError
  );
}

/**
 * Create a new medication document in Firestore and return the hydrated document.
 */
export async function createMedication(
  data: Omit<MedicationDocument, 'id' | 'createdAt' | 'updatedAt'>
): Promise<MedicationDocument> {
  const ref = doc(medicationsCol());
  const now = Timestamp.now();
  await setDoc(ref, {
    ...data,
    id: ref.id,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  } as WithFieldValue<MedicationDocument>);
  await recordMedicationAuditEvent({
    patientId: data.patientId,
    medicationId: ref.id,
    action: 'created',
    after: { ...data, id: ref.id },
  });

  return {
    ...data,
    id: ref.id,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Update an existing medication document.
 */
export async function updateMedication(
  medicationId: string,
  patch: Partial<Omit<MedicationDocument, 'id' | 'patientId' | 'createdBy' | 'createdAt'>>
): Promise<void> {
  const ref = doc(medicationsCol(), medicationId);
  const existing = await getDoc(ref);
  await updateDoc(ref, {
    ...patch,
    updatedAt: serverTimestamp(),
  });
  if (existing.exists()) {
    await recordMedicationAuditEvent({
      patientId: existing.data().patientId,
      medicationId,
      action: 'updated',
      before: existing.data(),
      after: { ...existing.data(), ...patch },
    });
  }
}

/**
 * Soft-delete / pause or resume a medication by toggling its `active` flag.
 * Preserves historical dose_logs.
 */
export async function setMedicationActive(
  medicationId: string,
  active: boolean
): Promise<void> {
  const ref = doc(medicationsCol(), medicationId);
  const existing = await getDoc(ref);
  await updateDoc(ref, {
    active,
    updatedAt: serverTimestamp(),
  });
  if (existing.exists()) {
    await recordMedicationAuditEvent({
      patientId: existing.data().patientId,
      medicationId,
      action: active ? 'resumed' : 'paused',
      before: existing.data(),
      after: { ...existing.data(), active },
    });
  }
}

// ============================================================================
// Dose log helpers
// ============================================================================

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function enumerateDateRange(startDate: string, endDate: string): string[] {
  if (!startDate || !endDate || startDate > endDate) return [];
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  if (
    Number.isNaN(sy) ||
    Number.isNaN(sm) ||
    Number.isNaN(sd) ||
    Number.isNaN(ey) ||
    Number.isNaN(em) ||
    Number.isNaN(ed)
  ) {
    return [];
  }

  const cursor = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const dates: string[] = [];

  while (cursor.getTime() <= end.getTime() && dates.length < 62) {
    dates.push(formatLocalDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

/**
 * Fetch dose logs for a patient across an inclusive YYYY-MM-DD date range.
 * Uses per-date equality queries in parallel so zero composite indexes are required.
 */
export async function getDoseLogsForDateRange(
  patientId: string,
  startDate: string,
  endDate: string
): Promise<DoseLogDocument[]> {
  const dates = enumerateDateRange(startDate, endDate);
  if (dates.length === 0) return [];

  const snapshots = await Promise.all(
    dates.map((date) =>
      getDocs(
        query(
          doseLogsCol(),
          where('patientId', '==', patientId),
          where('scheduledDate', '==', date)
        )
      )
    )
  );

  const logs = snapshots.flatMap((snap) => snap.docs.map((d) => d.data()));
  return logs.sort((a, b) => a.scheduledTime.toMillis() - b.scheduledTime.toMillis());
}

/**
 * Subscribe to real-time dose log updates for a patient on a given date (YYYY-MM-DD).
 * Returns sorted by scheduledTime ascending.
 */
export function subscribeToDoseLogs(
  patientId: string,
  date: string,
  callback: (doses: DoseLogDocument[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    doseLogsCol(),
    where('patientId', '==', patientId),
    where('scheduledDate', '==', date)
  );
  return onSnapshot(
    q,
    (snap: QuerySnapshot<DoseLogDocument>) => {
      const doses = snap.docs
        .map((d) => d.data())
        .sort((a, b) => a.scheduledTime.toMillis() - b.scheduledTime.toMillis());
      callback(doses);
    },
    onError
  );
}

/**
 * Update a dose log document with a partial patch.
 * Always stamps updatedAt = serverTimestamp().
 */
export async function updateDoseLog(
  doseLogId: string,
  patch: Partial<Omit<DoseLogDocument, 'id' | 'patientId' | 'createdAt'>>
): Promise<void> {
  const ref = doc(doseLogsCol(), doseLogId);
  await updateDoc(ref, {
    ...patch,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Retrieve a single dose log by ID.
 */
export async function getDoseLog(doseLogId: string): Promise<DoseLogDocument | null> {
  const snap = await getDoc(doc(doseLogsCol(), doseLogId));
  return snap.exists() ? snap.data() : null;
}

/**
 * Invite a new member to a patient's care circle.
 * Checks if care_circles/{patientId} exists:
 *   - If it exists, deduplicates existing members case-insensitively by email and updates members + updatedAt.
 *   - If missing, initializes the CareCircleDocument via setDoc.
 */
export async function inviteCareCircleMember(
  patientId: string,
  member: CareCircleMember
): Promise<void> {
  const ref = doc(careCirclesCol(), patientId);
  const snap = await getDoc(ref);
  const normalizedEmail = member.email.trim().toLowerCase();

  if (snap.exists()) {
    const existing = snap.data();
    const existingMembers = Array.isArray(existing.members) ? existing.members : [];
    const filtered = existingMembers.filter(
      (m) => (m.email ?? '').trim().toLowerCase() !== normalizedEmail
    );
    await updateDoc(ref, {
      members: [...filtered, member],
      updatedAt: serverTimestamp(),
    });
    return;
  }

  const currentUid = typeof auth !== 'undefined' && auth?.currentUser?.uid ? auth.currentUser.uid : null;
  const initialCaregiverIds = currentUid && currentUid !== patientId ? [currentUid] : [];

  await setDoc(ref, {
    id: patientId,
    patientId,
    patientName: patientId === 'patient_ramesh' ? 'Ramesh Sharma' : 'Patient',
    caregiverIds: initialCaregiverIds,
    members: [member],
    inviteCode: generateInviteCode(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  } as WithFieldValue<CareCircleDocument>);
}

/**
 * After editing a medication's schedule/details, reconcile today's pending dose logs in Firestore.
 *
 * - Deletes pending (non-taken, non-missed) dose logs that are no longer in the new schedule times.
 * - Updates metadata (name, dosage, instructions, color, shape) on all existing pending docs.
 * - Creates new dose log documents for times that didn't exist before.
 *
 * Safe to call after updateMedication() succeeds for real (non-demo) users.
 */
export async function reconcileDoseLogsAfterEdit(
  medicationId: string,
  patientId: string,
  targetDate: string,
  patch: {
    name?: string;
    dosage?: string;
    instructions?: string;
    color?: string;
    shape?: string;
    newTimes?: string[]; // new schedule times e.g. ['21:00']
    scheduleAppliesToTargetDate?: boolean;
  }
): Promise<void> {
  // Fetch existing dose logs for this patient on today's date
  const snap = await getDocs(
    query(
      doseLogsCol(),
      where('patientId', '==', patientId),
      where('scheduledDate', '==', targetDate)
    )
  );

  const [year, month, day] = targetDate.split('-').map(Number);
  const batch = writeBatch(db);
  let batchCount = 0;

  // Track which existing docs correspond to this medication
  const matchingDocs: { ref: ReturnType<typeof doc>; data: DoseLogDocument }[] = [];
  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    if (
      data.medicationId === medicationId ||
      (patch.name && data.medicationName.trim().toLowerCase() === patch.name.trim().toLowerCase())
    ) {
      matchingDocs.push({ ref: docSnap.ref as ReturnType<typeof doc>, data });
    }
  }

  const metaUpdate: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.name !== undefined) metaUpdate.medicationName = patch.name;
  if (patch.dosage !== undefined) metaUpdate.dosage = patch.dosage;
  if (patch.instructions !== undefined) metaUpdate.instructions = patch.instructions;
  if (patch.color !== undefined) metaUpdate.color = patch.color;
  if (patch.shape !== undefined) metaUpdate.shape = patch.shape;

  if (patch.scheduleAppliesToTargetDate === false) {
    for (const { ref: existingRef, data } of matchingDocs) {
      if (data.status === 'taken' || data.status === 'missed') {
        batch.update(existingRef, metaUpdate);
      } else {
        batch.delete(existingRef);
      }
      batchCount++;
    }
    if (batchCount > 0) await batch.commit();
    return;
  }

  if (patch.newTimes !== undefined && patch.newTimes.length > 0) {
    const sortedNewTimes = [...new Set(patch.newTimes)].sort();
    const untakenDocs = matchingDocs.filter(
      (m) => m.data.status !== 'taken' && m.data.status !== 'missed'
    );
    const takenDocs = matchingDocs.filter(
      (m) => m.data.status === 'taken' || m.data.status === 'missed'
    );

    // Update metadata on historical taken/missed docs
    for (const { ref: takenRef } of takenDocs) {
      batch.update(takenRef, metaUpdate);
      batchCount++;
    }

    // Keep unchanged pending times, and delete only pending documents whose
    // old time no longer belongs to the edit.
    const pendingTimes = new Set<string>();
    for (const { ref: pendingRef, data } of untakenDocs) {
      const scheduled = new Date(data.scheduledTime.toMillis());
      const oldTime = `${String(scheduled.getHours()).padStart(2, '0')}:${String(scheduled.getMinutes()).padStart(2, '0')}`;
      if (sortedNewTimes.includes(oldTime)) {
        batch.update(pendingRef, metaUpdate);
        pendingTimes.add(oldTime);
      } else {
        batch.delete(pendingRef);
      }
      batchCount++;
    }

    const takenTimes = new Set(takenDocs.map(({ data }) => {
      const scheduled = new Date(data.scheduledTime.toMillis());
      return `${String(scheduled.getHours()).padStart(2, '0')}:${String(scheduled.getMinutes()).padStart(2, '0')}`;
    }));

    // Recreate each pending dose with an ID matching its new scheduled time.
    for (const timeStr of sortedNewTimes) {
      if (takenTimes.has(timeStr) || pendingTimes.has(timeStr)) continue;
      const colonIdx = timeStr.indexOf(':');
      if (colonIdx <= 0) continue;
      const hh = Number(timeStr.slice(0, colonIdx));
      const mm = Number(timeStr.slice(colonIdx + 1));
      if (Number.isNaN(hh) || Number.isNaN(mm)) continue;

      const timeKey = timeStr.replace(':', '');
      const doseId = `${patientId}_${medicationId}_${targetDate}_${timeKey}`;
      const scheduledTime = new Date(year, month - 1, day, hh, mm, 0, 0);

      const doseRef = doc(doseLogsCol(), doseId);
      batch.set(doseRef, {
        patientId,
        medicationId,
        medicationName: patch.name ?? '',
        dosage: patch.dosage ?? '',
        instructions: patch.instructions ?? '',
        color: patch.color ?? '#0D9488',
        shape: (patch.shape ?? 'round') as DoseLogDocument['shape'],
        scheduledDate: targetDate,
        scheduledTime: Timestamp.fromDate(scheduledTime),
        status: 'scheduled' as const,
        snoozeCount: 0,
        snoozedAt: null,
        snoozeUntil: null,
        takenAt: null,
        takenBy: null,
        escalatedAt: null,
        missedAt: null,
        followUpSent: false,
        escalationAlertSent: false,
        createdAt: serverTimestamp() as Timestamp,
        updatedAt: serverTimestamp() as Timestamp,
      } as WithFieldValue<Omit<DoseLogDocument, 'id'>>);
      batchCount++;
    }
  } else {
    // No times changed, just update metadata on all matching docs
    for (const { ref: existingRef } of matchingDocs) {
      batch.update(existingRef, metaUpdate);
      batchCount++;
    }
  }

  if (batchCount > 0) {
    await batch.commit();
  }
}

async function recordMedicationAuditEvent(input: {
  patientId: string;
  medicationId: string;
  action: 'created' | 'updated' | 'paused' | 'resumed';
  before?: DocumentData | null;
  after?: DocumentData | null;
}): Promise<void> {
  const actorUid = auth.currentUser?.uid;
  if (!actorUid) return;
  try {
    await setDoc(doc(collection(db, 'medication_audit')), {
      patientId: input.patientId,
      medicationId: input.medicationId,
      actorUid,
      action: input.action,
      before: input.before ?? null,
      after: input.after ?? null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
        console.warn('Medication audit event could not be recorded:', err);
      }
    }
