// Confirms the Client half is a well-formed module for the platform loader.
//
// The Client half is not an ES module: the loader hands it `require` and expects
// a factory call. A syntax error or a wrong shape fails silently in the browser
// (the entry simply never mounts), so it is worth asserting the contract here
// rather than discovering it as "the buttons are missing".

import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// 1. It parses as a script (not a module) — the loader does not import it.
let parsed = true
let parseError = ''
try {
  new vm.Script(SOURCE, { filename: 'client.js' })
} catch (error) {
  parsed = false
  parseError = String(error.message)
}
check('the Client half parses as a plain script', parsed, parseError)

// 2. It registers through the documented global, with the package id.
check('it calls the module loader',
  SOURCE.includes('__ModuleLoader__.load'), 'load call present')
const idMatch = SOURCE.match(/__ModuleLoader__\.load\(\s*\{\s*id:\s*'([^']+)'/)
check('it registers under its package name',
  idMatch !== null && idMatch[1] === 'dsh-code-explainer',
  idMatch === null ? 'no id found' : idMatch[1])

// 3. The factory must request only modules the platform actually provides.
// The full `@deepseek-ai/…` names are the frozen module table's keys
// (web/src/platform.ts); the short spellings are kept for older hosts.
const provided = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  'dsh-client-store',
  '@deepseek-ai/dsh-client-store',
  'dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-slots',
  'dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-primitives',
  'dsh-client-ui-dockkit',
  '@deepseek-ai/dsh-client-ui-dockkit',
])
const required = [...SOURCE.matchAll(/\brequire\(\s*'([^']+)'\s*\)/g)].map((m) => m[1])
const unknown = [...new Set(required)].filter((name) => !provided.has(name))
check('it requires only platform-provided modules', unknown.length === 0,
  unknown.length === 0 ? [...new Set(required)].join(', ') : `unknown: ${unknown.join(', ')}`)

// 4. The returned shape must declare its slot dependency and an apply.
check('the factory returns an inject declaration and an apply',
  /inject:\s*\[/.test(SOURCE) && /\bapply\b/.test(SOURCE), 'both present')
check('it injects the slots service',
  SOURCE.includes("'slots'"), 'slots injected')

// 5. It must not import itself or use a bare relative specifier.
const relative = required.filter((name) => name.startsWith('.'))
check('no relative requires', relative.length === 0,
  relative.length === 0 ? 'none' : relative.join(', '))

// Report.
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
