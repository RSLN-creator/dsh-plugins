// The trust surface: what a reader must never have to guess about.
//
// Covers the product-review fixes: host error literals are localized instead
// of leaking English into a Chinese panel, an oversized source is cut AND
// disclosed at the same limit the Host enforces, the route that actually
// answered is shown (and remembered by the cache), and the banner's Explain
// button honours a selection like Alt+E and the context menu do.

import { readFile } from 'node:fs/promises'

const CLIENT = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const HOST = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- every static Host error literal is localized --------------------------
// The Host writes fixed literals for its rejection paths; anything not listed
// here surfaces verbatim inside a localized panel. Dynamic failures (provider
// messages) pass through on purpose.
const hostLiterals = new Set()
for (const match of HOST.matchAll(/\{ error: '([^']+)' \}/g)) hostLiterals.add(match[1])
for (const match of HOST.matchAll(/new Error\('([^']+)'\)/g)) hostLiterals.add(match[1])
const mapped = new Set()
for (const match of CLIENT.matchAll(/^ {6}'([^']+)': \(copy\) => copy\.err[A-Za-z]+,?$/gm)) mapped.add(match[1])
const unmapped = [...hostLiterals].filter((literal) => !mapped.has(literal)).sort()
check('every static Host error literal has a localized mapping',
  hostLiterals.size > 0 && unmapped.length === 0,
  unmapped.length === 0 ? `${hostLiterals.size} literals mapped` : `unmapped: ${unmapped.join(', ')}`)
check('error localization is applied at both failure sites',
  (CLIENT.match(/handlers\.onError\(localizeHostError\(/g) || []).length >= 2, 'HTTP branch and SSE error frame')
check('an unknown error passes through verbatim',
  CLIENT.includes('return render === undefined ? String(message) : render(copy)'), 'no guessing')

// --- truncation is disclosed, not silent -----------------------------------
// The Host cuts code at 32 000 characters; the client must cut at the same
// limit BEFORE sending (so cache identity, display and recall agree) and say
// so in the panel, in both interface languages.
check('the client knows the Host code limit',
  CLIENT.includes('const MAX_SEND_CODE = 32_000'), '32_000')
check('an oversized source is cut before anything is sent',
  CLIENT.includes('target.code.length > MAX_SEND_CODE')
    && CLIENT.includes('target.code.slice(0, MAX_SEND_CODE)'), 'cut in openPanel')
check('the truncation notice names the limit in both languages',
  CLIENT.includes("'源码超出 32 000 字符上限") && CLIENT.includes("'Source exceeds the 32 000-character limit"),
  'zh and en')
check('the notice is rendered by both seats',
  (CLIENT.match(/dce-trunc dce-note-warn/g) || []).length >= 2, 'floating panel and shared body renderer')

// --- the answering route is visible and remembered -------------------------
check('the SSE meta frame is consumed',
  CLIENT.includes("event.type === 'meta'") && CLIENT.includes('handlers.onMeta(event)'), 'meta wired')
check('the panel shows the model that answered',
  CLIENT.includes("panel.model === '' ? null : ` · ${panel.model}`"), 'title meta')
check('a settled answer records its model in the cache',
  CLIENT.includes('model: sawModel'), 'cachePut carries the route')
check('a cache hit still names the stored model',
  CLIENT.includes("cached.model !== '' && typeof handlers.onMeta === 'function'"), 'hit path replays meta')
check('the cache browser shows the model tag',
  CLIENT.includes("entry.model === '' ? null : h('span', { className: 'dce-tag' }, entry.model)"), 'card tag')

// --- Explain means the same thing on every entry point ---------------------
check('the banner toggle narrows to a live selection',
  CLIENT.includes('function targetWithLiveSelection(target)')
    && CLIENT.includes('const withSelection = targetWithLiveSelection(target)'), 'onToggle narrowed')
check('a selection is only honoured inside the pressed block',
  CLIENT.includes('selected.el !== target.el'), 'same-block guard')
check('pressing a control keeps the selection alive',
  /root\.addEventListener\('pointerdown', \(event\) => \{\s*event\.preventDefault\(\)/.test(CLIENT),
  'preventDefault on pointerdown')

// --- presets and the conditional hint --------------------------------------
check('both seats render the same follow-up presets',
  (CLIENT.match(/renderFollowupPresets\(/g) || []).length >= 3, 'definition + two seats')
check('the shortcut hint yields its row once an answer settles',
  CLIENT.includes('settled ? null : h(\'div\', { key: \'hint\''), 'hint is conditional')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
