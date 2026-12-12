# School Coverage Portal — Architecture & Agent Context (`AGENTS.md`)

## 1. Project Overview & Core Constraints
This project is an open-source, turn-key **School Class Coverage & Substitute Management Portal** built entirely on **Google Sheets + Google Apps Script (`HtmlService`)**.

### Strict Product & Operational Constraints
1. **Zero Infrastructure / Zero Hosting Cost:** Must run 100% free inside a school district's existing Google Workspace for Education tenant. No external databases (no Supabase, Firebase, or GCP Firestore requiring billing/service accounts).
2. **Zero Data Custody / Zero Vendor Liability:** Distributed via the **"Make a Copy"** Google Sheet template pattern on GitHub. When a school admin copies the template, they own the code and data inside their own domain. This avoids FERPA/COPPA vendor liability and bypasses Google's CASA Tier 2 security audit required for public Marketplace apps.
3. **Internal Workspace Email Only:** All notifications must use native `MailApp.sendEmail()` so emails originate from internal `@school.edu` accounts and never trip external DMARC/SPF filters (while keeping the minimal send-only `script.send_mail` scope).
4. **No-Games Administrative Analytics:** Track objective coverage metrics only (total periods covered YTD, department load, period frequency, last coverage date). **Never** deduct points or penalize teachers for being absent, and **do not** include gamified rewards, badges, or leaderboards.

---

## 2. Core Architecture: Event Sourcing + CQRS on Google Sheets

Google Sheets lacks native cell-level ACID transactions (`Range.setValue()` overwrites concurrently without warning), and `LockService` introduces up to 30-second blocking bottlenecks. 

To achieve lock-free atomicity using only Google Sheets, this app uses **Event Sourcing + CQRS (Command Query Responsibility Segregation)**:

1. **Atomic Append-Only Writes (`Event_Log`):** While cell overwrites collide, `Sheet.appendRow()` is natively atomic on Google's servers—concurrent calls queue and stack chronologically without overwriting each other.
2. **Fencing Tokens (`Offer_ID`):** Every open coverage slot is assigned a unique `Offer_ID` (e.g., `2026-10-13_P1_Doe_a8f2`). If a claimed slot is released/canceled or swapped, the old `Offer_ID` receives a `RELEASE` event and a brand-new `Offer_ID` is emitted with an `OPEN` event.
3. **Top-Down `VLOOKUP` First-Write-Wins (`Materialized_View`):** Google Sheets `VLOOKUP(..., FALSE)` scans strictly top-to-bottom and returns the **first chronological match**. Because `appendRow()` stacks concurrent `CLAIM` events chronologically, `VLOOKUP` natively resolves race conditions in C++ formula memory.
4. **Synchronous Flush Verification (`SpreadsheetApp.flush()`):** Immediately after appending a `CLAIM` row, the backend calls `SpreadsheetApp.flush()` to force formula recalculation on `Materialized_View`, then reads back the view to verify whether the current user's email won the race before sending confirmation emails.
5. **Midnight Compaction (`Historical_Archive`):** A nightly time-driven trigger copies the final state of past dates from `Materialized_View` into `Historical_Archive` and clears processed events from `Event_Log` so daily active row counts stay low.

---

## 3. Architectural Invariants (CRITICAL RULES FOR CODING AGENTS)

- **RULE 1 — NEVER Mutate State via `setValue()`:** Never use `setValue()` or `setValues()` to update coverage status on the active board. All state transitions (`OPEN`, `CLAIM`, `RELEASE`, `REQUEST_RELEASE`, `DENY_RELEASE`, `CANCEL_RELEASE`, `EXEMPT`, `UNEXEMPT`) MUST be appended to `Event_Log`.
- **RULE 2 — NEVER Use `LockService` for Slot Claims:** Rely on `appendRow()` + `SpreadsheetApp.flush()` + read-back verification against `Materialized_View`.
- **RULE 3 — Always Re-issue `Offer_ID` on Release or Swap:** Never reuse a canceled or swapped `Offer_ID`. Append a `RELEASE` row for the old `Offer_ID` and append a new `OPEN` row with a fresh UUID suffix.
- **RULE 4 — Keep Analytics Strictly Objective:** Do not count teacher absences as negative points. Do not build reward tiers or game mechanics. Never penalize teachers who cover frequently in RL recommendation scoring.
- **RULE 5 — Keep Every Source File `<= 500` Lines (Anti-Monolith Invariant):** Every `.gs`, `.html`, and `.js` source file (excluding generated `demo.html`, `docs/index.html`, and `package-lock.json`) MUST stay at or under **500 lines**, enforced by `scripts/check-structure.js`.
- **RULE 6 — Always Run `npm run verify` Before Finishing:** Any code change MUST pass `npm run verify` (`npm run build && npm run lint && npm test`), which executes `eslint`, `scripts/lint-gs.js`, `scripts/lint-client.js`, `scripts/check-structure.js`, and all unit/security/structure test suites.

