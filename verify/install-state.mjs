// Checks that the plugin is installed into the profile the running GUI uses.
//
// This is the failure that cost the most time on this project: every code fix
// was correct, every test was green, and the GUI showed nothing — because the
// plugin was linked into `profiles/web` while the desktop app was serving
// `profiles/desktop`. Nothing in the source can reveal that, so it needs its own
// check against the real filesystem and the real process.

import { readFile, readdir, access } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const PROFILES = join(homedir(), '.dsh', 'profiles')
const PACKAGE = 'dsh-code-explainer'

/** Every profile directory that exists on this machine. */
async function profiles() {
  try {
    const names = await readdir(PROFILES)
    const found = []
    for (const name of names) {
      const dir = join(PROFILES, name)
      try {
        await access(join(dir, 'package.json'))
        found.push(name)
      } catch {
        /* not a profile */
      }
    }
    return found
  } catch {
    return []
  }
}

/** Read a profile's dependency list. */
async function deps(name) {
  try {
    const raw = await readFile(join(PROFILES, name, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) }
  } catch {
    return {}
  }
}

const names = await profiles()
check('at least one profile exists', names.length > 0, names.join(', '))

const installed = []
for (const name of names) {
  const list = await deps(name)
  if (list[PACKAGE] !== undefined) installed.push({ name, spec: list[PACKAGE] })
}
check('the plugin is installed in at least one profile', installed.length > 0,
  installed.map((entry) => `${entry.name}:${entry.spec}`).join(' ') || 'none')

// Each installed profile must actually resolve the package, not just list it:
// a stale dependency entry with no link makes the loader fail silently.
for (const entry of installed) {
  const link = join(PROFILES, entry.name, 'node_modules', PACKAGE)
  let resolved = false
  try {
    await access(join(link, 'package.json'))
    resolved = true
  } catch {
    resolved = false
  }
  check(`${entry.name}: the dependency resolves to a real package`, resolved,
    resolved ? 'linked' : 'dependency listed but node_modules entry missing')
}

// The plugin mounts through the patch it ships, not through a row in the
// profile's own patch file. `dsh.bundle.patch` in the package manifest names a
// YAML file inside the package, and the loader applies it when the bundle is
// enabled. Checking the profile's cordis.patch.yml was wrong — it never contains
// third-party rows, and the plugin was mounting fine the whole time.
for (const entry of installed) {
  const root = join(PROFILES, entry.name, 'node_modules', PACKAGE)
  let declared = ''
  let patchBody = ''
  try {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    declared = (manifest.dsh && manifest.dsh.bundle && manifest.dsh.bundle.patch) || ''
  } catch {
    declared = ''
  }
  check(`${entry.name}: the package declares its bundle patch`, declared !== '',
    declared || 'no dsh.bundle.patch in package.json')

  if (declared !== '') {
    try {
      patchBody = await readFile(join(root, declared), 'utf8')
    } catch {
      patchBody = ''
    }
  }
  check(`${entry.name}: that patch file exists and inserts the plugin`,
    patchBody !== '' && patchBody.includes(PACKAGE),
    patchBody === '' ? 'patch file missing' : (patchBody.includes(PACKAGE) ? 'insert row present' : 'patch does not insert this plugin'))
}

// And the linked copy must match the source, or the GUI runs old code while the
// tests run the new code.
let sourceBytes = 0
try {
  sourceBytes = (await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')).length
} catch {
  sourceBytes = 0
}
for (const entry of installed) {
  let linkedBytes = 0
  try {
    linkedBytes = (await readFile(join(PROFILES, entry.name, 'node_modules', PACKAGE, 'lib', 'client.js'), 'utf8')).length
  } catch {
    linkedBytes = 0
  }
  check(`${entry.name}: the linked Client half matches the source`,
    linkedBytes === sourceBytes,
    linkedBytes === sourceBytes ? `${linkedBytes} bytes` : `source ${sourceBytes} vs linked ${linkedBytes}`)
}

// Report.
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) {
  console.log('\nIf a profile is missing the plugin, install it from that profile:')
  console.log('  plugin_manager install_bundle target=<repo path>')
}
process.exitCode = failed.length === 0 ? 0 : 1
