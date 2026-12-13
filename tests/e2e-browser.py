#!/usr/bin/env python3
"""
Headless Chrome Playwright E2E Test Suite (`tests/e2e-browser.py`)

Runs Journey A against a live `demo-server.js` instance on an ephemeral
127.0.0.1 TCP port and Journey B against standalone `demo.html` (`file://`),
asserting zero uncaught `pageerror`s and verifying BUG-05, 06, 10, 11, 14, 15,
20, 21, 26, 44, 58, 72, 79 in real Chromium.
"""
from datetime import date, timedelta
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def resolve_chrome_executable():
    candidates = [
        os.environ.get("CHROME_PATH"),
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    return None


def get_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for_http_200(url, proc, timeout_sec=15.0):
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"demo-server.js exited early ({proc.returncode})")
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            pass
        time.sleep(0.1)
    raise TimeoutError(f"Timed out waiting for {url}")


def stop_process(proc):
    if proc is None or proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=4)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=4)


def next_weekday_iso(base_iso, min_days=2):
    d = date.fromisoformat(base_iso) + timedelta(days=min_days)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d.isoformat()


def wait_banner_contains(page, text_substr, timeout=10000):
    page.wait_for_function(
        """(needle) => {
            const b = document.getElementById('statusBanner');
            const t = document.getElementById('statusText');
            return b && !b.classList.contains('hidden') && t && t.textContent.includes(needle);
        }""",
        arg=text_substr,
        timeout=timeout,
    )


def assert_tab_aria_state(page, active_tab):
    mapping = {
        "board": "tabViewBoard",
        "schedule": "tabViewSchedule",
        "analytics": "tabViewAnalytics",
        "ledger": "tabViewLedger",
        "permissions": "tabViewPermissions",
        "settings": "tabViewSettings",
    }
    state = page.evaluate(
        """(m) => {
            const out = {};
            for (const [k, id] of Object.entries(m)) {
                const el = document.getElementById(id);
                out[k] = {
                    exists: Boolean(el),
                    hiddenClass: el ? el.classList.contains('hidden') : null,
                    ariaHidden: el ? el.getAttribute('aria-hidden') : null,
                };
            }
            return out;
        }""",
        mapping,
    )
    for k, info in state.items():
        assert info["exists"], f"Missing tabpanel for {k}"
        if k == active_tab:
            assert not info["hiddenClass"], f"[BUG-79] active tab {k} has hidden class"
            assert info["ariaHidden"] is None, f"[BUG-79] active tab {k} has aria-hidden={info['ariaHidden']}"
        else:
            assert info["hiddenClass"], f"[BUG-79] inactive tab {k} missing hidden class"
            assert info["ariaHidden"] == "true", f"[BUG-79] inactive tab {k} missing aria-hidden='true'"


