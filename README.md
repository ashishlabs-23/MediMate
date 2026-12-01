# MediMate — Smart Medication Reminder System

**SDG 3 — Good Health and Well-Being**

A digital medication companion that helps older adults manage their prescribed medication schedules independently while keeping caregivers informed.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18 + TypeScript + Vite + Tailwind CSS |
| Auth & DB | Firebase Auth + Firestore |
| Push Notifications | Firebase Cloud Messaging (FCM) |
| Backend Logic | Firebase Cloud Functions v2 (Node 20) |
| Automation Backend | Node 20 + Express + node-cron (Render) |
| PWA | Vite PWA Plugin + Web Manifest + FCM Service Worker |
| Testing | Vitest (34 unit + 123 E2E = 157 tests) |

**Firebase Project:** `medimate-e27da`

---

## Quick Start

### 1. Prerequisites

- Node.js 18+
- A Firebase project with Firestore, Auth, Functions and FCM enabled

### 2. Clone & Install

```bash
# Install dependencies (use a local path — Google Drive paths cause npm issues)
npm install
```

### 3. Configure Environment

```bash
cp .env.example .env.local
```

Edit `.env.local` with your Firebase config values:

```env
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=medimate-e27da.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=medimate-e27da
VITE_FIREBASE_STORAGE_BUCKET=medimate-e27da.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
VITE_FIREBASE_VAPID_KEY=...
```

> **Note**: Get your VAPID key from Firebase Console → Project Settings → Cloud Messaging → Web Push certificates.

### 4. Run Development Server

```bash
npm run dev
```

App available at `http://localhost:5173`

---

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start Vite dev server |
| `npm run build` | TypeScript check + production build |
| `npm run lint` | ESLint with 0 warnings allowed |
| `npm test` | Run Vitest unit tests |
| `npm run test:rules` | Run Firestore security rules tests |
| `npm run test:e2e` | Run Vitest E2E feature & boundary tests (Tiers 1–4) |
| `npm run test:ui` | Run Playwright responsive & axe-core accessibility suite (`360×800`, `768×1024`, `1366×768`) |
| `npm run test:ui:report` | Open the generated Playwright HTML report |

---

## Dose State Machine

All dose status transitions are handled by the deterministic state machine in `src/domain/stateMachine.ts`.

```
scheduled → due → taken ✓
                → snoozed → due (snooze expired)
                → unconfirmed (T+30m escalation)
                → missed
```

**Intervals** (`src/domain/intervals.ts`):

| Event | Offset |
|---|---|
| Dose due | T+0 |
| Snooze duration | T+10 min (max 1 snooze) |
| Gentle follow-up reminder | T+15 min |
| Caregiver escalation | T+30 min |

---

## Firebase Deployment

```bash
# Deploy Firestore security rules
npx firebase-tools deploy --only firestore:rules --project medimate-e27da

# Deploy Firestore composite indexes
npx firebase-tools deploy --only firestore:indexes --project medimate-e27da

# Build and deploy Cloud Functions
cd functions && npm run build && cd ..
npx firebase-tools deploy --only functions --project medimate-e27da

# Deploy hosting (after npm run build)
npx firebase-tools deploy --only hosting --project medimate-e27da

# Deploy everything
npx firebase-tools deploy --project medimate-e27da
```

> **Render Backend & Keep-Alive**: See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for Render deployment, `/ping` keep-alive setup, `CRON_SECRET` configuration, and `gcloud scheduler` HTTP job commands.

---

## Cloud Functions & Scheduled Jobs

| Function | Schedule | Purpose |
|---|---|---|
| `generateDailyDoseLogs` | Every 30 min (`0,30 * * * *` UTC) | Runs the per-patient IANA timezone midnight cycle: closes past-midnight unresolved doses to `missed` and idempotently pre-populates today's `dose_logs` |
| `closeMissedDoses` | Every 30 min (`0,30 * * * *` UTC) | Transitions unresolved past-midnight doses (`scheduled`, `due`, `snoozed`, `unconfirmed`) to `missed` with `missedAt` for patient timezones in local hour `00` |
| `checkDueDosesAndEscalate` | Every 5 minutes (`*/5 * * * *` UTC) | Bounded 48-hour lookback scan that transitions dose states and sends FCM alerts at T (initial), T+15m (gentle), and T+30m (escalation to patient + caregivers) |

