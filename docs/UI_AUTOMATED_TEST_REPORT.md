# MediMate Automated UI and Behavior Test Report

**Project:** MediMate
**Date:** 2026-12-01
**Scope:** Patient Today view, caregiver dashboard, dual-user navigation, responsive layout, accessibility, dose interactions, reminders, offline behavior, and Care Circle controls.

## 1. Executive summary

MediMate has a strong accessibility-oriented interface and a clear patient/caregiver split. The main UI structure is appropriate for older adults: large touch targets, prominent medication actions, voice assistance, visible reminder status, and high-contrast/large-text settings.

The automated runtime suite could not be executed in this environment. The Windows terminal failed before starting Node/npm with:

```text
CreateProcessSecurityEnvironment failed
HRESULT = 0x80070020
```

Therefore, this report does **not** claim passing browser screenshots, pixel measurements, or successful runtime tests. The findings below combine the available source review with a static responsive/layout audit. Runtime validation is still required after the terminal issue is resolved.

## 2. Automated execution results

| Check | Command | Result | Meaning |
|---|---|---|---|
| Production build | `npm run build` | Not executed | Terminal process failed before npm started |
| Unit tests | `npm test` | Not executed | Terminal process failed before npm started |
| Lint | `npm run lint` | Not executed | Terminal process failed before npm started |
| Firestore rules tests | `npm run test:rules` | Not executed | Terminal process failed before npm started |
| Browser E2E/UI tests | No browser runner exposed in current package scripts | Not executed | Current package does not expose a Playwright/Cypress command |
| Pixel/screenshot measurements | Browser unavailable | Not executed | No live viewport was available |

The package currently exposes Vitest-based commands but no dedicated browser automation command. The existing README describes E2E coverage, but the current `package.json` does not expose the documented E2E command. This should be corrected so the test inventory and runnable scripts agree.

## 3. Recommended viewport test matrix

The following viewports should be automated with screenshots and accessibility checks:

| Profile | Viewport | Main purpose |
|---|---:|---|
| Small Android portrait | 360 × 800 | Older low-cost phone, narrow wrapping |
| Standard Android portrait | 390 × 844 | Common modern phone |
| iPhone portrait | 393 × 852 | iOS responsive behavior |
| Tablet portrait | 768 × 1024 | Caregiver tablet use |
| Laptop | 1366 × 768 | Common desktop dashboard |
| Large desktop | 1440 × 900 | Maximum content width and spacing |
| Browser zoom | 200% | WCAG reflow and text scaling |

Each viewport should test:

- No horizontal scrolling.
- No clipped buttons or text.
- Every interactive element remains at least 44 × 44 CSS pixels.
- The medication name, dosage, status, and action remain visible together.
- Header controls wrap without overlapping.
- Modals remain inside the viewport.
- Focus indicators remain visible.
- Keyboard tab order follows visual order.
- Screen-reader labels are unique and meaningful.

## 4. Static layout position review

These positions are based on the current DOM structure and Tailwind classes. They are expected layout positions, not browser-measured coordinates.

### 4.1 Shared AppShell

| Element | Current position | Expected behavior | Review |
|---|---|---|---|
| Header | Full width, top of viewport | Persistent top navigation | Good |
| Main nav content | Centered, `max-w-5xl`, horizontal padding `px-4` | Prevents overly wide content | Good |
| Logo | Left side of header | Stable brand anchor | Good |
| Dual role switcher | Between logo and right controls | Should remain visible for dual users | Needs narrow-screen test; three header groups may wrap awkwardly |
| Role badge | Right controls, hidden below `sm` | Saves mobile space | Good, but role context disappears on small screens |
| Settings | Right control group | 44 px minimum target | Good |
| Sign out | Right control group | 44 px minimum target | Good |
| Workspace banner | Immediately below nav for dual users | Clarifies active workspace | Good; should be visually stronger than a small text line |
| Offline/sync banner | Below trial/workspace banners | Full-width status | Good; text may become tall at 360 px |
| Main content | Full width below header | Screen-specific | Good |

### 4.2 Patient Today view

| Element | Current position | Expected behavior | Review |
|---|---|---|---|
| Content container | Centered, `max-w-lg`, `px-4`, `py-6` | Comfortable one-column reading width | Good for older adults |
| Date and greeting | Top-left of content | First orientation element | Good |
| Family Circle button | Greeting header right side | Access sharing/help | May wrap beside Add Med on 360 px |
| Add Med button | Greeting header right side | Primary medication action | Strong contrast and 44 px target |
| Senior Assist bar | Below greeting, flex-wrap | Voice Assist, Read Next, Help, reminder status | Good concept; at 360 px it will occupy multiple rows |
| Reminder status pill | Inside assist bar | Tells user if push reminders are active | Good; wording should explain how to enable notifications |
| Voice feedback | Below assist bar | Screen-reader and visual feedback | Good |
| Voice confirmation banner | Below feedback | Confirm sensitive voice action | Good; needs focus management when opened |
| Active alarm banner | Below confirmation/feedback | Stop Alarm button | Good; should remain sticky or repeated for very important doses |
| Error banner | Above dose content | Save/network failures | Good, but failed actions must also roll back UI |
| Dose timeline | One-column stack | Large medication cards | Appropriate for older adults |
| Taken/Snooze actions | Inside dose cards | Main task actions | Must be verified at 360 px and 200% zoom |
| Empty state | Centered card | Explains no doses | Should distinguish no prescription, no dose today, and offline data |
| Care Circle area | Lower part of page | Family and caregiver management | Should be reachable without excessive scrolling |

