# Changelog

All notable changes to the School Coverage Portal project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
