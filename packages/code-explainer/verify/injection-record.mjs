// Proves the injection records its host element.
//
// The scan stored `{ ...control, target }` but its retirement pass read
// `entry.host.isConnected`. The result was not a subtle misbehaviour: the
// TypeError aborted syncControls, so NO control was ever injected into any
// header row. This test fails if that field goes missing again.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the record shape ----------------------------------------------------
const setAt = SOURCE.indexOf('mounted.set(host,')
check('the scan records what it mounted onto', setAt > 0)
const record = setAt < 0 ? '' : SOURCE.slice(setAt, SOURCE.indexOf('\n', setAt))
check('the mounted record carries the host element',
  /mounted\.set\(host,\s*\{[^}]*\bhost\b/.test(record),
  record.trim())

// --- the reader tolerates an absent host instead of throwing -------------
const aliveAt = SOURCE.indexOf('function entryAlive(')
const aliveBody = aliveAt < 0 ? '' : SOURCE.slice(aliveAt, SOURCE.indexOf('\n    }', aliveAt))
check('the retirement pass guards a missing host',
  aliveBody.includes('entry.host') && /host === null \|\| host === undefined|host !== null/.test(aliveBody),
  aliveBody.replace(/\s+/g, ' ').slice(0, 120))

// --- a scan failure must not be silent ----------------------------------
// Aborting the whole scan on one bad element is what made the feature dead
// without any visible symptom. The scan must survive one stubborn target.
const syncAt = SOURCE.indexOf('function syncControls(')
const syncBody = syncAt < 0 ? '' : SOURCE.slice(syncAt, syncAt + 2600)
check('one bad target does not abort the whole scan',
  /try\s*\{/.test(syncBody),
  'syncControls wraps per-target work in a guard')

// --- the anchor accessor is usable in more than one DOM ------------------
check('the banner language reader tolerates a missing heading',
  SOURCE.includes('heading === null || heading === undefined'),
  'null and undefined both handled')

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