def run_journey_a(browser, base_url):
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    page = context.new_page()
    pageerrors = []
    page.on("pageerror", lambda err: pageerrors.append(str(err)))

    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_function(
            "() => typeof STATE === 'object' && STATE !== null && Array.isArray(STATE.roster) && STATE.roster.length === 25",
            timeout=15000,
        )
        page.locator("#adminBadge").wait_for(state="visible", timeout=10000)

        # 1. BUG-11: #periodInput stays '5' across silentRefreshBoard()
        page.select_option("#periodInput", "5")
        assert page.locator("#periodInput").input_value() == "5"
        page.evaluate("() => window.silentRefreshBoard()")
        assert page.locator("#periodInput").input_value() == "5", "[BUG-11] #periodInput reset after silentRefreshBoard"

        # 2. BUG-21: Post multi-period Teacher Absence on future weekday; banner not overwritten by reset
        today_iso = page.evaluate("() => STATE.today")
        target_day = next_weekday_iso(today_iso, 3)
        page.fill("#absenceDate", target_day)
        page.dispatch_event("#absenceDate", "change")
        page.select_option("#absenceTeacher", "bsmith@school.edu")
        page.locator(".absence-check").first.wait_for(state="visible", timeout=5000)
        assert page.locator(".absence-check:checked").count() >= 3, "Expected multi-period selection for Brian Smith"
        private_note = "E2E private note for Smith coverage"
        page.fill("#absenceCoverageNote", private_note)
        page.click("#postAbsenceBtn")
        wait_banner_contains(page, "Posted")
        banner_txt = page.locator("#statusText").inner_text()
        assert "Brian Smith" in banner_txt, f"Unexpected absence banner: {banner_txt}"
        assert banner_txt != "Absence reporting form reset.", "[BUG-21] confirmation banner overwritten by reset message"

        # Switch board view to target_day
        date_chip = page.locator(f'button[data-action="pick-date"][data-date="{target_day}"]')
        date_chip.wait_for(state="visible", timeout=5000)
        date_chip.click()
        page.wait_for_function("(d) => selectedDate === d", arg=target_day, timeout=5000)
        page.locator("#boardBody tr", has_text="Brian Smith").first.wait_for(state="visible", timeout=5000)

        # 3. BUG-58: Open Auto-Schedule modal & Assign modal; assign-close closes cleanly
        page.click("#autoScheduleAllBtn")
        page.locator("#autoScheduleModal:not(.hidden)").wait_for(state="visible", timeout=5000)
        page.locator("#autoScheduleBody .auto-plan-select").first.wait_for(state="visible", timeout=10000)
        page.click('#autoScheduleModal [data-action="auto-schedule-close"]')
        page.locator("#autoScheduleModal.hidden").wait_for(state="attached", timeout=5000)

        page.locator('button[data-action="assign"]').first.click()
        page.locator("#assignModal:not(.hidden)").wait_for(state="visible", timeout=5000)
        close_btn = page.locator('#assignModal [data-action="assign-close"]').first
        assert close_btn.get_attribute("data-busy") is None, "[BUG-58] assign-close must not have data-busy"
        close_btn.click()
        page.locator("#assignModal.hidden").wait_for(state="attached", timeout=5000)

        # 4. Switch persona -> Teacher (fnguyen), claim Period 4 (LUNCH warning -> BUG-20 confirm modal),
        #    verify private coverageNote, submit requestSlotRelease
        page.select_option("#demoUserSelect", "fnguyen@school.edu")
        page.wait_for_function(
            "() => STATE && STATE.currentUser === 'fnguyen@school.edu' && !STATE.isAdmin",
            timeout=10000,
        )
        assert page.locator(".coverage-private-note").count() == 0, "Private note must be hidden before claiming"

        p4_row = page.locator("#boardBody tr", has_text="Period 4").filter(has_text="Brian Smith").first
        p4_row.locator('button[data-action="claim"]').click()
        # BUG-20: Lunch warning triggers confirmation modal
        page.locator("#modal:not(.hidden)").wait_for(state="visible", timeout=5000)
        assert "Confirm Coverage Claim" in page.locator("#modalTitle").inner_text()
        page.locator("#modalFooter button").nth(1).click()
        page.locator("#modal.hidden").wait_for(state="attached", timeout=5000)
        wait_banner_contains(page, "Period 4")

        p4_row_claimed = page.locator("#boardBody tr", has_text="Period 4").filter(has_text="Brian Smith").first
        note_el = p4_row_claimed.locator(".coverage-private-note")
        note_el.wait_for(state="visible", timeout=5000)
        assert private_note in note_el.inner_text(), "Covering teacher must see private coverageNote"

        p4_row_claimed.locator('button[data-action="request-release"]').click()
        page.locator("#modalPromptInput").wait_for(state="visible", timeout=5000)
        page.locator("#modalFooter button").nth(1).click()
        assert not page.locator("#modal").evaluate("el => el.classList.contains('hidden')"), "Empty release reason must keep modal open"
        assert page.locator("#modalPromptInput").get_attribute("aria-invalid") == "true"
        page.fill("#modalPromptInput", "IEP meeting conflict during Period 4")
        assert page.locator("#modalPromptInput").get_attribute("aria-invalid") == "false"
        page.locator("#modalFooter button").nth(1).click()
        page.locator("#modal.hidden").wait_for(state="attached", timeout=5000)
        p4_row_claimed.get_by_text("Pending Admin").wait_for(state="visible", timeout=5000)

        # 5. BUG-79: Switch back to Admin & click through all 6 tabs verifying aria-hidden
        page.select_option("#demoUserSelect", "admin@school.edu")
        page.wait_for_function("() => STATE && STATE.isAdmin === true", timeout=10000)
        page.locator("#tabBtnSettings:not(.hidden)").wait_for(state="visible", timeout=5000)

        for tab_name, btn_id in [
            ("schedule", "#tabBtnSchedule"),
            ("analytics", "#tabBtnAnalytics"),
            ("ledger", "#tabBtnLedger"),
            ("permissions", "#tabBtnPermissions"),
            ("settings", "#tabBtnSettings"),
            ("board", "#tabBtnBoard"),
        ]:
            page.click(btn_id)
            assert_tab_aria_state(page, tab_name)

        # 6. BUG-06 & BUG-44: Promote mcarter@school.edu SUB -> TEACHER, add external sub, check Permissions
        page.click("#tabBtnSchedule")
        page.locator('#schedMatrixBody button[data-action="open-edit-teacher"][data-email="mcarter@school.edu"]').click()
        page.locator("#teacherModal:not(.hidden)").wait_for(state="visible", timeout=5000)
        page.select_option("#editTeacherRole", "TEACHER")
        page.click('button[data-action="save-teacher-row"]')
        page.locator("#teacherModal.hidden").wait_for(state="attached", timeout=10000)
        wait_banner_contains(page, "Miles Carter")

        # Add external @gmail.com sub for BUG-05 browser verification
        page.click('button[data-action="open-add-sub"]')
        page.locator("#teacherModal:not(.hidden)").wait_for(state="visible", timeout=5000)
        page.fill("#editTeacherEmail", "ext.sub.browser@gmail.com")
        page.fill("#editTeacherName", "Browser External Sub")
        page.click('button[data-action="save-teacher-row"]')
        page.locator("#teacherModal.hidden").wait_for(state="attached", timeout=10000)

        page.click("#tabBtnPermissions")
        sub_btn = page.locator('#permissionsRoot button[data-action="open-edit-teacher"][data-email="dbennett@school.edu"]').first
        sub_btn.wait_for(state="visible", timeout=10000)
        assert "Edit Sub Days" in sub_btn.inner_text(), "[BUG-44] SUB row must offer Edit Sub Days"
        assert page.locator('#permissionsRoot button[data-action="perm-clear-exempt"][data-email="dbennett@school.edu"]').count() == 0
        exempt_vals = page.evaluate(
            "() => Array.from(document.getElementById('exemptTeacherSelect').options).map(o => o.value)"
        )
        assert "dbennett@school.edu" not in exempt_vals, "[BUG-44] SUB must be excluded from #exemptTeacherSelect"
        assert page.locator('#permissionsRoot button[data-action="open-edit-teacher"][data-email="mcarter@school.edu"]').count() == 0, (
            "[BUG-06] promoted mcarter should no longer be rendered as SUB"
        )

        # 7. BUG-72: Invalid CSV preview shows error alert & hides/disables #applyImportScheduleBtn
        page.click("#tabBtnSchedule")
        page.click('button[data-action="open-import-schedule"]')
        page.locator("#importScheduleModal:not(.hidden)").wait_for(state="visible", timeout=5000)
        page.fill("#importCsvTextarea", "Teacher_Email,Teacher_Name\nnot-an-email,Bad Row\n")
        page.click('button[data-action="preview-import-schedule"]')
        page.locator("#importStep2:not(.hidden)").wait_for(state="visible", timeout=5000)
        diff_txt = page.locator("#importDiffContainer").inner_text()
        assert "Error" in diff_txt or "Invalid" in diff_txt, f"[BUG-72] expected import error alert, got: {diff_txt}"
        apply_btn = page.locator("#applyImportScheduleBtn")
        assert "hidden" in (apply_btn.get_attribute("class") or ""), "[BUG-72] apply button must stay hidden"
        assert apply_btn.is_disabled(), "[BUG-72] apply button must stay disabled"
        page.click('#importScheduleModal [data-action="import-schedule-close"]')
        page.locator("#importScheduleModal.hidden").wait_for(state="attached", timeout=5000)

        # 8. DELAYED_QUEUE save / enqueue / flush + BUG-10 health-archive
        page.click("#tabBtnSettings")
        page.wait_for_function(
            "() => document.getElementById('settingsDeployingEmail')?.textContent.includes('@')",
            timeout=10000,
        )
        page.click("#emailModeCard_DELAYED_QUEUE")
        page.click('#settingsSubpanel_email [data-action="settings-save"]')
        wait_banner_contains(page, "DELAYED_QUEUE")

        page.fill("#settingsTestEmailInput", "adoe@school.edu")
        page.click('[data-action="settings-send-test"]')
        page.locator("#settingsQueueBadge").get_by_text("1 Queued").wait_for(state="visible", timeout=5000)
        page.click("#settingsSubtabBtn_outbox")
        page.locator("#settingsOutboxQueueBadge").get_by_text("1 Queued").wait_for(state="visible", timeout=5000)

        page.click("#settingsFlushQueueBtn")
        page.locator("#settingsOutboxQueueBadge").get_by_text("0 Queued").wait_for(state="visible", timeout=10000)
        assert "SENT" in page.locator("#settingsOutboxContainer").inner_text()

        page.click("#settingsSubtabBtn_health")
        page.locator('#settingsSubpanel_health button[data-action="health-archive"]').click()
        page.locator("#modal:not(.hidden)").wait_for(state="visible", timeout=5000)
        page.locator("#modalFooter button").nth(1).click()
        page.locator("#modal.hidden").wait_for(state="attached", timeout=10000)
        wait_banner_contains(page, "Nightly archive completed")

        # 9. BUG-05 & BUG-26: allowedDomains + Guest printSubSlips block + Admin-generated 6-digit OTP login
        page.click("#settingsSubtabBtn_access")
        page.fill("#settingsAllowedDomains", "school.edu")
        page.select_option("#settingsExternalSignInMode", "ROSTER_ONLY")
        page.click('#settingsSubpanel_access [data-action="settings-save"]')
        wait_banner_contains(page, "Portal settings saved")

        page.fill("#adminSignInTargetEmail", "ext.sub.browser@gmail.com")
        page.click('#settingsSubpanel_access [data-action="admin-generate-signin-code"]')
        page.locator("#adminGeneratedCodeBanner:not(.hidden)").wait_for(state="visible", timeout=5000)
        code_banner = page.locator("#adminGeneratedCodeBanner").inner_text()
        m = re.search(r"\b(\d{6})\b", code_banner)
        assert m, f"Could not extract 6-digit OTP code from banner: {code_banner}"
        otp_code = m.group(1)

        page.select_option("#demoUserSelect", "")
        page.wait_for_function("() => STATE && STATE.currentUser === '' && STATE.guestBoardBlocked === true", timeout=10000)
        page.locator("#headerSignInBtn:not(.hidden)").wait_for(state="visible", timeout=5000)

        # BUG-26: Guest printSubSlips shows warning and leaks zero faculty slips
        page.click("#printMenuBtn")
        page.click('[data-action="print-slips"]')
        wait_banner_contains(page, "No covered assignments found to print")
        assert page.locator("#slipsContainer").inner_html().strip() == "", "[BUG-26] guest printSubSlips leaked slip markup"

        # BUG-05: OTP login via in-person modal for external @gmail.com roster sub
        page.click("#headerSignInBtn")
        page.locator("#extSignInEmailInput").wait_for(state="visible", timeout=5000)
        page.fill("#extSignInEmailInput", "ext.sub.browser@gmail.com")
        page.fill("#extSignInCodeInput", otp_code)
        page.click("#extVerifyCodeBtn")
        page.locator("#modal.hidden").wait_for(state="attached", timeout=10000)
        page.wait_for_function(
            "() => STATE && STATE.currentUser === 'ext.sub.browser@gmail.com' && STATE.guestBoardBlocked === false",
            timeout=10000,
        )
        assert "ext.sub.browser@gmail.com" in page.locator("#userDisplay").inner_text()

        assert not pageerrors, f"Journey A had uncaught pageerrors: {pageerrors}"
    finally:
        context.close()


