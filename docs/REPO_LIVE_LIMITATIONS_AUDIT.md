# MediMate Repository and Live Website Limitations Audit

**Audit date:** 2026-12-03  
**Repository reviewed:** Local MediMate workspace corresponding to the project source  
**Live website reviewed:** `https://medimate-e27da.web.app`

## 1. Main conclusion

The live MediMate site is reachable and presents a polished older-adult medication reminder concept. The landing page communicates the patient/caregiver model, PWA installation, reminders, Care Circle, accessibility, and non-medical scope clearly. However, several live claims are stronger than the guarantees provided by the current repository implementation.

The highest-risk gap is reminder reliability. The live site says that an installed PWA can fire scheduled notifications while the browser tab is closed, but the deployed service worker schedules future reminders with `setTimeout`. A service worker is not a guaranteed long-running alarm process: the browser or operating system may suspend or terminate it. Reliable background reminders require server-triggered push delivery or native Android alarms.

The second major gap is authorization. The repository has started adding member permission documents and UI permission checks, but the Firestore rules still include legacy fallbacks that grant schedule-writing and dose-confirmation access to a caregiver who is in `caregiverIds` but has no member document. The live homepage says permissions define who can manage prescriptions and receive alerts; this is not yet true for every legacy-shaped Care Circle record.

## 2. Live website observations

