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
| Testing | Vitest (unit, rules, E2E) + Playwright + `@axe-core/playwright` (UI & accessibility) |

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

## How MediMate Works

### 1. Patient Today View (`elderly` & `dual` personal workspace)
- **Single-Column Focus:** Displays one prominent **Next Due Dose** card with large `>= 44×44 px` **Taken ✓** and **Remind Me in 10 min** buttons, followed by **Remaining Today** for later doses.
- **Safety Guards:** Includes an **8-second Undo toast** after marking a dose taken, a **2-hour early confirmation guard** (prevents accidentally confirming a dose way too early), and a **max 1 snooze** limit per dose.
- **Dual-User Separation:** Users with the `dual` role can switch between **My Medicines** (their own schedule, including a collapsible **My Medicines** overview) and **Caregiver Dashboard** (monitoring linked patients) using the header switcher.

### 2. Voice Assist Agent (`src/lib/voiceCommands.ts` + `src/lib/sound.ts`)
- **Browser Locale & Live Feedback:** Uses Web Speech Recognition with the device's English locale (`en-IN` fallback), live interim transcripts (`"Hearing: ..."`), and a toggleable **Stop Listening** button.
- **Supported Voice Commands:**
  - **Next dose:** *"What medicine is next?"*, *"Which medicine is due?"*, *"Repeat instructions"* → Reads and speaks the next scheduled medicine, dosage, and instructions.
  - **Time-of-day queries:** *"What is the dose for morning?"*, *"Afternoon medicines"*, *"Evening doses"*, *"Night / bedtime pills"* → Filters today's doses by time of day in the patient's timezone (`05:00–11:59`, `12:00–16:59`, `17:00–20:59`, `21:00–04:59`) and reads them aloud.
  - **Full today's schedule:** *"What medicines are scheduled today?"*, *"Remaining medicines"* → Summarizes and speaks all doses for today.
  - **Mark taken / Snooze (2-step confirmation):** *"Mark as taken"*, *"I had my tablet"*, *"Snooze"*, *"Remind me later"* → Opens a confirmation prompt and speaks it aloud; users can tap **Yes, Confirm / Cancel** or say **"Yes"** / **"No"** hands-free.
  - **Caregiver help & alarm stop:** *"Call caregiver"* / *"Help"* opens the **Need Help?** modal; *"Stop alarm"* / *"Silence"* stops an active in-app repeating alarm.
- **Out-of-Scope & Mobile Fallbacks:**
  - **Irrelevant questions** (e.g. *"What is the weather today?"*, *"Tell me a joke"*) are rejected as out-of-scope (`unknown`) and replied to with: *"I can only help with your MediMate medicines and reminders..."* plus example commands.
  - **Mobile / Mic Errors:** Specific errors (`not-allowed`, `no-speech`, `audio-capture`, `network`) are preserved and shown with one-tap fallback chips (**Read Next**, **Today's Medicines**, **Call Caregiver**) and a **Dismiss** button.

### 3. Multi-Stage Reminders & Alarms
- **In-App & Web Push Cadence:** Sends **T-5m** early warning, **T=0** due reminder (with in-app repeating chime + spoken reminder and **Stop Alarm** button), **T+2m** and **T+5m** follow-ups, **T+15m** gentle reminder, and **T+30m+** caregiver escalation.
- **Background Automation:** Render (`server/src/index.ts`) runs a 1-minute cron (`* * * * *`) kept awake by a 5-minute GitHub Actions workflow (`.github/workflows/render-keepalive.yml` hitting `/ping` and `/api/jobs/check-due-doses`).

### 4. Caregiver Dashboard, Care Circle & Medicine Forms
- **Monitoring & Escalation:** Caregivers link via `MED-XXXXXX` invite codes, view compliance badges and 7-day history, acknowledge escalations (persisted via `acknowledgedBy` / `acknowledgedAt`), and confirm/miss unresolved doses behind an explicit confirmation dialog.
- **Caregiver Help Phone:** Both the caregiver (in the Care Circle sidebar) and patient (in **Family & Care Circle**) can save a **Caregiver Help Phone** number (`caregiverPhone`) used by the patient's one-tap **Call Caregiver** (`tel:`) button in **Need Help?**.
- **Medicine Forms & Safety Warnings:** Supports **Round**, **Capsule**, **Oval**, **Square**, **Eye / Ear Drops**, **Syrup / Liquid**, **Inhaler**, **Injection**, and **Cream / Ointment**, with duplicate-name, exact-time, and $\le 30\text{ min}$ spacing warnings plus tablet refill estimation.
- **Offline Sync & Token Privacy:** Patient `taken`/`snooze` and caregiver `med_update`/`med_toggle_active` queue offline (`permission-denied` errors are never queued), and FCM tokens are stored in owner-only `/users/{uid}/private/push_tokens`.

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
5. **Voice Assist Limitations & Cons:**
   - **Browser & Network Dependency:** Web Speech Recognition (`SpeechRecognition` / `webkitSpeechRecognition`) is unsupported in Firefox and some embedded WebViews, and Chrome/Android Chrome require an active internet connection for speech-to-text.
   - **Short Silence Timeout on Mobile:** Mobile browsers often stop listening (`no-speech`) if an older adult pauses for a few seconds before speaking; MediMate mitigates this with clickable **"Try saying or tap"** prompt chips.
   - **English-Only Rule-Based Parser:** Supports deterministic English commands (no regional languages like Hindi/Marathi or open-ended clinical Q&A) and requires tapping **Voice Assist** first (browsers disallow always-on wake-word listening).
   - **Device TTS Differences:** `speechSynthesis` voice quality varies by OS, and playback stops if the phone screen is locked.
6. **Deferred Clinical Scope:** Doctor interaction, clinical visit summaries, and doctor appointment reminders remain out of scope for the current release.
