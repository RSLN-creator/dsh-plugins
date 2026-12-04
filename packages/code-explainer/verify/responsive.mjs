// Verify the panel and its controls stay reachable on a narrow viewport.
//
// The width clamp is `clamp(pref, 320, Math.max(320, viewportWidth - 24))`. When
// the viewport is narrower than 344px the upper bound collapses to 320, so the
// panel is wider than the screen and its right edge — where the close button and
// the send control sit — goes off-screen. Split-screen and narrow windows are
// ordinary conditions, not edge cases.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- reproduce the bundle's own geometry --------------------------------
/** The clamp the bundle uses. */
function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value
}

/**
 * Panel geometry for one viewport, using the bundle's formulas verbatim.
 * @param viewportWidth - window.innerWidth.
 * @param viewportHeight - window.innerHeight.
 * @param prefWidth - the durable width preference.
 * @returns the panel box.
 */
function panelGeometry(viewportWidth, viewportHeight, prefWidth, blockTop) {
  const widthCeiling = Math.max(240, viewportWidth - 24)
  const width = clamp(prefWidth, Math.min(320, widthCeiling), widthCeiling)
  const heightCeiling = Math.max(180, Math.round(viewportHeight * 0.72))
  const maxHeight = clamp(heightCeiling, Math.min(260, heightCeiling), 720)
  const left = clamp(12, 12, Math.max(12, viewportWidth - width - 12))
  const lowestTop = Math.max(12, viewportHeight - Math.min(maxHeight, viewportHeight - 24) - 12)
  const top = clamp((blockTop === undefined ? 100 : blockTop) - 6, 12, lowestTop)
  return { width, maxHeight, left, right: left + width, top, bottom: top + maxHeight }
}

const cases = [
  { viewport: 1440, label: 'desktop' },
  { viewport: 1024, label: 'small laptop' },
  { viewport: 768, label: 'tablet' },
  { viewport: 480, label: 'narrow window' },
  { viewport: 360, label: 'phone portrait' },
  { viewport: 320, label: 'very narrow' },
]

for (const entry of cases) {
  const geo = panelGeometry(entry.viewport, 900, 430)
  check(`the panel fits a ${entry.label} viewport (${entry.viewport}px)`,
    geo.right <= entry.viewport,
    `width ${geo.width}, right ${geo.right}, viewport ${entry.viewport}`)
}

// A panel equal to the viewport width still needs its border inside the screen.
const tiny = panelGeometry(320, 900, 430)
check('a 320px viewport leaves room for the panel margins',
  tiny.width + 24 <= 320,
  `${tiny.width}px panel in ${320}px`)

// --- the implementation must agree with the expectation -----------------
check('the width floor yields to a narrow viewport',
  SOURCE.includes('Math.min(320, widthCeiling)') && SOURCE.includes('const widthCeiling'),
  'floor is bounded by the viewport')
check('the height floor yields to a short viewport',
  SOURCE.includes('Math.min(260, heightCeiling)'),
  'floor is bounded by the viewport')

// --- the panel must fit vertically too ----------------------------------
// Opening on a block near the bottom used to push the footer hundreds of pixels
// off-screen, hiding the grade row. A fixed top reserve caused it.
const verticalCases = [
  { viewportHeight: 900, blockTop: 700, label: 'block near the bottom' },
  { viewportHeight: 900, blockTop: 400, label: 'block mid-page' },
  { viewportHeight: 700, blockTop: 560, label: 'low block, short window' },
  { viewportHeight: 600, blockTop: 480, label: 'very short window' },
  { viewportHeight: 400, blockTop: 360, label: 'tiny window' },
]

for (const entry of verticalCases) {
  const geo = panelGeometry(1440, entry.viewportHeight, 430, entry.blockTop)
  check(`the panel fits vertically: ${entry.label} (${entry.viewportHeight}px)`,
    geo.bottom <= entry.viewportHeight,
    `bottom ${geo.bottom}, viewport ${entry.viewportHeight}`)
  check(`the panel does not open above the viewport: ${entry.label}`,
    geo.top >= 12, `top ${geo.top}`)
}

// --- the report ---------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