---

## Firestore Collections

| Collection | Purpose |
|---|---|
| `users/{uid}` | User profile, role (`elderly`/`caregiver`), IANA `timezone` (default `Asia/Kolkata`), FCM tokens |
| `care_circles/{patientId}` | Links caregivers to a patient |
| `medications/{medicationId}` | Medication name, dosage, schedule |
| `dose_logs/{doseLogId}` | Daily dose records, status, snooze/escalation/missed tracking |

---

## Accessibility

- **WCAG 2.2 AA** compliant
- Minimum touch target: **44×44 px** (Taken button: 68px height)
- Font scaling: tested up to 200% zoom
- Color contrast: ≥ 4.5:1 for all text

### Older-adult support

- Large, high-contrast medication cards with simple **Taken** and **Snooze** actions.
- Quick schedule presets for common routines: **Morning**, **Morning + evening**, and **Bedtime**.
- Patient-timezone-aware dates and dose scheduling, including daylight/timezone-safe daily generation.
- Clear empty states, screen-reader live announcements, keyboard-focus states, and truthful offline messaging.
- Care Circle sharing for trusted caregivers without exposing a shared default invite code.

### Reliability and data protection

- Daily dose generation is idempotent and avoids duplicate dose records.
- Schedule edits preserve taken/missed history while removing stale pending doses.
- Real accounts never silently fall back to fictional demo medication data after a Firestore failure.
- Firestore rules enforce patient/caregiver boundaries for medication, dose-log, and audit-event access.
- Dose-log updates are limited to approved state and reminder fields; completed doses cannot be rewritten.
- Medication create, update, pause, and resume actions write immutable audit events.
- Browser notifications are supplementary; production deployments should also deploy the scheduled Cloud Functions for server-side state transitions and escalation.

---

## Validation and Deployment Checklist

Run these commands from a local project directory. A local NTFS path is recommended instead of Google Drive if npm or Firebase CLI reports process or file-lock errors.

```bash
npm install
npm run build
npm run lint
npm test
npm run test:rules
```

Deploy the rules and web app after the checks pass:

```bash
npx firebase-tools deploy --only firestore:rules,hosting --project medimate-e27da
```

For scheduled server-side reminders and dose reconciliation, build and deploy the Functions separately:

```bash
cd functions
npm install
npm run build
cd ..
npx firebase-tools deploy --only functions --project medimate-e27da
```

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for Render, Cloud Scheduler, environment variables, and rollback guidance.

---

## Project Structure

```
MediMate/
├── src/
│   ├── domain/           # State machine + intervals (pure logic)
│   ├── types/            # TypeScript interfaces
│   ├── lib/              # Firebase init, Firestore helpers
│   ├── contexts/         # AuthContext
│   ├── hooks/            # useAuth
│   ├── components/       # DoseCard, StatusChip, AppShell, LoginScreen
│   └── pages/            # TodayView (elderly), CaregiverDashboard
├── server/               # Express + node-cron automation backend (Render)
│   ├── src/jobs/         # Daily log generation, EOD closeout, escalation
│   └── tests/            # Backend unit & integration tests
├── functions/src/        # Cloud Functions (v2 scheduled)
├── docs/
│   └── DEPLOYMENT.md     # Render, Cloud Scheduler & Firestore index deployment guide
├── tests/
│   ├── unit/             # 34 unit tests
│   └── e2e/              # 123 E2E tests (Tier 1–4)
├── public/
│   ├── manifest.json     # PWA manifest
│   └── firebase-messaging-sw.js  # FCM service worker
├── firestore.rules       # Security rules
├── firestore.indexes.json # Composite Firestore indexes
├── render.yaml           # Render web service blueprint
├── firebase.json         # Firebase project config
└── .env.example          # Environment variable template
```