def run_journey_b(browser, demo_file_url):
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    page = context.new_page()
    pageerrors = []
    page.on("pageerror", lambda err: pageerrors.append(str(err)))

    try:
        page.goto(demo_file_url, wait_until="domcontentloaded", timeout=20000)
        page.wait_for_function(
            "() => typeof STATE === 'object' && STATE !== null && Array.isArray(STATE.roster) && STATE.roster.length === 25",
            timeout=15000,
        )
        page.locator("#adminBadge").wait_for(state="visible", timeout=10000)

        # BUG-14: Perform mutation (createCoverageSlot via Quick-Add), verify STATE.bellCycleConfig stays defined
        page.fill("#absentInput", "Alice Doe")
        page.select_option("#periodInput", "8")
        page.fill("#locationInput", "Biology - Rm 101")
        page.click('button[data-action="quick-add"]')
        # Handle Weekend Date Warning modal if today is Saturday/Sunday
        page.wait_for_function(
            """() => {
                const m = document.getElementById('modal');
                const b = document.getElementById('statusBanner');
                const t = document.getElementById('statusText');
                return (m && !m.classList.contains('hidden')) ||
                       (b && !b.classList.contains('hidden') && t && t.textContent.includes('Added'));
            }""",
            timeout=8000,
        )
        if not page.evaluate("() => document.getElementById('modal').classList.contains('hidden')"):
            page.locator("#modalFooter button").nth(1).click()
            page.locator("#modal.hidden").wait_for(state="attached", timeout=5000)
        wait_banner_contains(page, "Added Period 8")
        bell_ok = page.evaluate("() => Boolean(STATE && STATE.bellCycleConfig && STATE.bellCycleConfig.mode)")
        assert bell_ok, "[BUG-14] STATE.bellCycleConfig became undefined after mutation in demo.html"

        # BUG-15: Enable allowGuestBoardView, switch to Guest, verify GUEST lacks VIEW_MASTER_SCHEDULE / VIEW_AVAILABILITY_FINDER
        page.click("#tabBtnSettings")
        page.wait_for_function(
            "() => document.getElementById('settingsDeployingEmail')?.textContent.includes('@')",
            timeout=10000,
        )
        page.click("#settingsSubtabBtn_access")
        page.check("#settingsAllowGuestBoard")
        assert page.locator("#settingsAllowGuestBoard").is_checked(), "Expected #settingsAllowGuestBoard checked"
        page.click('#settingsSubpanel_access [data-action="settings-save"]')
        wait_banner_contains(page, "Portal settings saved")
        page.wait_for_function(
            "() => Boolean(STATE && STATE.portalSettings && STATE.portalSettings.allowGuestBoardView === true)",
            timeout=10000,
        )

        page.select_option("#demoUserSelect", "")
        page.wait_for_function("() => typeof RBAC !== 'undefined' && RBAC.role === 'GUEST'", timeout=10000)
        perms = page.evaluate(
            """() => ({
                role: RBAC.role,
                viewBoard: RBAC.can(PERMISSIONS.VIEW_BOARD),
                viewSched: RBAC.can(PERMISSIONS.VIEW_MASTER_SCHEDULE),
                viewFinder: RBAC.can(PERMISSIONS.VIEW_AVAILABILITY_FINDER),
                schedHidden: document.getElementById('tabBtnSchedule').classList.contains('hidden'),
            })"""
        )
        assert perms["role"] == "GUEST"
        assert perms["viewBoard"] is True
        assert perms["viewSched"] is False, "[BUG-15] GUEST must lack VIEW_MASTER_SCHEDULE"
        assert perms["viewFinder"] is False, "[BUG-15] GUEST must lack VIEW_AVAILABILITY_FINDER"
        assert perms["schedHidden"] is True, "[BUG-15] Schedule tab button must be hidden for GUEST"

        sched_err = page.evaluate(
            """() => new Promise((resolve) => {
                google.script.run.withSuccessHandler(() => resolve(null))
                  .withFailureHandler((e) => resolve(e && e.message ? e.message : String(e)))
                  .getMasterScheduleData();
            })"""
        )
        assert sched_err and "Access denied" in sched_err, f"[BUG-15] expected Access denied, got: {sched_err}"

        assert not pageerrors, f"Journey B had uncaught pageerrors: {pageerrors}"
    finally:
        context.close()


