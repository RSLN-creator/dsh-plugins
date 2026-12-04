// Verify a dragged panel position survives closing and reopening.
//
// The panel could always be dragged, but the drag lived only in component state:
// reopening reset the offset to {x:0,y:0}. The brief lists where the floating
// panel sits as a configurable thing, so an adjustment the reader made and then
// lost is a defect, not an inconvenience.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const clamp = (value, min, max) => (value < min ? min : value > max ? max : value)

// --- extract the real helpers from the bundle --------------------------
const helperStart = SOURCE.indexOf('function storedOffset(placement)')
const helperEnd = SOURCE.indexOf('/** Where explanations open: a floating panel over the code, or a sidebar tab. */')
if (helperStart < 0 || helperEnd < 0) throw new Error('offset helpers not found')

/** Build a sandbox with a fake preference store and the bundle's own helpers. */
function makeStore(initial) {
  const memory = new Map()
  if (initial !== undefined) memory.set('dsh-code-explainer:v1', JSON.stringify(initial))
  const windowStub = {
    localStorage: {
      getItem: (key) => (memory.has(key) ? memory.get(key) : null),
      setItem: (key, value) => memory.set(key, String(value)),
      removeItem: (key) => memory.delete(key),
    },
  }
  const prefs = {
    readPrefs() {
      try {
        const raw = windowStub.localStorage.getItem('dsh-code-explainer:v1')
        if (raw === null) return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    },
    writePrefs(patch) {
      const next = { ...prefs.readPrefs(), ...patch }
      windowStub.localStorage.setItem('dsh-code-explainer:v1', JSON.stringify(next))
    },
  }
  const helpers = new Function('readPrefs', 'writePrefs', 'clamp', `
    ${SOURCE.slice(helperStart, helperEnd)}
    return { storedOffset, rememberOffset }
  `)(prefs.readPrefs, prefs.writePrefs, clamp)
  return { ...helpers, raw: () => prefs.readPrefs() }
}

// --- a fresh reader has no stored offset --------------------------------
const fresh = makeStore()
const zero = fresh.storedOffset('beside')
check('a first-time reader starts at the anchor',
  zero.x === 0 && zero.y === 0, `${zero.x},${zero.y}`)

// --- remembering a drag ------------------------------------------------
fresh.rememberOffset('beside', { x: 120, y: -80 })
const recalled = fresh.storedOffset('beside')
check('the drag is remembered', recalled.x === 120 && recalled.y === -80,
  `${recalled.x},${recalled.y}`)

// --- reopening in the same mode restores it ----------------------------
check('reopening restores the offset',
  fresh.storedOffset('beside').x === 120, 'same values')

// --- offsets are per placement mode -----------------------------------
check('"centre" does not inherit the "beside" drag',
  fresh.storedOffset('center').x === 0 && fresh.storedOffset('center').y === 0,
  'independent per mode')

fresh.rememberOffset('center', { x: 0, y: 40 })
check('other modes keep their own values',
  fresh.storedOffset('beside').x === 120 && fresh.storedOffset('center').y === 40,
  `beside ${fresh.storedOffset('beside').x}, centre ${fresh.storedOffset('center').y}`)

// --- a drag cannot park the panel off-screen ---------------------------
fresh.rememberOffset('left', { x: 99_999, y: -99_999 })
const extreme = fresh.storedOffset('left')
check('an absurd offset is clamped',
  Math.abs(extreme.x) <= 600 && Math.abs(extreme.y) <= 600,
  `${extreme.x},${extreme.y}`)

// --- corrupt storage must not throw ------------------------------------
const corrupt = makeStore({ offsets: 'not an object' })
const safe = corrupt.storedOffset('beside')
check('a corrupt offset record falls back to the anchor',
  safe.x === 0 && safe.y === 0, `${safe.x},${safe.y}`)

const partial = makeStore({ offsets: { beside: { x: 'abc', y: null } } })
const partialSafe = partial.storedOffset('beside')
check('a non-numeric offset falls back to the anchor',
  partialSafe.x === 0 && partialSafe.y === 0, `${partialSafe.x},${partialSafe.y}`)

// --- writing must not clobber other preferences ------------------------
const shared = makeStore({ level: 4, width: 500, seat: 'sidebar' })
shared.rememberOffset('beside', { x: 30, y: 10 })
const after = shared.raw()
check('the drag does not erase the grade preference', after.level === 4, String(after.level))
check('the drag does not erase the width preference', after.width === 500, String(after.width))
check('the drag does not erase the seat preference', after.seat === 'sidebar', String(after.seat))

// --- the two ends of the round trip must both be wired ----------------
check('opening a panel reads the remembered offset',
  SOURCE.includes('offset: storedOffset(initialPlacement)'),
  'openPanel restores')
check('releasing a drag writes the offset',
  // The up-handler now also snaps to edges and persists pinned drags, so the
  // assertion reads the whole startDrag body instead of a fixed char window.
  (() => {
    const dragStart = SOURCE.indexOf('const startDrag = React.useCallback(')
    const dragBody = SOURCE.slice(dragStart, SOURCE.indexOf('const startResize', dragStart))
    return dragBody.includes('const up = () => {') && dragBody.includes('rememberOffset(')
  })(),
  'pointerup persists')
// The drag itself must track the pointer directly on the DOM node; routing
// every pointermove through a React commit made the panel trail the pointer.
check('dragging moves the panel directly, without a commit per frame',
  /const move = \(moveEvent\) => \{[\s\S]{0,700}dom\.style\.left/.test(SOURCE)
    && SOURCE.includes('dom.style.top = `${Math.round(latest.y)}px`'),
  'direct DOM writes during the drag')
check('releasing near a viewport edge pins the panel to it',
  SOURCE.includes('let edgePin = null')
    && SOURCE.includes('commit({ ...settled, pinned: true, pinPos: pin })'),
  'edge release = pin, one gesture')
check('a pinned panel keeps its position and survives its block unmounting',
  SOURCE.includes("current.pinned !== true) commit(null)")
    && SOURCE.includes('pinned: true, pinPos: pin'),
  'pinned panels do not close with the anchor')
check('the corner grip stores both width and height',
  SOURCE.includes('writePrefs({ width, panelHeight: height })')
    && SOURCE.includes('panel.height > 0 ? { height:'),
  'persisted size')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