---

## What MediMate Does NOT Do

- ❌ Diagnose medical conditions
- ❌ Prescribe or recommend medicines
- ❌ Independently verify that medicine was swallowed
- ❌ Send real SMS (MVP uses in-app + web push only)
- ❌ Adjust medication dosages

> MediMate assists with **reminders and tracking** only.

---

## Implementation Status & Known Limitations

### Completed & Live (`https://medimate-e27da.web.app`)
- **Role-Based Auth & Route Isolation:** `elderly`, `caregiver`, and `dual` role separation with persistent dual-workspace context banners (`Currently managing: My Medicines` / `Currently monitoring: <Patient>`).
- **Permission-Based Care Circle (Phase 1):** Granular permissions (`read`, `write_schedule`, `confirm_doses`, `receive_alerts`) enforced in `firestore.rules` via `/care_circles/{patientId}/members/{caregiverUid}`, plus caregiver removal, invite code rotation, and invite expiration/usage limits.
- **Offline-First Synchronization Queue (Phase 3):** Idempotent local action queue (`src/lib/offlineQueue.ts`) supporting patient dose actions (`taken`, `snooze`) and caregiver medication edits/toggles (`med_update`, `med_toggle_active`) with pending-sync count, automatic reconnect flush, and non-retryable permission error rejection.
- **Medication Reconciliation & Inventory (Phases 4 & 8):** Non-clinical duplicate-name, exact-time overlap, and close-spacing ($\le 30\text{ min}$) warnings in `AddMedicationModal`, plus tablet stock/refill estimation.
- **Adherence Analytics & Escalation (Phases 5 & 6):** Weekly adherence trend comparisons, multi-stage reminder cadence (`T-5m`, `T=0`, `T+2m`, `T+5m`, `T+15m`, `T+30m+`), persisted caregiver alert acknowledgement (`acknowledgedBy`, `acknowledgedAt`), and explicit confirmation dialogs for caregiver **Confirmed Taken** / **Mark Missed** actions.
- **Voice-Assisted Senior Mode & Security Hardening (Phase 7):** Web Speech readout/command confirmation, in-app repeating alarm with **Stop Alarm**, and owner-only FCM token storage at `/users/{uid}/private/push_tokens`.
- **Automated Responsive & Accessibility Suite:** Playwright + `@axe-core/playwright` verification across `360×800`, `768×1024`, and `1366×768` viewports (`>= 44×44 px` touch targets, zero horizontal overflow, WCAG 2.1 AA checks, and keyboard modal focus restoration).
- **Strict Demo Isolation:** Judge/trial demo data (`Ramesh Sharma` / `MED-7892`) is isolated to explicit demo sessions and never mixes with real accounts.

### Known Limitations & Future Work
1. **Browser/PWA Alarm Delivery When Fully Closed:** Web push (FCM) and in-app repeating alarms depend on browser notification permissions and OS background policies; guaranteed lock-screen / app-killed Android alarms require wrapping the app with **Capacitor** and native Android exact-alarm scheduling.
2. **Offline Queue Scope:** `offlineQueue.ts` queues patient dose confirmations/snoozes (`taken`, `snooze`) and caregiver medication edits/active toggles (`med_update`, `med_toggle_active`). Creating brand-new medications (`createMedication`) and redeeming/managing Care Circle invites require active connectivity.
3. **Render Free-Tier Keep-Alive Dependency:** The scheduled backend relies on the 5-minute GitHub Actions workflow (`.github/workflows/render-keepalive.yml` hitting `/ping` and `/api/jobs/check-due-doses`) to prevent Render free-tier sleep; moving to an always-on instance removes this dependency.
4. **Internal Role Naming & Schema:** The patient role is stored internally as `'elderly'` for backward compatibility, and Care Circle permissions are mirrored on both `/care_circles/{patientId}` and `/care_circles/{patientId}/members/{uid}`.
5. **Deferred Clinical Scope:** Doctor interaction, clinical visit summaries, and doctor appointment reminders remain out of scope for the current release.
