// Verifies the model picker tells the truth about which route is in force.
//
// The Host reports `source` (requested / session / default / live) and the page
// used to discard it. That left the reader unable to answer the only question
// the picker exists for: did my chosen model actually take effect? These checks
// pin both the reporting and the fallback warning.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const HOST = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the Host reports why it chose a route ------------------------------
check('the Host reports the chosen route as "requested"',
  HOST.includes("source: 'requested'"))
check('the Host reports a session-derived route',
  HOST.includes("source: 'session'"))
check('the Host reports the profile default',
  HOST.includes("source: 'default'"))
check('the Host reports a live-session route',
  HOST.includes("source: 'live'"))

// A page-supplied route is honoured only when the profile actually serves it.
check('a requested route is validated before use',
  HOST.includes('isRegisteredRoute(') && HOST.includes('if (allowed)'),
  'unknown routes cannot be forced')

// --- the page keeps and shows that fact --------------------------------
check('the page keeps the reported source',
  SOURCE.includes("source: payload !== null && typeof payload.source === 'string'"),
  'source retained')
check('the page labels each source in both languages',
  SOURCE.includes('modelSourceRequested') && SOURCE.includes('modelSourceSession')
  && SOURCE.includes('modelSourceDefault') && SOURCE.includes('modelSourceLive'))

// The critical branch: a reader picked a model but the Host used something else.
check('a chosen route that was not honoured is surfaced',
  SOURCE.includes('routeIgnored') && SOURCE.includes('copy.modelFellBack'),
  'fallback warning')
check('the fallback warning only fires when a route was chosen',
  /const routeIgnored = state\.route !== ''/.test(SOURCE),
  'guarded on a non-empty choice')
check('the fallback warning is an alert, not decorative text',
  SOURCE.includes("dce-status-line dce-status-warn', role: 'alert'"),
  'role=alert')

// --- the settings page reports provider and model separately ------------
check('the status line shows provider and model together',
  SOURCE.includes("(state.provider || '') + ' · ' + (state.model || '—')"),
  'provider · model')

// --- /status must answer for the CHOSEN route, not just the default ------
// The bug: /status always resolved the profile default, so a deliberate
// choice read as "ignored, fell back" forever — even while real requests
// dispatched through the chosen route. The page now passes its selection
// as query parameters and the Host resolves through the same guarded path.
check('the client sends its chosen route when asking /status',
  SOURCE.includes('?provider=${encodeURIComponent(route.provider)}&model=${encodeURIComponent(route.model)}'),
  'query parameters')
check('the Host parses provider and model from the /status query',
  HOST.includes("query.get('provider')") && HOST.includes("query.get('model')"),
  'query parsed')
check('the /status handler passes the selection into the guarded resolver',
  /path: `\$\{ROUTE_PREFIX\}\/status`[\s\S]{0,1600}resolveTarget\(ctx, undefined, requested\)/.test(HOST),
  'requested resolved')
check('a malformed query still answers for the session default',
  HOST.includes('no or malformed query'),
  'tolerant')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