The live homepage at [medimate-e27da.web.app](https://medimate-e27da.web.app) is publicly reachable and includes:

- Older-adult Simple Mode positioning.
- Patient and caregiver explanations.
- One-tap confirmation and snooze messaging.
- Care Circle and consent language.
- PWA installation instructions.
- Non-medical-advice boundaries.
- FAQ content about closed-app reminders, offline use, and permissions.

The live login, patient, and caregiver routes return the application shell when fetched without an authenticated browser session. This confirms that hosting rewrites are working, but a stateless page fetch cannot exercise Firebase Auth, Firestore subscriptions, notification permission, or responsive interaction behavior. A real browser session is required for final runtime validation.

The deployed manifest is valid for a basic installable PWA. It uses standalone display mode, portrait orientation, `/app/today` as the start URL, and 192px/512px/maskable icons. The portrait-only setting may be inconvenient for tablet caregivers who prefer landscape dashboards. [2]

## 3. Confirmed live-content mismatches

### 3.1 Undo duration is inconsistent

The live page describes the undo behavior in two different ways:

- The Simple Mode preview says “5-second undo”.
- The How It Works section says “8-second undo”.

The repository constant currently uses a five-second undo window. This is a user-facing inconsistency and should be corrected to one value everywhere. [1]

### 3.2 Background PWA alarm claim is too strong

The live FAQ says an installed PWA can fire system notifications at the exact scheduled time even when the browser tab is not open. The deployed service worker receives reminder messages and creates future alarms using `setTimeout`. This is best-effort behavior, not a guaranteed Android alarm. Service workers can be stopped by the browser or operating system before the timer fires. [1] [3]

Recommended wording:

> Installed PWA notifications may work in the background when supported by the browser and device. Delivery is not guaranteed by browser timers. For reliable reminders, keep notifications enabled and use server push or native Android alarms as the authoritative channel.

### 3.3 Permission claim is stronger than rules for legacy records

The live page says permissions define who can view timelines, manage prescriptions, and receive alerts. The repository rules include permission-aware member-document helpers, but also allow legacy caregivers without a `members/{uid}` document to write schedules and confirm doses:

```firestore
|| (isCaregiverFor(patientId) && !exists(.../members/$(uid())))
```

This compatibility path is understandable during migration, but it means the live permission claim is not universally true yet. [1] [4]

### 3.4 Offline claim needs more precise wording

The live page says the app is “offline-ready” and can keep recording schedules during network drops. The repository has a local queue for some dose actions. However, not every action has identical offline semantics, and local browser storage is not equivalent to durable server persistence. The UI must distinguish:

- Saved to Firestore.
- Queued locally.
- Failed and not queued.
- Waiting for synchronization.

## 4. Repository limitations confirmed by source review

### P0 — Fix before calling the app production-ready

#### 4.1 Legacy caregiver permission bypass

The current rules define `canWriteSchedule` and `canConfirmDoses` with a fallback for caregivers who are present in the legacy `caregiverIds` array but do not have a member document. This grants broad access to incomplete or migrated records.

**Fix:** Remove the fallback after migrating all existing members. During migration, use an explicit temporary `migrationRequired` state rather than silently granting full access. A caregiver without an active member document should be read-only or denied.

#### 4.2 Care Circle document updates remain broad

The parent `care_circles/{patientId}` rule still allows an existing caregiver in `caregiverIds` to update the parent document. The rule does not fully constrain which fields that caregiver may change. A caregiver may therefore be able to alter embedded membership arrays or other Care Circle metadata depending on the client write.

**Fix:** Allow the patient to manage the parent document. Allow caregiver self-join only through a narrow, field-restricted transaction. Move member records and permissions to `care_circles/{patientId}/members/{uid}` and prohibit ordinary caregivers from updating other members.

#### 4.3 Dose-log creation is coupled to schedule-write permission

The rules currently permit dose-log creation through `canWriteSchedule`. This allows a schedule-writing caregiver or patient to create dose logs, but it also means dose generation and dose confirmation are not clearly separated. A user who can write schedules may create arbitrary dose records unless all fields are validated.

**Fix:** Prefer a server-controlled dose-generation function. If client creation remains necessary, validate medication ID, patient ID, scheduled date, schedule version, allowed status, and timestamp relationship in rules or a trusted backend.

#### 4.4 Reminder state authority is split

The repository contains client-side reminder transitions, service-worker timer reminders, and backend/Cloud Function logic. Multiple actors can update the same dose status and send notifications.

**Fix:** Make one backend process authoritative for state transitions and escalation. Client and service-worker reminders should be supplementary and idempotent. Use notification IDs such as:

```text
{doseId}:due
{doseId}:gentle
{doseId}:caregiver
{doseId}:primary
```

#### 4.5 Browser/PWA alarms are not guaranteed

The deployed service worker schedules future alarms with `setTimeout`. This helps while a worker remains active, but it cannot guarantee delivery after suspension, device reboot, battery optimization, browser eviction, or OS restrictions.

**Fix:** Use server-sent FCM messages for web/PWA alerts and native Android exact alarms through Capacitor for the strongest older-adult experience. Keep the browser timer only as a convenience layer.

### P1 — High priority

#### 4.6 Notification click always opens the patient Today route

The service worker notification click handler opens `/app/today` regardless of whether the notification belongs to a caregiver alert, a selected patient, or a different workspace. A caregiver who clicks an escalation notification may be sent to the wrong context.

**Fix:** Include a safe target route and patient ID in notification data, validate it after authentication, and open the caregiver dashboard with the correct patient selected.

#### 4.7 Notification tags may collapse distinct alert events

Background FCM notifications use a tag based on notification type and dose ID. This is useful for deduplication, but repeated alert stages need deliberately distinct tags. Otherwise, a later notification can replace an earlier alert or fail to produce the intended repeated signal.

**Fix:** Include the escalation stage in the tag and maintain a server-side notification-delivery record.

#### 4.8 Quiet hours are partly client-local

The escalation policy is stored in `localStorage`. That means it is device-specific, not shared across the patient and caregiver devices. A patient may configure quiet hours that the backend does not know about, while a caregiver’s device may use a different policy.

**Fix:** Store authoritative patient alert policy in Firestore, including timezone, quiet hours, high-priority overrides, and caregiver routing. Keep local storage only as a temporary cache.

#### 4.9 Patient timezone is not yet the only time source

The project has timezone-aware utilities, but any remaining browser-local `Date` construction in schedule reconciliation, caregiver history, formatting, or alert calculations can cause cross-timezone errors.

**Fix:** Centralize all date operations behind one timezone utility module and test around midnight, daylight-saving transitions, and caregivers in different countries.

#### 4.10 Offline action conflict handling is incomplete

The queue deduplicates pending actions by dose ID and action type, which is useful. However, it does not fully model ordering conflicts such as:

- Patient marks taken offline.
- Caregiver marks missed online.
- Patient reconnects later.
- Two devices confirm the same dose.

**Fix:** Add action sequence numbers, server timestamps, actor IDs, conflict policy, and an immutable action log. Do not silently choose the last client write for clinically meaningful state.

#### 4.11 Local storage is not ideal for an older-adult health workflow

The offline queue uses `localStorage`. It is simple, but it is synchronous, has limited capacity, can be cleared by the browser, and does not provide strong transactional semantics.

**Fix:** Use IndexedDB for queued actions and cached schedules. Encrypt or minimize locally stored sensitive data where practical.

#### 4.12 Caregiver acknowledgement should be server-persisted

The caregiver interface has acknowledgement behavior, but local acknowledgement state can disappear after refresh or remain invisible to other caregivers unless a dose field is updated.

**Fix:** Persist alert acknowledgement as a separate action record with `acknowledgedBy`, `acknowledgedAt`, patient ID, dose ID, and resulting action.

### P2 — Product and usability limitations

#### 4.13 The internal role name `elderly` is not ideal

The repository uses `elderly` as the patient role. Use `patient` internally and “Older adult” in user-facing copy. This is clearer and more respectful.

#### 4.14 Dual-user workspace context should be stronger

The app has a dual workspace banner and role switcher, but the active patient/workspace should be displayed next to every write action. A dual user should see “My medicines” versus “Monitoring: [patient]” before adding or editing anything.

#### 4.15 Caregiver errors must never look like success

Every real-account write should show pending state, confirm server success, or roll back with a clear message. Console warnings are not enough for medication actions.

#### 4.16 Patient empty states need more detail

“No doses scheduled today” should distinguish:

- No medications added.
- Medications exist but none apply today.
- All medications are paused.
- Data is offline or stale.
- The schedule is still loading.

#### 4.17 The patient needs a dedicated medication list

Today’s timeline is not a complete prescription-management view. Add a “My Medicines” page with active/paused status, instructions, start/end date, refill estimate, and caregiver visibility.

#### 4.18 No strong performance evidence is exposed

The project should measure:

- First contentful paint.
- Largest contentful paint.
- Firestore subscription time.
- Time to show today’s doses.
- Time to confirm a dose.
- Queue synchronization time.
- Notification delivery latency.

## 5. Live-site and repository security observations

The Firebase web configuration visible in the service worker contains a Firebase API key. This is normal for Firebase web applications because the key identifies the project rather than acting as a secret. The security boundary must therefore be Firestore rules, Auth, App Check, and backend authorization—not hiding the web key. [3]

The live site should enable and verify Firebase App Check where compatible. It should also restrict authorized domains, enforce email verification where required, rate-limit invite lookup/redemption, expire invite codes, and monitor permission-denied spikes.

The public landing page does not appear to expose patient data without authentication. However, that should be verified with automated security tests against every Firestore collection and storage path, not only by checking the visible website.

## 6. Recommended improvements that would make the live product substantially better

### First priority: trustworthy reminder delivery

Use this hierarchy:

```text
Cloud backend:
  authoritative dose transitions
  FCM caregiver/patient notifications
  deduplication and delivery records

PWA:
  foreground reminders
  service-worker best-effort notification
  offline cached view

Capacitor Android:
  exact native alarm
  vibration and lock-screen action
```

### Second priority: real role-based access control

Use member subcollection documents with:

```ts
{
  status: 'active' | 'revoked' | 'invited',
  permissions: ['read', 'write_schedule', 'confirm_doses', 'receive_alerts'],
  role: 'primary' | 'secondary'
}
```

Make Firestore rules the final authority. Do not retain a full-access legacy fallback after migration.

### Third priority: reliable offline synchronization

Move the queue to IndexedDB, add conflict rules, display pending actions clearly, and maintain an audit history for actions performed by multiple devices.

### Fourth priority: older-adult convenience

Add a dedicated “My Medicines” screen, larger status labels, one-step voice readout, clear active-workspace labels, a persistent help/contact button, refill estimates, and an alert acknowledgement timeline.

## 7. Final priority list

1. Correct the live FAQ so it does not promise exact background alarms from service-worker timers.
2. Fix the 5-second versus 8-second undo copy mismatch.
3. Remove or tightly restrict the legacy caregiver permission fallback.
4. Restrict parent Care Circle updates and migrate members to subcollection documents.
5. Make backend dose transitions and notification delivery authoritative.
6. Route notification clicks to the correct patient/workspace.
7. Move quiet-hours policy from local storage to the patient’s synchronized profile.
8. Separate network failures from permission/validation failures.
9. Use IndexedDB and explicit conflict resolution for offline actions.
10. Add Playwright, accessibility, security-rule, and notification-contract tests.
11. Add performance monitoring and real-device PWA notification tests.
12. Add My Medicines, refill tracking, and persistent alert activity history.

## References

[1]: https://medimate-e27da.web.app "MediMate live website and product claims"
[2]: https://medimate-e27da.web.app/manifest.json "MediMate deployed PWA manifest"
[3]: https://medimate-e27da.web.app/firebase-messaging-sw.js "MediMate deployed Firebase messaging service worker"
[4]: G:/My%20Drive/Projects/MediMate/firestore.rules "MediMate Firestore security rules"
[5]: G:/My%20Drive/Projects/MediMate/src/hooks/useReminderScheduler.ts "MediMate browser reminder scheduler"
[6]: G:/My%20Drive/Projects/MediMate/src/lib/offlineQueue.ts "MediMate offline action queue"
[7]: G:/My%20Drive/Projects/MediMate/src/lib/escalationPolicy.ts "MediMate escalation policy"
