// Exercises the Host half against the LIVE server, not the source file.
//
// Every other suite imports lib/index.js and drives it with a fake context, so
// they prove the logic is right but never that the running process wired it up.
// The routes need a session cookie, which this script does not have, so it can
// only observe the authentication boundary — but that is exactly enough to tell
// "registered and mounted" from "absent", and it catches the profile mismatch
// that made every earlier fix invisible.

const PREFIX = '/dsh-code-explainer'

async function resolveBase() {
  if (process.env.DCE_BASE) return process.env.DCE_BASE
  for (const port of [3917, 3080, 3000, 8080]) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(1500),
      })
      if (response.status > 0) return `http://127.0.0.1:${port}`
    } catch {
      /* try the next port */
    }
  }
  return null
}

const base = await resolveBase()
if (base === null) {
  console.log('SKIP  no Harness server is listening; nothing to probe')
  process.exitCode = 0
} else {
  const routes = ['/status', '/models', '/explain']
  const absent = await fetch(`${base}${PREFIX}/not-a-real-route-71c3`, { redirect: 'manual' })
  const baseline = absent.status
  console.log(`server ${base}  baseline(absent)=${baseline}`)
  console.log('')

  const results = []
  for (const route of routes) {
    const response = await fetch(`${base}${PREFIX}${route}`, { redirect: 'manual' })
    // 401 means the plugin's own handler ran and refused the anonymous caller.
    // Anything equal to the absent-path baseline means the route is not there.
    const registered = response.status !== baseline
    results.push({ route, status: response.status, registered })
    console.log(`${registered ? 'PASS' : 'FAIL'}  ${route.padEnd(9)} -> ${response.status}${registered ? '  (registered)' : '  (NOT registered)'}`)
  }

  const failed = results.filter((entry) => entry.registered === false)
  console.log(`\n${results.length - failed.length}/${results.length} routes registered in the live process`)
  if (failed.length > 0) {
    console.log('\nThe running process does not know these routes.')
    console.log('Either the plugin is not installed in the profile the GUI uses,')
    console.log('or the process started before the Host half changed. Check with:')
    console.log('  node verify/install-state.mjs')
  }
  process.exitCode = failed.length === 0 ? 0 : 1
}
