/**
 * Standalone Demo — Persona switcher / demo controls bar markup (`scripts/demo/persona-bar.js`)
 *
 * Injected right after <body> in demo.html; lists all roster staff via window.syncDemoUserSelect().
 */

const PERSONA_BAR_HTML = `  <!-- Interactive Demo Header Bar -->
  <aside aria-label="Demo Controls" class="bg-indigo-950 text-white px-3 sm:px-4 py-2 text-xs flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2 sm:gap-3 shadow-md border-b border-indigo-900">
    <div class="flex items-center gap-2 min-w-0">
      <span class="font-bold tracking-wider uppercase bg-indigo-800 text-indigo-100 px-2 py-0.5 rounded text-[10px] shrink-0">Standalone Demo</span>
      <span class="sm:hidden text-indigo-200 truncate">Oakridge STEM · 25 Staff</span>
      <span class="hidden sm:inline text-indigo-200">Oakridge STEM Academy (@school.edu) — Event Sourcing + Smart RL Engine</span>
    </div>
    <div class="flex items-center gap-2 w-full sm:w-auto min-w-0">
      <label for="demoUserSelect" class="hidden sm:inline text-indigo-200 font-medium whitespace-nowrap">Signed-in Persona (All 25 Staff):</label>
      <select id="demoUserSelect" aria-label="Signed-in Demo Persona" onchange="demoSwitchUser(this.value)" class="h-9 sm:h-8 flex-1 sm:flex-initial min-w-0 w-full sm:w-auto sm:max-w-xs bg-indigo-900 text-white rounded-lg px-2.5 text-xs border border-indigo-700 focus:outline-none focus:ring-1 focus:ring-indigo-400 truncate">
        <option value="admin@school.edu">Admin (admin@school.edu) — Full Coordinator Access</option>
      </select>
      <button onclick="demoResetData()" class="h-9 sm:h-8 shrink-0 bg-indigo-800 hover:bg-indigo-700 text-white px-3 rounded-lg text-xs font-medium border border-indigo-600 shadow-2xs transition-colors whitespace-nowrap">Reset<span class="hidden sm:inline"> Demo</span></button>
    </div>
  </aside>`;

module.exports = { PERSONA_BAR_HTML };