---

## 4. Google Sheet Tab Schemas & Exact Formulas

The bound Google Spreadsheet requires **5 tabs**:

### Tab 1: `Event_Log` (Hidden Write-Only Ledger)
- **Headers (`A1:I1`):** `Timestamp` | `Date_Str` | `Offer_ID` | `Absent_Teacher` | `Period` | `Location` | `Action` | `Actor_Email` | `Actor_Name`
- **Valid `Action` Values:** `OPEN`, `CLAIM`, `RELEASE`, `REQUEST_RELEASE`, `DENY_RELEASE`, `CANCEL_RELEASE`, `EXEMPT`, `UNEXEMPT`, `GRANT_ADMIN`, `REVOKE_ADMIN`, `ROSTER_EDIT`, `ROSTER_DELETE`, `ROSTER_IMPORT`, `ROSTER_RESTORE`, `SETTINGS_UPDATE`

### Tab 2: `Materialized_View` (Computed Live Daily State)
- **Headers (`A1:G1`):** `Date_Str` | `Offer_ID` | `Absent_Teacher` | `Period` | `Location` | `Covering_Email` | `Covering_Name`
- **Formula in `A2`** (filters active `OPEN` offers that have not been released):
```excel
=IFERROR(
  FILTER(
    Event_Log!B2:F,
    Event_Log!G2:G = "OPEN",
    ISNA(MATCH(Event_Log!C2:C, IFERROR(FILTER(Event_Log!C2:C, Event_Log!G2:G = "RELEASE"), ""), 0))
  ),
  ""
)
```
- **Formula in `F2`** (resolves the first chronological `CLAIM` per `Offer_ID` via top-down `VLOOKUP`):
```excel
=ARRAYFORMULA(
  IF(B2:B = "", "",
    IFNA(
      VLOOKUP(
        B2:B,
        IFERROR(FILTER({Event_Log!C2:C, Event_Log!H2:I}, Event_Log!G2:G = "CLAIM"), {"", "", ""}),
        {2, 3},
        FALSE
      ),
      {"OPEN", "Unassigned"}
    )
  )
)
```

### Tab 3: `Historical_Archive` (Completed Past Days)
- **Headers (`A1:G1`):** `Date_Str` | `Offer_ID` | `Absent_Teacher` | `Period` | `Location` | `Covering_Email` | `Covering_Name`
- Populated nightly by `midnightArchiveAndReset()`.

