# Changelog

All notable changes to the School Coverage Portal project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-12

### Security
- **Pure-V8 RS256 Google ID Token Verification (`JwtVerify.gs`):** Verifies Google Identity Services JWTs using full PKCS#1 v1.5 SHA-256 signature verification, issuer/audience/expiry/nonce checks, and admin-synced Google JWKS (`syncGoogleSigningKeys`) without adding external fetch OAuth scopes. Added 1-click **Sync Google Keys** and automatic key sync in **Settings → Access, Sign-In & Guests**.
- **Session & Auth Hardening:** Removed shared `'ANON_WEB'` session fallback, migrated linked sessions and sign-in lockout records to per-user `PropertiesService` keys (with backward-compatible reads of legacy keys), enforced non-guessable CSPRNG 6-digit OTP generation, and hardened server-side RBAC on `getAdminManagementData` / `getStaffAccessData` / `assignCoverageSlot` / `swapCoverageSlot`.
- **XSS, CSV & Formula Sanitization:** Closed client HTML escaping edge cases across print, modal, roster, and settings views, and hardened formula-injection escaping across ASCII and full-width Unicode triggers.

### Fixed
- **82-Bug Repository-Wide Reliability & Concurrency Audit:** Fixed fencing-token race conditions on claim/release/swap/bulk operations (`ReleaseFencing.gs`), multi-slot cross-offer conflict resolution, bell-cycle rotation & weekly lab parsing, half-day cutoffs, auto-scheduler pacing and override validation (`AutoSchedulerHelpers.gs`), and empty-archive `Stats_View` `#N/A` handling via `=IFERROR(QUERY(...))`.
- **Scalable `PropertiesService` Storage:** Migrated the debounced email queue (`EmailQueue.gs`) to per-item UTF-8-capped `EMQ_<id>` keys and roster backups (`RosterHelpers.gs`) to UTF-8 chunked snapshots to eliminate Google Apps Script's 9 KB single-property cap (both maintain full backward-compatible reads of v1.0.0 data).
- **Clasp CLI & Demo Parity:** Excluded `dist/**` from `.claspignore` to prevent bundle/module collisions on `clasp push`, achieved full standalone demo & `demo-server.js` parity, and added 82 dedicated regression tests plus HTTP and headless Chrome Playwright E2E suites (141 passing tests).

## [1.0.0] - 2026-10-14

### Added
- **Core Architecture & Event Sourcing:**
  - Append-only event ledger (`Event_Log`) and formula-driven materialized view (`Materialized_View`) guaranteeing lock-free, race-safe operations.
  - Deterministic first-write-wins concurrent claim resolution via top-down `VLOOKUP` formula memory.
  - Automated midnight archive and reset trigger (`midnightArchiveAndReset`) archiving daily coverage events into `Historical_Archive`.
  - Non-destructive workbook initialization and bootstrap via `setupWorkbook()` and menu `Coverage Admin → Initialize Workbook`.
  - Self-healing schema migration (`ensureSchemaVersion_`) for zero-data-loss upgrades.
- **Coverage Board & Absence Workflows:**
  - Live daily coverage board with period-by-period status badges, faculty availability, and real-time claim state.
  - Self-service teacher claims, administrative assignments, and coverage swaps.
  - Teacher release request flow with admin approval/rejection actions and secure fencing token re-issues.
  - Absence intake workflow supporting single period, multi-period, or full-day absences with automatic period suggestions.
- **Intelligent Recommendations & Auto-Scheduler:**
  - Tiered teacher recommendation engine ranking faculty by prep period availability, daily coverage pacing, and cumulative YTD load.
  - Schedule conflict and warning detection: busy teaching, cafeteria/hall duty, lunch period protection, and 2nd/3+ class warnings.
  - One-click auto-scheduler assigning open slots with optimal pacing while respecting break streaks.
  - Administrative duty override workflow with audit trail logging.
- **Master Schedule & Faculty Roster:**
  - Interactive in-portal Roster Editor supporting Homeroom and Periods 1–9 bell schedule definitions.
  - CSV / TSV roster import modal with preview, diff analysis, and validation.
  - Coverage exemptions management supporting date-ranged and recurring day-of-week exemptions.
- **Settings, Email Delivery & Anti-Spam Queue:**
  - Three email delivery modes: `DRY_RUN` (safe simulation logging), `DELAYED_QUEUE` (debounced hold window preventing teacher inbox spam during schedule adjustments), and `IMMEDIATE` live sending via `GmailApp`.
  - Live Outbox & Queue audit log for inspecting queued, superseded, and sent notifications.
  - Configurable schedule chips, behavior rules, color swatches, and optional warning badges.
  - Administrative RBAC permissions management with granular role assignment.
- **System Health & Maintenance:**
  - In-portal workbook diagnostic checks and one-click formula repair.
  - Built-in Update Assistant with GitHub release checking and 1-click bundle copy tools.
- **Deployment & Developer Tooling:**
  - Single-command compilation for standalone browser demo (`demo.html` / `docs/index.html`).
  - Automated GitHub Actions workflow (`deploy-pages.yml`) for continuous GitHub Pages deployment.
  - 2-file Apps Script release bundle generation (`dist/Code.bundle.gs` & `dist/Index.bundle.html`) for 60-second copy-paste deployment.
  - Full Clasp CLI compatibility with [`.claspignore`](./.claspignore) for modular 54-file development.
  - Complete offline Node.js test harness covering unit tests, race simulations, and structural invariants.
