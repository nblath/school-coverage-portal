# School Coverage Portal

Turn-key **School Class Coverage & Substitute Management Portal** built entirely on **Google Sheets + Google Apps Script (`HtmlService`)**.

- **100% Free & Internal:** Runs entirely inside your school district's Google Workspace for Education tenant. No GCP projects, external servers, Supabase, Firebase, or paid API keys required.
- **Zero Data Custody / Zero Vendor Liability:** Distributed as a self-hosted Google Sheet template. Every row of staff and coverage data stays strictly inside your school's own Google domain (FERPA/COPPA friendly).
- **Event Sourced & Lock-Free (CQRS):** Built on an append-only event ledger (`Event_Log`) and formula-materialized views (`Materialized_View`) that natively resolve concurrent claims via first-write-wins top-down `VLOOKUP` without blocking locks.
- **Smart Contextual Bandit RL & Substitute-First Auto-Scheduler:** Automatically prioritizes in-building substitutes first, balances faculty coverage load, preserves prep/lunch breaks, and surfaces 1-click swap advisories.
- **Flexible Bell Schedules (1–16 Periods, A/B Rotations, Weekly Labs & Half-Days):** Supports 1–16 daily periods, optional Homeroom (`HR`), `Mon–Fri` / `A–B` / `A–B–C` / `Day 1–6` cycles, weekly lab pull-outs (`THU: AP Bio Lab / PREP`), and AM/PM half-day schedules.
- **4-Layer Defense-in-Depth Security & Privacy:** Server-side HTML template stripping, per-row field redaction (private coverage notes are sent *only* to the assigned covering teacher and admins), and strict server-side RBAC on every RPC.

![Live Daily Coverage Board](./docs/screenshots/05-live-coverage-board.svg)

---

## Live Interactive Demo (GitHub Pages)

Experience the full School Coverage Portal right in your browser with zero installation:

- **Live Demo:** Hosted on GitHub Pages directly from the [`docs/index.html`](./docs/index.html) standalone build.
- **Local Demo Server:** Run `npm start` (or open `demo.html` directly) to launch the interactive 25-staff sandbox with live multi-tab sync and persona switching.
- **Automatic GitHub Pages Deployment:** Includes [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml), which automatically builds and publishes the portal to GitHub Pages on every push to `main` or `master`.

---

## 3 Easy Deployment Options for Schools & Developers

Choose the deployment method that fits your role and technical comfort:

### Option A — 60-Second Copy-Paste via Single-File Bundle (Zero CLI, Recommended for School Admins)

No command line, terminal, or Node.js required! Both the backend and the entire web UI are bundled into **one single file** ([`dist/Code.bundle.gs`](./dist/Code.bundle.gs)):

#### Step 1: Create a Google Sheet & Open Apps Script
1. In your school Google Workspace account, create a new Google Sheet and name it **`School Coverage Portal`**.
2. In the top menu bar, click **Extensions → Apps Script**.

![Step 1 — Create Google Sheet and Open Extensions → Apps Script](./docs/screenshots/01-sheets-extensions-menu.svg)

