// Verify every CSS token the plugin uses actually exists in the shipped theme.
//
// A `var(--dsw-...)` pointing at a token that was never defined does not error:
// the property silently falls back to its initial value, so borders disappear and
// text loses its colour. That kind of breakage is invisible to logic tests and
// only shows up as "it looks slightly wrong", which is the hardest thing for the
// user to report precisely. Checking the names is cheap and exact.

import { readFile } from 'node:fs/promises'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

// Every token reference in the plugin's stylesheet.
const used = new Set()
for (const match of SOURCE.matchAll(/var\((--dsw-[A-Za-z0-9-]+)/g)) used.add(match[1])
// Also the bare `--dsw-` names assigned inside the sheet (e.g. a custom fallback).
for (const match of SOURCE.matchAll(/(--dsw-[A-Za-z0-9-]+)\s*:/g)) used.add(match[1])

console.log(`tokens referenced by the plugin: ${used.size}`)

// Collect every token the frontend actually defines.
// npm 全局安装位置因机器而异：优先读环境变量，否则按平台推断
const npmGlobal = process.env.DSH_NPM_GLOBAL
  || (process.platform === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm')
    : '/usr/local/lib/node_modules')
const packagesDir = join(npmGlobal, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai')
const defined = new Set()
let scanned = 0
for (const name of await readdir(packagesDir)) {
  for (const candidate of [join(packagesDir, name, 'lib', 'client.js'), join(packagesDir, name, 'lib', 'index.js')]) {
    let text
    try {
      text = await readFile(candidate, 'utf8')
    } catch {
      continue
    }
    scanned += 1
    for (const match of text.matchAll(/(--dsw-[A-Za-z0-9-]+)\s*:/g)) defined.add(match[1])
  }
}
console.log(`bundles scanned: ${scanned}`)
console.log(`tokens defined by the frontend: ${defined.size}`)

const missing = [...used].filter((token) => !defined.has(token)).sort()
check('every token the plugin references is defined by the theme',
  missing.length === 0,
  missing.length === 0 ? 'all defined' : `missing: ${missing.join(', ')}`)

// The tokens the design depends on most: report them explicitly so a rename in
// the host is caught here rather than in a screenshot.
const critical = [
  '--dsw-alias-bg-overlay',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-brand-primary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-success-primary',
]
for (const token of critical) {
  check(`critical token exists: ${token}`, defined.has(token),
    defined.has(token) ? 'defined' : 'MISSING')
}

// The code font must use the shipped name. This specific token was invented once
// and every monospace rule silently fell back to the UI font.
check('the code font uses the shipped token name',
  SOURCE.includes('--ds-font-family-code'),
  (SOURCE.match(/--ds-font-family-code/g) || []).length + ' uses')
check('the invented monospace token is gone',
  !SOURCE.includes('--dsw-font-mono'),
  SOURCE.includes('--dsw-font-mono') ? 'still referenced' : 'removed')

// Monospace must still be applied to the places that need it.
check('code blocks render in monospace',
  /\.dce-code code\{[^}]*font-family:var\(--ds-font-family-code/.test(SOURCE),
  'code block rule uses the code font')
check('inline code renders in monospace',
  /\.dce-inline-code\{[^}]*font-family:var\(--ds-font-family-code/.test(SOURCE),
  'inline code rule uses the code font')

// The plugin must only style itself with alias tokens, never a hard-coded hex,
// except for deliberate neutral shadows and the on-brand foreground fallback.
const hexes = [...SOURCE.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0])
const allowedHexes = new Set(['#fff'])
const suspicious = hexes.filter((hex) => !allowedHexes.has(hex))
check('no hard-coded colours beyond the documented exceptions',
  suspicious.length === 0,
  suspicious.length === 0 ? 'none' : suspicious.join(', '))

// --- dark mode must not depend on hard-coded colours ---------------------
// A literal black shadow disappears on a dark surface, and pure white reads as a
// glare spot. The theme ships elevation and surface tokens for both, so using
// them is the difference between "works in light mode" and "works".
const cssStart = SOURCE.indexOf('const CSS = `')
const cssEnd = SOURCE.indexOf('\n`', cssStart + 20)
const CSS = SOURCE.slice(cssStart, cssEnd)

const shadows = [...CSS.matchAll(/box-shadow:([^;}]+)/g)].map((match) => match[1].trim())
check('every box-shadow is themed (elevation, focus ring, or inset)',
  shadows.length > 0 && shadows.every((value) => value.includes('var(--dsw-elevation')
    || value.includes('var(--dsw-focus-ring-color')
    || value.includes('inset')),
  shadows.map((value) => value.slice(0, 42)).join(' | '))
check('no hard-coded black shadow remains',
  !/box-shadow:[^;}]*rgba\(0,\s*0,\s*0/.test(CSS),
  /box-shadow:[^;}]*rgba\(0,\s*0,\s*0/.test(CSS) ? 'found' : 'none')

// A bare #fff for a control surface is wrong in dark mode; a fallback beside a
// token is fine.
const bareWhite = [...CSS.matchAll(/(?:^|[;{])\s*background:\s*#fff\b/g)]
check('no control background is a bare #fff',
  bareWhite.length === 0,
  bareWhite.length === 0 ? 'none' : `${bareWhite.length} found`)

check('the switch knob uses a themed surface',
  /\.dce-switch-knob\{[^}]*background:var\(--dsw-alias-bg-base/.test(CSS),
  'knob themed')
check('the send glyph uses the on-brand foreground token',
  /\.dce-send\{[^}]*color:var\(--dsw-alias-label-primary-foreground\)/.test(CSS),
  'send colour themed')

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
