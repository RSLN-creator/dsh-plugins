// Verify the in-panel code block header pins like the shipped renderer's.
//
// The official CodeBlock keeps its banner visible while the code scrolls
// (`.bannerWrap { position: sticky; top: 0; … }`, an opaque fill). The
// explanation panel's own Markdown code blocks had a static lang row, and —
// the trap — the wrapper clipped with `overflow: hidden` for rounded corners,
// which would have neutered sticky even if it had been set: a clipped
// ancestor becomes the sticky element's scroll context and never scrolls.
// The header is sticky AND the clipping moved onto the rows themselves.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const langAt = SOURCE.indexOf('.dce-code-lang{')
const wrapAt = SOURCE.indexOf('.dce-code{')
const preAt = SOURCE.indexOf('.dce-code pre{')

// --- the lang row pins ---------------------------------------------------
const langRule = SOURCE.slice(langAt, SOURCE.indexOf('}', langAt) + 1)
check('the lang row is sticky', langRule.includes('position:sticky'), 'sticky')
check('it pins to the top of the scrolling body', langRule.includes('top:0'), 'top:0')
check('it sits above the code it overlays', langRule.includes('z-index:1'), 'z-index')

// --- sticky must not be neutered by a clipping wrapper -------------------
const wrapRule = SOURCE.slice(wrapAt, SOURCE.indexOf('}', wrapAt) + 1)
check('the code wrapper no longer clips (overflow would capture the sticky context)',
  !wrapRule.includes('overflow:hidden'), 'unclipped wrapper')

// --- the visual contract the clipping used to provide --------------------
check('the lang row has its own opaque fill so code scrolls under it',
  langRule.includes('background:var(--dsw-alias-bg-layer-2)'), 'opaque fill')
const preRule = SOURCE.slice(preAt, SOURCE.indexOf('}', preAt) + 1)
check('the pre carries the bottom radii so the block still reads rounded',
  preRule.includes('border-bottom-left-radius') && preRule.includes('border-bottom-right-radius'),
  'bottom radii on the pre')
check('the lang row carries the top radii',
  langRule.includes('border-top-left-radius') && langRule.includes('border-top-right-radius'),
  'top radii on the header')
check('the comment records why the wrapper must stay unclipped',
  SOURCE.includes('a clipped ancestor becomes the sticky'), 'rationale kept')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