### 4.3 Caregiver dashboard

| Element | Current position | Expected behavior | Review |
|---|---|---|---|
| Dashboard heading | Top-left of centered `max-w-5xl` container | Page orientation | Good |
| Current patient text | Under heading for dual users | Prevents wrong-patient actions | Good but should be shown for every caregiver, not only dual users |
| Patient switcher | Header right side | Select linked patient | Good; long patient names need truncation/wrapping test |
| Error banner | Below header | Operational feedback | Good |
| Link Patient card | Centered `max-w-xl` card | Used when no patient is linked | Good |
| Escalation alert banner | Above summary badges | High-priority alert | Good placement; actions can wrap heavily on small screens |
| Compliance badges | Four-column desktop, two-column mobile | Quick adherence summary | Good; test 320/360 px text wrapping |
| Main dashboard grid | Two-thirds timeline + one-third Care Circle on large screens | Desktop monitoring layout | Good |
| Dose timeline | Left side on large screens | Main monitoring content | Good |
| Care Circle panel | Right side on large screens | Context and members | Should move above timeline on small screens if urgent actions are present |
| Medication management | Lower dashboard section | Add/edit/pause medicines | Needs permission and failed-write behavior tests |

## 5. Accessibility review

### Positive findings

- Many buttons use `min-h-touch` and explicit 44 px minimum sizing.
- Important feedback uses `role="status"` or `aria-live`.
- The patient dose area has a live region for confirmations.
- The voice confirmation component uses `role="alertdialog"`.
- Icons generally use `aria-hidden` where text labels exist.
- High-contrast and large-text modes are supported.
- The patient screen includes voice assistance and “Read Next”.
- The app shows an explicit reminder-status pill instead of hiding notification state.

### Accessibility issues requiring runtime verification or fixes

1. **Focus management:** Opening the settings modal, help modal, add-medication modal, and voice confirmation should move focus into the modal and return focus to the triggering button on close.
2. **Dialog escape behavior:** Verify Escape closes dialogs and that background controls are inert while a modal is open.
3. **Header context on mobile:** The role badge is hidden below `sm`; dual users may lose visible role/workspace context on small screens.
4. **Long labels:** “Primary Escalation (60m+)” and alert action groups may wrap unpredictably at 360 px.
5. **Color dependence:** Verify status is conveyed through text and icon, not only color.
6. **Voice support fallback:** When speech recognition is unavailable, the interface should clearly state that only read-aloud is available.
7. **Screen-reader order:** Confirm the active alarm appears before the dose timeline and is announced once, not repeatedly after every Firestore update.
8. **200% zoom:** Verify no horizontal scroll and that the patient card actions remain usable.

## 6. Confirmed behavior and logic risks

### P0 — Must fix before production

#### A. Permission checks are not fully enforced by Firestore rules

The UI calculates `canWriteSchedule` and `canConfirmDoses`, but the security model must independently enforce these permissions. Client-side hiding is not authorization.

**Fix:** Store authoritative member documents under:

```text
care_circles/{patientId}/members/{caregiverUid}
```

and enforce `read`, `write_schedule`, `confirm_doses`, and `receive_alerts` in Firestore rules.

#### B. Permission errors can enter the offline queue

A failed dose write is queued broadly after any error. A permission-denied error will never succeed on retry.

**Fix:** Queue only network/unavailable errors. Display permission errors immediately and do not retry them.

#### C. Optimistic patient/caregiver UI can remain incorrect after failed writes

Snooze, caregiver confirmation, and some medication operations update local state before the server confirms success. Some catch blocks log errors without rolling back.

**Fix:** Use pending state plus rollback, or rely on Firestore subscription as the authoritative state.

The patient snooze path is especially important: unlike the taken-dose path, it does not enqueue the action when the browser is offline. It can therefore show a dose as snoozed locally while losing the snooze after refresh or reconnection.

**Fix:** Route snooze through the same offline action queue as taken actions, or block the action while offline and clearly explain why it was not saved.

#### D. Reminder authority is split

Browser timers, service-worker reminders, Cloud Functions, and state-machine logic can update the same dose. This can produce duplicate notifications or competing status updates.

**Fix:** Make Cloud Functions authoritative for server state and escalation. Make browser/PWA notifications supplementary and idempotent.

### P1 — High priority

#### E. Caregiver dose confirmation needs a persisted audit/acknowledgement model

Local acknowledgement state disappears on refresh and is not visible to other caregivers.

**Fix:** Persist acknowledgement and action history with `acknowledgedBy`, `acknowledgedAt`, and resolution type.

#### F. “Confirmed Taken” and “Mark Missed” need explicit confirmation dialogs