### Tab 4: `Stats_View` (Objective YTD Admin Analytics)
- **Formula in `A1`** (aggregates verified coverages across both historical archive and today's active view):
```excel
=IFERROR(
  QUERY(
    {Historical_Archive!A2:G; Materialized_View!A2:G},
    "SELECT Col7, Col6, COUNT(Col2)
     WHERE Col6 IS NOT NULL AND Col6 <> '' AND Col6 <> 'OPEN'
     GROUP BY Col7, Col6
     ORDER BY COUNT(Col2) DESC
     LABEL Col7 'Teacher Name', Col6 'Email', COUNT(Col2) 'Total Verified Coverages'",
    0
  ),
  {"Teacher Name", "Email", "Total Verified Coverages"}
)
```

### Tab 5: `Master_Schedule` (Roster, Bell Schedule & Exemption Reference)
- **Base Headers (`A1:M1`):** `Teacher_Email` | `Teacher_Name` | `Department` | `Homeroom` | `P1` | `P2` | `P3` | `P4` | `P5` | `P6` | `P7` | `P8` | `P9`
- **Extended Admin & Exemption Columns (`N1:Q1`):** `Role` (`ADMIN`, `TEACHER`, or `SUB`) | `Exempt_Start` (`yyyy-MM-dd`) | `Exempt_Until` (`yyyy-MM-dd` or blank for indefinite) | `Exempt_Reason`
- **Cell Values for Periods (`E2:M`):** Course/Room (e.g., `Course 1 - Rm 101`), `PREP`, `LUNCH`, `DUTY_CAF`, `DUTY_HALL`, or `DUTY_OFFICE`.

---

## 5. Schedule Verification & Color-Coding Rules

When assigning or claiming coverage, evaluate the covering teacher's daily state against `Materialized_View` and `Master_Schedule` and apply these status flags/colors:

1. **Open / Coverage Still Needed (`STATUS_OPEN` - Amber):** Slot is currently unassigned (`Covering_Email === 'OPEN'`).
2. **Double-Booked or Absent (`STATUS_CONFLICT_BUSY` - Red / Hard Block for Self-Claim; Admin Overridable):** Teacher is either listed as an `Absent_Teacher` during that period, teaching their own class, or already covering another class during that exact period.
3. **Active Coverage Exemption (`STATUS_EXEMPT` - Indigo / Hard Block for Self-Claim; Excluded from Auto-Scheduler; Admin Overridable):** Teacher has an active date-bounded or indefinite exemption on that date.
4. **Cafeteria or Bathroom/Hall Duty (`STATUS_CONFLICT_DUTY` - Red/Orange / Block or Admin Override):** Teacher's `Master_Schedule` for that period is `DUTY_CAF` or `DUTY_HALL`.
5. **Teacher's Lunch Period (`STATUS_WARNING_LUNCH` - Purple / Warning):** The period conflicts with the teacher's scheduled `LUNCH` in `Master_Schedule`.
6. **Covering 2 Classes Today (`STATUS_WARN_2_CLASSES` - Yellow / Warning):** Claiming this slot puts the teacher at 2 covered periods on the same day.
7. **Covering 3+ Classes Today (`STATUS_WARN_3_CLASSES` - Orange / High Warning):** Claiming this slot puts the teacher at 3 or more covered periods on the same day.

---

## 6. Modular File Architecture (`<= 500` Lines per File)

### Backend Google Apps Script Modules (`*.gs` — 25 files)
All `.gs` files share a single global scope in Apps Script, so **top-level code must never reference another file's `const` or `class` at load time** (tested in `tests/suites/structure.test.js` by loading `.gs` files in reverse alphabetical order). Every internal helper MUST end with a trailing underscore `_` so it is not exposed via `google.script.run`.

| File | Responsibility |
|---|---|
| `Config.gs` | `PORTAL_VERSION`, sheet/column constants, status priorities, period labels, `sanitizeFormula_`, `cleanText_`, `isWeekendDateStr_` |
| `Rbac.gs` | `ROLES`, `PERMISSIONS`, `RbacRole`, `RBAC` guard class, per-session linked keys, `requireUser_`, `requireAdmin_`, `isAdmin_` |
| `EventLog.gs` | `loadContext_`, `appendEvent_`, `readSlotRows_`, `getPendingReleaseMap_`, `midnightArchiveAndReset` |
| `BellCycle.gs` | Configurable bell schedule (`maxPeriods` 1–16, `includeHomeroom`, `MON_FRI`/`A_B`/`A_B_C`/`DAY_1_6` rotation, half-day cutoffs, weekly lab pull-outs) |
| `Schedule.gs` | `readRoster_`, `evaluateTeacherForSlot_` (incl. `prevPeriodRoom`/`nextPeriodRoom`), `analyzeDailyPacing_` |
| `Exemptions.gs` | `buildExemptionObject_`, `isTeacherExemptOnDate_`, `setCoverageExemption`, `clearCoverageExemption` |
| `Recommender.gs` | Non-punitive Contextual Bandit RL engine (`scoreCandidateBandit_`, `buildRecommenderProfile_`) |
| `AutoScheduler.gs` | Global multi-slot solver (`autoScheduleCoveragePlan`) & server-validated `applyAutoSchedulePlan` |
| `AutoSchedulerHelpers.gs` | Extracted auto-scheduler scoring, conflict-checking, and candidate-grouping helpers |
| `Coverage.gs` | `createCoverageSlot`, `createTeacherAbsenceDay`, `claimCoverageSlot`, `assignCoverageSlot`, `swapCoverageSlot`, `getAssignmentCandidates` |
| `Releases.gs` | `requestSlotRelease`, `cancelSlotReleaseRequest`, `approveSlotRelease`, `denySlotRelease`, `releaseCoverageSlot`, `bulkReleaseSlots`, `bulkCancelNeeds` |
| `ReleaseFencing.gs` | Atomic release fencing, slot re-opening, and bulk event-log helpers |
| `Settings.gs` | Portal settings (`DRY_RUN` default, `DELAYED_QUEUE` anti-spam debounce queue, `IMMEDIATE`, chip & color customizations), `getPortalSettingsData`, `savePortalSettings`, `flushEmailQueueNow`, `cancelQueuedEmail` |
| `EmailQueue.gs` | Per-item UTF-8-capped `EMQ_<id>` debounced email queue with legacy `PORTAL_EMAIL_QUEUE_JSON` migration |
| `Notifications.gs` | `MailApp.sendEmail` dispatcher, delayed queue integration, sender/replyTo controls |
| `ScheduleImport.gs` | Flexible schedule parser (`parseScheduleImportWithFormat_`: CSV/TSV/`;`/`|`, header aliases, split `First_Name`+`Last_Name`, `"Last, First"`, duty/prep synonym normalization) & `getScheduleImportTemplateCsv` |
| `RosterAdmin.gs` | `writeRosterRows_`, `saveTeacherScheduleRow`, `deleteTeacherScheduleRow`, `previewScheduleImport`, `applyScheduleImport`, `restoreRosterBackup` |
| `RosterHelpers.gs` | Roster row serialization, UTF-8 chunked `PropertiesService` backups (with legacy fallback), and admin demotion guards |
| `JwtVerify.gs` | Pure-V8 RS256 Google ID token signature verifier (`verifyGoogleIdTokenCrypto_`) & admin JWKS sync (`syncGoogleSigningKeys`) |
| `AdminAccess.gs` | `getAdminManagementData`, `addPortalAdmin`, `removePortalAdmin`, external/guest sign-in OTP & OAuth verification (`verifyGoogleIdToken`, `requestEmailSignIn`, `verifyEmailSignIn`, `adminGenerateSignInCode`, `adminResetSignInLockout`) |
| `StaffAccess.gs` | Unified staff permissions & exemptions directory (`getStaffAccessData`) |
| `Dashboard.gs` | `buildDashboard_`, `respond_`, `getDashboardData` |
| `Analytics.gs` | Objective YTD analytics (`getAdminAnalytics`), export data, system health |
| `SampleData.gs` | 25-staff full-name anonymous demo roster (`insertSampleRoster`) |
| `Code.gs` | `doGet`, `include_` allowlist, `getAdminUiBundle`, `onOpen`, `setupWorkbook`, `ensureNightlyTrigger_`, `ensureSchemaVersion_` |

### Frontend HtmlService Modules (`*.html`)
- **Entry & Styles:** `Index.html`, `Css.html`, `ThemeCss.html`, `Header.html`, `Nav.html`, `RbacClient.html`
- **Tab Views:** `BoardView.html`, `ScheduleView.html`, `AnalyticsView.html`, `LedgerView.html`, `PermissionsView.html`, `SettingsView.html`
- **Modals:** `ModalGeneric.html`, `AssignModal.html`, `AutoScheduleModal.html`, `TeacherEditModal.html`, `ImportScheduleModal.html`, `HealthModal.html`, `EmailModal.html`
- **Client Scripts (`Client*.html` — 18 files):** `ClientCore.html` (shared state, `esc()`, action registry `registerActions`/`registerChangeHandlers`/`registerInputHandlers`), `ClientTheme.html`, `ClientBoard.html`, `ClientBoardWidgets.html`, `ClientActions.html`, `ClientAssign.html`, `ClientAutoSchedule.html`, `ClientAbsence.html`, `ClientSchedule.html`, `ClientRosterEditor.html`, `ClientAnalytics.html`, `ClientLedger.html`, `ClientAdmin.html`, `ClientPermissions.html`, `ClientSettings.html`, `ClientPrint.html`, `ClientInit.html` (loaded last).

---

## 7. Security, OAuth Scopes & Email Delivery Architecture

1. **Minimal 3-Scope Manifest (`appsscript.json`):**
   - `https://www.googleapis.com/auth/spreadsheets.currentonly` — Scoped strictly to the bound Google Sheet (never accesses any other Drive files).
   - `https://www.googleapis.com/auth/script.send_mail` — Send-only outbound notifications via `MailApp.sendEmail()` (never reads or modifies Gmail inbox; avoids `GmailApp`, `ScriptApp`, and `UrlFetchApp`).
   - `https://www.googleapis.com/auth/userinfo.email` — Identifies the signed-in `@school.edu` Workspace user via `Session.getActiveUser().getEmail()`.
2. **Who Emails Are Sent As (`executeAs: USER_DEPLOYING`):**
   - Because the web app executes as `USER_DEPLOYING`, `MailApp.sendEmail` sends from the Google Workspace account of the administrator who deployed the Web App (recommended: deploy from a shared `coverage@school.edu` coordinator account).
   - Configurable in the **⚙️ Settings** tab: `senderDisplayName` (`name`) and `replyToEmail` (`replyTo`). Send-as aliases (`fromAlias`) are disabled under the minimal send-only `script.send_mail` scope.
   - **Default Mode (`DRY_RUN`):** By default, emails are in **Dry-Run (Off)** mode so testing and initial setup never spam faculty. Admins can switch to **Delayed Anti-Spam Queue (`DELAYED_QUEUE`)** (holds emails for $N$ minutes and automatically supersedes/cancels pending emails if a slot is swapped or released seconds later) or **Immediate (`IMMEDIATE`)**.
3. **Spoofing & Injection Defenses:**
   - Every public `.gs` function authenticates via `requireUser_()` and enforces RBAC via `requireAdmin_()` or `RBAC.requirePermission(user, perm, ctx)`.
   - Non-roster domain users (e.g., students) resolve to `ROLES.GUEST` and are blocked from claiming coverage or spoofing display names.
   - All sheet writes pass through `sanitizeFormula_` (blocking `=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, `|`, `%`, and full-width Unicode variants `＝`, `＋`, `－`, `＠`).
   - All client HTML interpolations must wrap dynamic values in `esc(...)`.
