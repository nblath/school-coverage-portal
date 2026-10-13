/**
 * Standalone Demo — Persona switcher / demo controls bar markup (`scripts/demo/persona-bar.js`)
 *
 * Injected right after <body> in demo.html; lists all roster staff via window.syncDemoUserSelect().
 */

const PERSONA_BAR_HTML = `  <!-- Interactive Demo Header Bar -->
  <aside aria-label="Demo Controls" class="bg-indigo-950 text-white px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3 shadow-md border-b border-indigo-900">
    <div class="flex items-center gap-2.5">
      <span class="font-bold tracking-wider uppercase bg-indigo-800 text-indigo-100 px-2.5 py-0.5 rounded text-[10px]">Standalone Demo</span>
      <span class="text-indigo-200">Oakridge STEM Academy (@school.edu) — Event Sourcing + Smart RL Engine</span>
    </div>
    <div class="flex flex-wrap items-center gap-2.5">
      <label for="demoUserSelect" class="text-indigo-200 font-medium">Signed-in Persona (All 25 Staff):</label>
      <select id="demoUserSelect" onchange="demoSwitchUser(this.value)" class="h-8 bg-indigo-900 text-white rounded-lg px-2.5 text-xs border border-indigo-700 focus:outline-none focus:ring-1 focus:ring-indigo-400 max-w-full sm:max-w-xs truncate">
        <option value="admin@school.edu">Admin (admin@school.edu) — Full Coordinator Access</option>
      </select>
      <button onclick="demoResetData()" class="h-8 bg-indigo-800 hover:bg-indigo-700 text-white px-3 rounded-lg text-xs font-medium border border-indigo-600 shadow-2xs transition-colors">Reset Demo</button>
    </div>
  </aside>`;

module.exports = { PERSONA_BAR_HTML };
