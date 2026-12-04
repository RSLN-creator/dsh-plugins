// Assert what the running Host actually serves for this plugin's client half.
//
// The page loads a combo URL whose `rev` is a hash of the file's mtime/ctime/
// size. A stale Host keeps serving a stale bundle under a stale rev. This
// probe used to be assertion-free — it printed whatever it saw and exited 0,
// so "all suites green" said nothing. Now it asserts when the server is up
// and says SKIP when it is not running or behind the login fence.

import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const BASE = 'http://127.0.0.1:3080'

function framedHash(domain, parts) {
  const hash = createHash('sha1').update(domain).update('\0')
  for (const part of parts) hash.update(`${Buffer.byteLength(String(part))}:`).update(String(part))
  return hash.digest('hex').slice(0, 16)
}

// profile 位置因机器而异：优先读 DSH_HOME，否则回落到用户目录下的 .dsh
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const file = join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-code-explainer', 'lib', 'client.js')
let info
try {
  info = statSync(file)
} catch {
  console.log('SKIP  the web profile has no linked client.js to probe')
  process.exit(0)
}
const rev = framedHash('plugin-artifact', [String(info.mtimeMs), String(info.ctimeMs), String(info.size)])
console.log(`linked client.js: ${info.size} bytes, mtime ${new Date(info.mtimeMs).toISOString()}`)
console.log(`expected rev: ${rev}`)

const url = `${BASE}/plugins/??dsh-code-explainer/client.js&rev=${rev}`
let response
try {
  response = await fetch(url, { signal: AbortSignal.timeout(2500) })
} catch (error) {
  console.log(`SKIP  no server answered at ${BASE} (${error.message}); start dsh web to make this a real check`)
  process.exit(0)
}

// The trust fence rejects anonymous requests with 401/403 when the route is
// registered; a 404 means the Host has no such artifact at all — the stale
// case this probe exists to catch.
if (response.status === 401 || response.status === 403) {
  console.log(`SKIP  the route answered ${response.status} (behind the login fence); cannot confirm the served bytes`)
  process.exit(0)
}

const body = await response.text()
check('the running Host serves this exact client.js revision', response.status === 200,
  `status=${response.status}`)
check('the served bundle carries the injector', body.includes('syncControls'), 'syncControls present')
check('the served bundle carries the recall command', body.includes('code-explainer.recall'), 'recall present')
check('the served bundle carries the cache browser', body.includes('CacheBrowser'), 'CacheBrowser present')
check('the served bundle is the same size as disk',
  Buffer.byteLength(body) === info.size, `served=${Buffer.byteLength(body)} disk=${info.size}`)

const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
