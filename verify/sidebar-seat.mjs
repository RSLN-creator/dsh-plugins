// Verifies the sidebar seat actually explains, and only once.
//
// Both bugs this covers were silent: choosing "sidebar tab" opened a tab whose
// body stayed on its empty state (the engine was never driven), and the floating
// panel ALSO painted the same answer (a `seat` field nothing read). Either way
// the reader sees something wrong with no error anywhere.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- locate the seat logic and assert its contract ----------------------
// The opener takes an optional mode now; match up to the parameter list.
const openAt = SOURCE.indexOf('const openSidebarSeat = (target')
const openEnd = SOURCE.indexOf('// A control\'s click is published', openAt)
check('the sidebar opener is locatable', openAt > 0 && openEnd > openAt)
const openBody = openAt < 0 ? '' : SOURCE.slice(openAt, openEnd < 0 ? SOURCE.length : openEnd)

// 1. It must start an explanation, not merely open a tab.
check('the sidebar seat drives the shared engine',
  openBody.includes('openPanel('),
  openBody.includes('openPanel(') ? 'engine driven' : 'tab opened with no explanation')

// 2. The panel it opens must be marked as belonging to the sidebar.
check('the sidebar seat marks the panel as sidebar-bound',
  /openPanel\([^)]*seat:\s*'sidebar'/.test(openBody.replace(/\n/g, ' ')),
  openBody.split('\n').filter((line) => line.includes('openPanel')).join(' ').trim().slice(0, 120))

// 3. A failure to open the tab must not leave a half-started panel.
check('a refused tab open is reported, not silently ignored',
  openBody.includes('return false'))

// --- the float seat must defer to the sidebar ---------------------------
const panelAt = SOURCE.indexOf('let panelNode = null')
// 720 chars: comments around the panel anchor (popover anchoring notes) also
// live in this window; the seat gate itself sits a few lines below them.
const panelGuard = SOURCE.slice(panelAt, panelAt + 720)
check('the floating panel is gated on the seat',
  panelGuard.includes('floatSeat') && panelGuard.includes("panel.seat !== 'sidebar'"),
  panelGuard.split('\n').slice(0, 6).join(' ').trim().slice(0, 130))

check('the overlay still renders when the sidebar service is absent',
  panelGuard.includes('sidebarSeatAvailable()'),
  'graceful fallback to float')

// The seat is only reachable when its tab TYPE is registered with the
// sidebar's own registry — the slots alone never surface the page.
check('the tab type itself is registered with the sidebar registry',
  SOURCE.includes("ctx.get('sidebarRightTabs')")
    && SOURCE.includes('const registerTabType = (tabs) =>')
    && /tabs\.register\(\{\s*\n\s*\/\/ A page type[\s\S]{0,220}kind: SIDEBAR_KIND,/.test(SOURCE),
  'type + body both registered')

// --- the tab body reads the shared state, not its own request -----------
const tabAt = SOURCE.indexOf('function CodeExplainerTab()')
const tabEnd = SOURCE.indexOf('function CodeExplainer(', tabAt)
const tabBody = tabAt < 0 ? '' : SOURCE.slice(tabAt, tabEnd < 0 ? SOURCE.length : tabEnd)
check('the tab subscribes to the shared explanation state',
  tabBody.includes('explainHub.listeners.add'), 'hub subscription')
check('the tab never issues its own model request',
  !tabBody.includes('/explain') && !tabBody.includes('fetch('),
  'no duplicate request path')
check('the tab shows an empty state before any target exists',
  tabBody.includes('copy.tabEmpty'))

// --- the toggle must not clear the panel in sidebar mode ----------------
const toggleAt = SOURCE.indexOf('live.onToggle = (target) => {')
const toggleBody = SOURCE.slice(toggleAt, toggleAt + 700)
const sidebarBranch = toggleBody.slice(toggleBody.indexOf("seatPref() === 'sidebar'"), toggleBody.indexOf('const current = panelRef.current'))
check('the sidebar branch leaves the shared state intact',
  !sidebarBranch.includes('commit(null)'),
  sidebarBranch.includes('commit(null)') ? 'still clears the panel' : 'state preserved')

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
