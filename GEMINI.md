# Gemini / AI Coding Agent Guardrails (`GEMINI.md`)

Read [`AGENTS.md`](./AGENTS.md) before making any modifications to this repository.

## Mandatory Anti-Backsliding Checklist

1. **No Monolithic Files (`<= 500` Lines Per File):**
   - Every source file (`*.gs`, `*.html`, `scripts/**/*.js`, `tests/**/*.js`, `demo-server.js`) MUST remain **500 lines or fewer**.
   - `scripts/check-structure.js` enforces this limit automatically on `npm run lint` and `npm run verify`.
   - When adding new backend features, place them in focused `.gs` modules (and keep internal helpers suffixed with `_`).
   - When adding new frontend UI or handlers, place markup in its dedicated `*View.html` / `*Modal.html` partial and register event handlers in the corresponding `Client*.html` module via `registerActions({...})`, `registerChangeHandlers({...})`, and `registerInputHandlers({...})`.
   - Whenever you add a new `.html` partial to `Index.html`, add its name to `ALLOWED_INCLUDES_` in `Code.gs` (`scripts/check-structure.js` verifies 1-to-1 parity).

2. **Event Sourcing & CQRS Integrity:**
   - **Never** use `.setValue(` or `.setValues(` to mutate coverage state (`Event_Log` is append-only via `appendEvent_`). `scripts/check-structure.js` blocks `.setValue`/`.setValues` outside the explicit allowlist (`Code.gs`, `SampleData.gs`, `EventLog.gs`, `RosterAdmin.gs`).
   - **Never** use `LockService` (`scripts/check-structure.js` fails if `LockService` appears in any `.gs` file).
   - **Always** generate a fresh `Offer_ID` (`buildOfferId_`) when re-opening a released or swapped slot.

3. **Security & RBAC Invariants:**
   - Every top-level function in any `.gs` file without a trailing `_` is publicly callable via `google.script.run`. Always guard public functions with `requireUser_()` / `requireAdmin_()` / `RBAC.requirePermission(user, perm, ctx)`.
   - Never trust client-supplied actor emails or display names (`claimCoverageSlot` must look up `ctx.roster.byEmail[user]` and reject non-roster users).
   - Always wrap dynamic strings in `esc(...)` when building HTML in `Client*.html`.
   - Always sanitize sheet and CSV cells against ASCII and full-width Unicode formula triggers (`=`, `+`, `-`, `@`, `＝`, `＋`, `－`, `＠`).

4. **Verification Command:**
   - Always run `npm run verify` (`npm run build && npm run lint && npm test`) before completing any task.