def run_journey_mobile(browser, demo_file_url):
    context = browser.new_context(viewport={"width": 375, "height": 812}, has_touch=True, is_mobile=True)
    page = context.new_page()
    pageerrors = []
    page.on("pageerror", lambda err: pageerrors.append(str(err)))

    def assert_no_overflow(label):
        metrics = page.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
        assert metrics["sw"] <= metrics["iw"] + 1, f"[Mobile {label}] horizontal overflow: {metrics['sw']} > {metrics['iw']}"

    try:
        page.goto(demo_file_url, wait_until="load", timeout=25000)
        page.wait_for_selector("#boardTitle", state="visible", timeout=20000)
        page.wait_for_function(
            """() => typeof STATE !== 'undefined' && !!STATE && Array.isArray(STATE.slots) && STATE.slots.length > 0
                && document.querySelectorAll('#boardBody tr.board-slot-row').length > 0
                && getComputedStyle(document.getElementById('assignModal')).display === 'none'""",
            timeout=20000,
        )
        assert_no_overflow("admin-board-initial")

        panels_state = page.evaluate("""() => {
            const p = document.getElementById('adminPanels');
            const grid = document.getElementById('adminIntakeGrid');
            const t = document.getElementById('boardTitle');
            const firstRow = document.querySelector('#boardBody tr.board-slot-row');
            return {
                hasCollapsedClass: !!(p && p.classList.contains('mobile-collapsed')),
                intakeDisplay: grid ? getComputedStyle(grid).display : null,
                boardTitleTop: t ? t.getBoundingClientRect().top : 9999,
                rowDisplay: firstRow ? getComputedStyle(firstRow).display : null,
                rowWidth: firstRow ? firstRow.getBoundingClientRect().width : 9999,
            };
        }""")
        assert panels_state["hasCollapsedClass"], "Admin panels should start mobile-collapsed"
        assert panels_state["intakeDisplay"] == "none", f"Expected collapsed #adminIntakeGrid display none, got {panels_state['intakeDisplay']}"
        assert panels_state["boardTitleTop"] < 812, f"Board title pushed below mobile fold: y={panels_state['boardTitleTop']}"
        assert panels_state["rowDisplay"] == "flex", f"Expected stacked card flex row on mobile, got {panels_state['rowDisplay']}"
        assert panels_state["rowWidth"] <= 375.5, f"Mobile board card wider than viewport: {panels_state['rowWidth']}"

        toggle_btn = page.locator('[data-action="toggle-mobile-admin-panels"]')
        toggle_btn.click()
        page.wait_for_function("() => !document.getElementById('adminPanels').classList.contains('mobile-collapsed')", timeout=5000)
        assert toggle_btn.get_attribute("aria-expanded") == "true"
        assert page.evaluate("() => getComputedStyle(document.getElementById('adminIntakeGrid')).display") != "none", "#adminIntakeGrid should expand when toggled"
        assert page.locator('[data-action="absence-select"]').first.is_disabled(), "Absence quick-select buttons should start disabled"
        expanded_top = page.evaluate("() => document.getElementById('boardTitle').getBoundingClientRect().top")
        assert expanded_top - panels_state["boardTitleTop"] > 350, (
            f"Expected collapsing admin panels to save > 350px, delta={expanded_top - panels_state['boardTitleTop']}"
        )
        assert_no_overflow("admin-panels-expanded")
        toggle_btn.click()
        page.wait_for_function("() => document.getElementById('adminPanels').classList.contains('mobile-collapsed')", timeout=5000)

        assign_btn = page.locator('#boardBody button[data-action="assign"], #boardBody button[data-action="modify-slot"]').first
        assign_btn.click()
        page.wait_for_function("() => !document.getElementById('assignModal').classList.contains('hidden')", timeout=5000)
        assert page.evaluate("() => document.body.classList.contains('modal-open')"), "body.modal-open must be set when modal opens"
        close_btn = page.locator('#assignModal [data-action="assign-close"]').first
        close_box = close_btn.bounding_box()
        assert close_box and close_box["width"] >= 43.5 and close_box["height"] >= 43.5, f"Assign modal close button < 44px: {close_box}"
        assert_no_overflow("assign-modal")
        assert page.evaluate("() => document.activeElement && document.activeElement.id") != "assignSearch", "Touch open must not auto-focus search input"

        page.locator("#assignSearch").tap()
        page.set_viewport_size({"width": 375, "height": 430})
        page.wait_for_function("() => document.documentElement.classList.contains('kb-open')", timeout=5000)
        kb_rect = page.evaluate("""() => {
            const sheet = document.querySelector('#assignModal .modal-sheet').getBoundingClientRect();
            const f1 = document.getElementById('assignFooterStep1');
            return {
                top: sheet.top,
                bottom: sheet.bottom,
                footerDisplay: f1 ? getComputedStyle(f1).display : null,
            };
        }""")
        assert kb_rect["top"] >= -0.5 and kb_rect["bottom"] <= 430.5, f"Assign modal occluded by keyboard: {kb_rect}"
        assert kb_rect["footerDisplay"] == "none", f"Expected compact Assign footer hidden on kb-open, got {kb_rect['footerDisplay']}"
        page.keyboard.press("Enter")
        assert page.evaluate("() => document.activeElement && document.activeElement.id") != "assignSearch", "Enter on search should blur on mobile"
        page.set_viewport_size({"width": 375, "height": 812})
        page.wait_for_function("() => !document.documentElement.classList.contains('kb-open')", timeout=5000)

        close_btn.click()
        page.wait_for_function("() => document.getElementById('assignModal').classList.contains('hidden')", timeout=5000)
        assert not page.evaluate("() => document.body.classList.contains('modal-open')"), "body.modal-open must clear when modal closes"

        print_btn = page.locator("#printMenuBtn")
        if print_btn.count() > 0:
            print_btn.click()
            page.wait_for_function("() => !document.getElementById('printDropdown').classList.contains('hidden')", timeout=5000)
            dd_box = page.evaluate("""() => {
                const r = document.getElementById('printDropdown').getBoundingClientRect();
                const b = document.getElementById('printMenuBtn').getBoundingClientRect();
                return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, gap: r.top - b.bottom };
            }""")
            assert dd_box and dd_box["width"] > 0 and dd_box["left"] >= -0.5 and dd_box["right"] <= 375.5 and dd_box["bottom"] <= 812.5, f"printDropdown out of viewport: {dd_box}"
            assert -2 <= dd_box["gap"] <= 24, f"printDropdown should be anchored near #printMenuBtn, gap={dd_box['gap']}"
            assert_no_overflow("print-dropdown")
            page.locator('#printDropdown [data-action="print-master"]').click()
            page.wait_for_function("() => document.body.getAttribute('data-print-preview') === '1'", timeout=5000)
            assert page.locator("#printPreviewBar").is_visible(), "Print preview toolbar should be visible"
            assert_no_overflow("print-preview-master")
            page.locator('[data-action="close-print-preview"]').click()
            page.wait_for_function("() => !document.body.getAttribute('data-print-preview')", timeout=5000)

        for tab_id in ["schedule", "analytics", "ledger", "permissions", "settings"]:
            btn = page.locator(f'.tab-btn[data-tab="{tab_id}"]')
            btn.click()
            if tab_id == "analytics":
                page.wait_for_function("() => document.querySelectorAll('#statsTableBody tr').length > 0", timeout=10000)
                page.select_option("#statsMobileSort", "name:asc")
                page.wait_for_function("() => /^Alice Doe$/i.test((document.querySelector('#statsTableBody tr td > div')?.textContent || '').trim())", timeout=5000)
            elif tab_id == "permissions":
                page.wait_for_function("() => document.querySelectorAll('#permissionsRoot > div').length > 0", timeout=10000)
                page.wait_for_timeout(250)
                assert_no_overflow(f"tab-{tab_id}")
                page.locator(r'#permissionsRoot > div.md\:hidden button[data-action="perm-open-exempt"]').first.click()
                page.wait_for_function("() => !document.getElementById('exemptDrawerCard').classList.contains('hidden')", timeout=10000)
                page.wait_for_function("() => { const t = document.getElementById('exemptDrawerCard').getBoundingClientRect().top; return t >= -5 && t <= 280; }", timeout=10000)
                page.locator('#exemptDrawerCard button[data-action="perm-close-exempt-drawer"]').first.click()
                continue
            elif tab_id == "settings":
                page.wait_for_function("() => document.getElementById('settingsSubpanel_email') !== null", timeout=10000)
                assert page.locator("#settingsSubpanel_outbox").evaluate("el => el.classList.contains('hidden')"), "Outbox panel must stay hidden when email subtab is active"
            else:
                page.wait_for_timeout(150)
            assert_no_overflow(f"tab-{tab_id}")
        for sub in ["access", "chips", "outbox", "health"]:
            sub_btn = page.locator(f'#settingsSubtabBtn_{sub}')
            if sub_btn.count() > 0 and sub_btn.is_visible():
                sub_btn.click()
                if sub == "outbox":
                    assert not page.locator("#settingsSubpanel_outbox").evaluate("el => el.classList.contains('hidden')")
                    assert page.locator("#settingsSubpanel_email").evaluate("el => el.classList.contains('hidden')")
                page.wait_for_timeout(100)
                assert_no_overflow(f"settings-{sub}")

        page.locator('.tab-btn[data-tab="board"]').click()
        page.wait_for_selector("#tabViewBoard:not(.hidden)", timeout=10000)
        for mode in ("light", "dark"):
            page.evaluate("(m) => applyThemeMode(m, false)", mode)
            page.wait_for_timeout(50)
            approve_btn = page.locator('#tabViewBoard [data-action="approve-release"]:visible').first
            assert approve_btn.count() > 0, f"Expected visible approve-release button in {mode} mode"
            approve_btn.click()
            page.wait_for_selector("#modal:not(.hidden)", timeout=10000)
            contrast_report = page.evaluate("""() => {
                const parseColor = (str) => {
                    if (!str || str === 'transparent') return [0, 0, 0, 0];
                    const m = str.match(/rgba?\\(([^)]+)\\)/);
                    if (!m) return [0, 0, 0, 0];
                    const p = m[1].split(',').map(x => parseFloat(x.trim()));
                    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
                };
                const blend = (fg, bg) => {
                    const a = fg[3];
                    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
                };
                const bodyBg = (() => {
                    const b = parseColor(getComputedStyle(document.body).backgroundColor);
                    return b[3] >= 0.99 ? b : [255, 255, 255, 1];
                })();
                const effBg = (el) => {
                    const layers = [];
                    for (let cur = el; cur; cur = cur.parentElement) {
                        const c = parseColor(getComputedStyle(cur).backgroundColor);
                        if (c[3] > 0) layers.push(c);
                        if (c[3] >= 0.99) break;
                    }
                    let acc = bodyBg;
                    for (let i = layers.length - 1; i >= 0; i--) acc = blend(layers[i], acc);
                    return acc;
                };
                const lum = ([r, g, b]) => {
                    const lin = [r, g, b].map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
                    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
                };
                const ratio = (c1, c2) => {
                    const l1 = lum(c1), l2 = lum(c2);
                    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                };
                const inspect = (el, containerEl) => {
                    const cs = getComputedStyle(el);
                    const bg = effBg(el);
                    const fg = blend(parseColor(cs.color), bg);
                    const contBg = effBg(containerEl || el.parentElement);
                    const bw = parseFloat(cs.borderTopWidth) || 0;
                    const borderContrast = (bw >= 1 && cs.borderTopStyle !== 'none')
                        ? ratio(blend(parseColor(cs.borderTopColor), contBg), contBg) : 0;
                    return {
                        label: el.textContent.trim(),
                        action: el.dataset.action || '',
                        textContrast: Number(ratio(fg, bg).toFixed(2)),
                        boundaryContrast: Number(Math.max(ratio(bg, contBg), borderContrast).toFixed(2))
                    };
                };
                const isVis = el => !el.disabled && el.offsetParent !== null && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden';
                const footer = document.getElementById('modalFooter');
                const modalBtns = [...footer.querySelectorAll('button')].filter(isVis).map(b => inspect(b, footer));
                const boardSel = '[data-action="approve-release"],[data-action="deny-release"],[data-action="claim"],[data-action="cancel"],[data-action="release"]';
                const boardBtns = [...document.querySelectorAll('#tabViewBoard ' + boardSel)].filter(isVis).map(b => inspect(b, b.parentElement));
                return { modal: modalBtns, board: boardBtns };
            }""")
            assert len(contrast_report["modal"]) >= 2, f"Expected >=2 modal buttons in {mode} mode, got {contrast_report['modal']}"
            assert len(contrast_report["board"]) >= 1, f"Expected >=1 board action buttons in {mode} mode, got {contrast_report['board']}"
            for b in contrast_report["modal"]:
                assert b["textContrast"] >= 4.5, f"[{mode}] Modal button '{b['label']}' text contrast {b['textContrast']} < 4.5"
                assert b["boundaryContrast"] >= 3.0, f"[{mode}] Modal button '{b['label']}' boundary contrast {b['boundaryContrast']} < 3.0"
            for b in contrast_report["board"]:
                assert b["textContrast"] >= 4.5, f"[{mode}] Board button '{b['label']}' ({b['action']}) text contrast {b['textContrast']} < 4.5"
            page.locator('#modalFooter button[data-index="0"]').click()
            page.wait_for_function("() => document.getElementById('modal').classList.contains('hidden')", timeout=5000)
        page.evaluate("() => applyThemeMode('system', false)")
        page.wait_for_timeout(50)
        teacher_val = page.evaluate("""() => {
            const sel = document.getElementById('demoUserSelect');
            if (!sel) return null;
            const opt = [...sel.options].find(o => o.value === 'jrivera@school.edu')
                || [...sel.options].find(o => o.value && o.value !== sel.value && !/admin|substitute|guest/i.test(o.text));
            return opt ? opt.value : null;
        }""")
        assert teacher_val, "Expected a teacher persona option in #demoUserSelect"
        page.select_option("#demoUserSelect", teacher_val)
        page.wait_for_function("() => { const p = document.getElementById('adminPanels'); return !p || p.classList.contains('hidden'); }", timeout=15000)
        assert_no_overflow("teacher-board")

        assert not pageerrors, f"Journey Mobile had uncaught pageerrors: {pageerrors}"
    finally:
        context.close()


def main():
    port = get_free_port()
    base_url = f"http://127.0.0.1:{port}/"
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1")
    proc = subprocess.Popen(
        ["node", "demo-server.js"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    try:
        wait_for_http_200(base_url, proc)
        demo_file_url = "file://" + os.path.join(ROOT, "demo.html")
        with sync_playwright() as p:
            launch_kwargs = {
                "headless": True,
                "args": ["--no-sandbox", "--disable-dev-shm-usage"],
            }
            chrome_path = resolve_chrome_executable()
            if chrome_path:
                launch_kwargs["executable_path"] = chrome_path
            browser = p.chromium.launch(**launch_kwargs)
            try:
                run_journey_a(browser, base_url)
                run_journey_b(browser, demo_file_url)
                run_journey_mobile(browser, demo_file_url)
            finally:
                browser.close()
        print(f"e2e-browser: PASSED (Journey A @ {base_url} + Journey B + Mobile @ demo.html, 0 pageerrors)")
    finally:
        stop_process(proc)


if __name__ == "__main__":
    main()