#### Step 2: Paste the Single-File Release Bundle (`Code.gs`)
1. Click **"Untitled project"** at the top-left of the Apps Script editor and rename it to **`School Coverage Portal`** (so Google's authorization prompt displays the portal name).
2. Copy the entire contents of [`dist/Code.bundle.gs`](./dist/Code.bundle.gs) and paste it into `Code.gs` (replacing the default `myFunction` boilerplate).
   - *Note:* `dist/Code.bundle.gs` already embeds the entire compiled frontend UI (`BUNDLED_INDEX_HTML_`) and `@OnlyCurrentDoc` least-privilege scope annotation — you do **not** need to create a second `Index.html` file!
3. Click **Save project** (`Cmd+S` / `Ctrl+S`).

![Step 2 — Paste Code.bundle.gs in Apps Script Editor](./docs/screenshots/02-apps-script-editor-bundles.svg)

#### Step 3: Refresh the Google Sheet & Initialize the Workbook
1. Switch back to your Google Sheet browser tab and **refresh the page**. A new **`Coverage Admin`** menu will appear in the toolbar.
2. Click **Coverage Admin → Initialize Workbook** (and optionally **Insert 25-Staff Sample Roster** to test with sample schedules):
   - **Minimal Least-Privilege Permissions:** Requests access only to **this single spreadsheet** (`spreadsheets.currentonly`), **outbound email notifications** (`script.send_mail`), and **signed-in email identity** (`userinfo.email`).
   - **Teachers Never See This Prompt:** Because the Web App runs with `Execute as: Me (User deploying)`, only the administrator setting up the workbook authorizes these scopes once.
   - All 5 tabs (`Master_Schedule`, `Materialized_View`, `Historical_Archive`, `Stats_View`, and hidden `Event_Log`) and their live CQRS formulas are created automatically.

![Step 3 — Coverage Admin Menu & Initialize Workbook](./docs/screenshots/03-coverage-admin-initialize.svg)

#### Step 4: Deploy as a Google Workspace Web App
1. Return to the Apps Script editor and click **Deploy → New deployment** (top-right).
2. Click the gear icon ⚙️ next to **Select type** and choose **Web app**:
   - **Description:** `School Coverage Portal v1.1.0`
   - **Execute as:** **`Me`** *(crucial — allows teachers to use the Web App without needing direct edit access to the underlying Google Sheet)*
   - **Who has access:** **`Anyone within [Your School Domain]`** *(or **`Anyone with Google account`** if using the built-in Email OTP / Google Sign-In verification for external substitutes so Apps Script provides an isolated per-session key)*
3. Click **Deploy**, copy your **Web App URL**, and share or bookmark it for your faculty!

![Step 4 — Deploy as Google Workspace Web App](./docs/screenshots/04-deploy-web-app-modal.svg)

---

### Option B — "Make a Copy" Master Google Sheet Template

Ideal for school district IT coordinators deploying identical pre-configured systems across multiple schools or campuses:

1. A district administrator performs **Option A** once on a central "Master Template" Google Sheet.
2. In Google Drive, share the Sheet with school principals or coverage coordinators (View access).
3. Replace `/edit` at the end of the Sheet URL with `/copy`:
   ```text
   https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/copy
   ```
4. When a school coordinator visits the URL, Google prompts: *"Would you like to make a copy of School Coverage Portal?"*
5. The generated copy retains all 5 tab structures, formulas, conditional formatting, and bound Apps Script code. The coordinator simply clicks **Extensions → Apps Script → Deploy → New deployment → Web app**.

---

### Option C — Developer / IT Admin CLI (`@google/clasp`)

Ideal for software engineers and IT teams managing custom extensions or CI/CD pipelines across all modular `.gs` and `.html` source files:

```bash
git clone https://github.com/nblath/school-coverage-portal.git
cd school-coverage-portal
npm install
npx @google/clasp login
npx @google/clasp create --parentId <SPREADSHEET_ID> --title "School Coverage Portal"
npx @google/clasp push
```

---

## Updating an Existing Deployment (v1.0.0 → v1.x.x) — Zero Data Loss & Same Web App URL

Upgrading your portal never overwrites or wipes your existing `Event_Log`, `Historical_Archive`, `Master_Schedule`, or portal settings.

![In-Portal 1-Click Update Assistant](./docs/screenshots/06-in-portal-update-assistant.svg)

1. Open your Coverage Portal Web App as an Administrator and go to **⚙️ Settings → 🩺 System Health & Maintenance**.
2. Under **Portal Version & Easy Update Assistant**, click **🔄 Check GitHub for Updates**.
3. Click **📋 1-Click Copy Code.gs (All-in-One Bundle)** and paste it into `Code.gs` in **Extensions → Apps Script**.
4. In Apps Script, click **Deploy → Manage deployments → Edit (pencil icon ✏️) → Version: New version → Deploy**.
   - *Updating the existing deployment preserves your exact same Web App URL so faculty bookmarks never break.*

---

## System Architecture

```text
                                  +--------------------+
                                  |   Web App UI       |
                                  |   (Index.html)     |
                                  +---------+----------+
                                            |
                         google.script.run  |
                                            v
+-----------------------+         +---------+----------+
|  Spreadsheet Menu     |         |                    |
|  - Initialize         +-------->+     Code.gs        |
|  - Run Archive        |         |                    |
|  - Sample Roster      |         +----+----------+----+
+-----------------------+              |          |
                                       |          | Reads & verifies
                        appendRow()    |          |
                        (atomic append)|          v
                                       v     +----+-------------------+
                         +-------------+---+ | Materialized_View      |
                         | Event_Log       | | (Computed by formulas) |
                         | (Hidden Ledger) | +----+-------------------+
                         +-------+---------+      |
                                 |                |
             Formulas calculate  +----------------+
             top-down first claim                 | Nightly Compaction
                                                  v
                                             +----+-------------------+
                                             | Historical_Archive     |
                                             +------------------------+
```

### The 5 Google Sheet Tabs

1. **`Event_Log` (Hidden Write-Only Ledger):** Single source of truth. Every slot open, claim, assignment, swap, release, exemption, and admin action is appended atomically via `appendRow()`.
2. **`Materialized_View`:** Live daily board computed in formula memory (`FILTER` of active open offers + top-down `ARRAYFORMULA(VLOOKUP(...))` resolving the first chronological claim).
3. **`Historical_Archive`:** Completed past days, compacted automatically by `midnightArchiveAndReset()`.
4. **`Stats_View`:** Objective YTD coverage analytics calculated via `=IFERROR(QUERY({Historical_Archive!A2:G; Materialized_View!A2:G}, ...), ...)`.
5. **`Master_Schedule`:** Staff roster, bell schedules (`HR`, `P1–P16`), weekly lab/A-B rules, substitute availability windows, and date-bounded coverage exemptions.

---

## Running Offline Verification & Tests

This project includes a comprehensive offline verification suite (140+ unit, race-condition, RL optimality, security, regression, HTTP E2E, and headless browser E2E tests) plus structural and Apps Script linters:

```bash
# Run all unit, race-simulation, RL, security, regression, and E2E tests
npm test

# Run complete verification (bundle build + ESLint + GAS/HTML lint + <=500 line check + tests)
npm run verify
```

---

## License & Voluntary Donations

Released under the **MIT License** ([`LICENSE`](./LICENSE)) — 100% free for all schools, districts, and educational institutions to copy, customize, and run inside their own Google Workspace domain (**provided "AS IS" without warranty or support obligation**).

- ☕ **Buy Me a Coffee (Voluntary):** [**https://buymeacoffee.com/nblath**](https://buymeacoffee.com/nblath)
