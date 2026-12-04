// Detect whether the RUNNING server loaded the Host code that is on disk.
//
// Every other suite executes the source files directly, so they stay green while
// the live `dsh web` process may still be running an older Host bundle. HMR
// ignores `node_modules`, and the plugin is linked into the profile from there,
// so a Host-half edit only takes effect after a restart. That failure mode is
// invisible to file-based tests and looks exactly like "the feature is missing".
//
// Method: a registered route rejects an unauthenticated request with 401 BEFORE
// authentication runs (the plugin's own handler does the rejecting), so a route
// that exists answers 401 while an unregistered path under the same prefix falls
// through to the server's 404. Comparing a known route with a definitely-absent
// one keeps the inference honest — earlier this file wrongly treated 405 as
// evidence of registration, because the router answers 405 for any non-GET under
// this prefix. The absent-path control is what makes the check trustworthy.

import { readFile } from 'node:fs/promises'

const PREFIX = '/dsh-code-explainer'

/**
 * Find the running server. The GUI port changes between restarts, so a
 * hard-coded one silently turns this check into a false alarm — it did exactly
 * that after the port moved from 3080 to 3917. Probe the usual ports and keep
 * the first that answers, honouring DCE_BASE when the caller knows better.
 */
async function resolveBase() {
  if (process.env.DCE_BASE) return process.env.DCE_BASE
  for (const port of [3917, 3080, 3000, 8080]) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/status`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(1500),
      })
      // Any HTTP answer means something is listening; 401 is the expected one.
      if (response.status > 0) return `http://127.0.0.1:${port}`
    } catch {
      /* nothing on this port */
    }
  }
  return `http://127.0.0.1:3917`
}

const BASE = await resolveBase()

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const SOURCE = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')

/** Send a GET and report the status without throwing. */
async function get(path) {
  try {
    const response = await fetch(`${BASE}${path}`, { redirect: 'manual' })
    return { path, status: response.status }
  } catch (error) {
    return { path, status: 0, error: String(error.message) }
  }
}

const absent = await get(`${PREFIX}/definitely-not-a-route-9f3a`)
const status = await get(`${PREFIX}/status`)
const models = await get(`${PREFIX}/models`)

check('the server answered', absent.status !== 0,
  absent.status === 0 ? `unreachable at ${BASE}: ${absent.error}` : `replied ${absent.status}`)

if (absent.status === 0) {
  for (const entry of results) {
    console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
  }
  console.log(`\n${results.filter((entry) => entry.ok).length}/${results.length} checks passed`)
  console.log('\nSkipped the deployment comparison: no server to compare against.')
  process.exitCode = 0
} else {
  // The control: a path that cannot exist. Whatever it returns is what "absent"
  // looks like in this server, so the other probes are read against that.
  check('an absent path is reported as absent', absent.status === 404,
    `${absent.status} — this is the baseline for "not registered"`)

  check('the status route is registered', status.status !== absent.status,
    `status ${status.status} vs absent ${absent.status}`)

  const declaresModels = SOURCE.includes('${ROUTE_PREFIX}/models')
  check('the source declares the models route', declaresModels,
    declaresModels ? 'declared in lib/index.js' : 'not in source')

  // The point of the whole file: does the process know what the file declares?
  const modelsServed = models.status !== absent.status
  check('the running process serves every route the source declares',
    !declaresModels || modelsServed,
    modelsServed
      ? 'served'
      : 'MISSING — the process predates this route; restart `dsh web`')

  console.log(`\nbaseline(absent)=${absent.status}  status=${status.status}  models=${models.status}`)
  if (declaresModels && !modelsServed) {
    console.log('\nThe Host half on disk is newer than the running process.')
    console.log('Restart `dsh web` to load it; until then the model picker has no routes.')
  } else {
    console.log('\nThe running process matches the Host code on disk.')
  }
}

const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