These actions materially change adherence history. Require confirmation and show the patient, medicine, dosage, and scheduled time.

#### G. Time display must consistently use the patient timezone

Every date, time, schedule edit, history item, and caregiver alert should use the patient timezone. Avoid browser-local `Date` construction for patient schedules.

#### H. Patient profile data should be minimized for caregivers

Do not expose FCM tokens or unnecessary private fields through broad `/users/{uid}` reads. Create a caregiver-safe profile projection.

#### I. Care Circle member arrays are vulnerable to concurrent overwrite

Move membership and permissions into subcollection documents and update them transactionally.

#### J. Invite codes need expiration and revocation

Add expiry, redemption count, revocation, and optionally intended invitee email.

### P2 — Improvement opportunities

- Add an explicit `patient` role instead of using `elderly` internally.
- Separate account role from active workspace.
- Add medication schedule versioning.
- Add refill stock tracking.
- Add adherence analytics and exportable reports.
- Add patient-specific alert routing and quiet hours.
- Add one-tap “My Medicines” page separate from today’s dose list.

## 7. Interaction test plan to automate next

### Patient scenarios

1. Sign in as a patient.
2. Verify Today view loads with no medication data.
3. Add a medication.
4. Confirm only the correct dose log is created.
5. Mark a dose taken.
6. Use Undo within five seconds.
7. Snooze once.
8. Attempt a second snooze and verify it is blocked.
9. Attempt early confirmation and verify the two-hour rule.
10. Simulate offline mode and confirm an action shows queued status.
11. Reconnect and verify exactly one synchronized action.
12. Simulate permission failure and verify no queue entry is created.

### Caregiver scenarios

1. Sign in as a caregiver with no linked patient.
2. Verify the link-patient card appears.
3. Redeem an active invite.
4. Switch between two linked patients.
5. Verify date and time are rendered in each patient’s timezone.
6. Test read-only caregiver behavior.
7. Verify schedule editing is blocked for read-only members.
8. Verify dose confirmation is blocked without `confirm_doses`.
9. Confirm an alert and refresh; acknowledgement must persist.
10. Confirm a dose and verify an audit record.
11. Revoke caregiver access and verify live subscriptions stop showing records.

### Dual-user scenarios

1. Sign in as a dual user.
2. Verify the default workspace is clearly shown.
3. Switch to caregiver workspace.
4. Verify personal medicines are not confused with the selected patient.
5. Switch back to personal workspace.
6. Confirm the active patient/context label changes immediately.
7. Attempt an action with a stale selected patient and verify it is rejected.

### Responsive scenarios

1. Run all flows at 360 × 800.
2. Run all flows at 390 × 844.
3. Run caregiver dashboard at 768 × 1024.
4. Run dashboard at 1366 × 768.
5. Run at 200% browser zoom.
6. Capture screenshots after every major state.
7. Assert no horizontal scroll.
8. Assert button bounding boxes are at least 44 × 44.

## 8. Recommended browser automation setup

Add Playwright for real browser testing:

```bash
npm install -D @playwright/test
npx playwright install chromium
```

Add scripts:

```json
{
  "test:e2e": "playwright test",
  "test:e2e:ui": "playwright test --ui",
  "test:e2e:report": "playwright show-report"
}
```

Recommended artifacts:

```text
artifacts/
  screenshots/
  videos/
  traces/
  accessibility/
```

Each test should capture:

- Screenshot.
- Console errors.
- Failed network requests.
- Accessibility violations.
- Bounding-box measurements for key controls.
- Viewport and browser metadata.

## 9. Final verdict

### What is already good

- Patient layout is appropriately narrow and task-focused.
- Caregiver dashboard has a sensible desktop two-column structure.
- Large touch targets are present throughout the main flows.
- Voice assistance and active alarm controls are valuable for older adults.
- Timezone-aware patient date generation is a strong improvement.
- The UI communicates reminder and offline status more clearly than a basic MVP.

### What is not yet at its best

- Runtime UI tests and screenshots are not currently executable in this environment.
- The package scripts do not expose a browser E2E command.
- Authorization is still stronger in the UI than in the backend rules.
- Failed writes can leave optimistic UI state that does not match Firestore.
- Permission errors can be treated as offline retryable failures.
- Reminder state authority is split between browser and backend paths.
- Mobile header and alert-action wrapping need real viewport validation.
- Caregiver alert acknowledgement needs persistent shared state.
- Patient timezone handling requires a final end-to-end audit.

### Priority order

1. Fix backend permission enforcement.
2. Separate permission errors from offline errors.
3. Roll back or confirm all optimistic writes.
4. Choose one authoritative reminder/state-transition service.
5. Add Playwright and axe-based browser testing.
6. Validate 360 px, 390 px, tablet, desktop, and 200% zoom layouts.
7. Persist caregiver acknowledgement and audit actions.
8. Add analytics, refill tracking, and a dedicated My Medicines page.

MediMate is close to a strong final-year project, but the final quality depends more on authorization correctness, reliable synchronization, and measured UI testing than on adding many more screens.
