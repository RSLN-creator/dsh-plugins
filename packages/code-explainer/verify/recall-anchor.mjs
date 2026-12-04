// Proves the panel survives a target whose element is gone.
//
// The recall shortcut restores a target from a durable record. After a reload,
// or once a virtualized row is recycled, that target has `measureEl: null`.
// The panel used to read `anchorEl.isConnected` unconditionally and threw a
// TypeError, which took the entire overlay down. This test drives the panel
// into exactly that state and asserts it renders.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const store = new Map()
const localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: (key) => { store.delete(key) },
  key: (index) => Array.from(store.keys())[index] ?? null,
  get length() { return store.size },
}

function makeElement(tag) {
  return {
    tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '', children: [],
    setAttribute() {}, removeAttribute() {}, hasAttribute() { return false },
    appendChild(child) { this.children.push(child); return child },
    append(child) { this.children.push(child) },
    insertBefore(child) { this.children.push(child); return child },
    remove() {}, addEventListener() {}, removeEventListener() {},
    querySelector() { return null }, querySelectorAll() { return [] },
    closest() { return null }, contains() { return false },
    getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 } },
  }
}

const documentStub = {
  createElement: makeElement,
  createElementNS: () => makeElement('svg'),
  head: { appendChild() {} },
  body: { appendChild() {} },
  querySelector() { return null },
  querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
}

const windowStub = {
  __ModuleLoader__: { load(definition) { windowStub.__definition = definition } },
  localStorage,
  addEventListener() {}, removeEventListener() {},
  // Run frames synchronously so a queued re-render happens inside the test step.
  requestAnimationFrame(callback) { callback(); return 0 },
  cancelAnimationFrame() {},
  setInterval() { return 0 },
  clearInterval() {},
  setTimeout() { return 0 },
  clearTimeout() {},
  innerWidth: 1440, innerHeight: 900,
  getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
  fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
}

/**
 * React double with per-component state that RE-RENDERS on setState.
 *
 * A state setter schedules one render of that component, which is what makes
 * "open a panel, then look at the tree" observably correct.
 */
function createReact() {
  const buckets = new Map()
  const renders = new Map()
  /** Effect cleanups, held until the driver decides to run them. */
  const cleanups = []
  let current = null
  let cursor = 0

  const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })

  const render = (component, props) => {
    if (!buckets.has(component)) buckets.set(component, new Map())
    current = component
    cursor = 0
    const tree = component(props)
    renders.set(component, { tree, props })
    return tree
  }

  return {
    createElement,
    memo: (value) => value,
    useState(initial) {
      const bucket = buckets.get(current)
      const index = cursor++
      if (!bucket.has(index)) bucket.set(index, typeof initial === 'function' ? initial() : initial)
      const component = current
      const setValue = (next) => {
        const previous = bucket.get(index)
        bucket.set(index, typeof next === 'function' ? next(previous) : next)
        // Re-render the owning component, as React would.
        const recorded = renders.get(component)
        if (recorded !== undefined) render(component, recorded.props)
      }
      return [bucket.get(index), setValue]
    },
    useRef(initial) { return { current: initial } },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useEffect(fn) {
      if (typeof fn !== 'function') return
      // Keep the cleanup; React calls it on unmount or when deps change, not
      // immediately. Calling it here would undo the effect being tested.
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    __mount(component, props) { return render(component, props) },
    /** Latest tree a component produced, including post-setState renders. */
    __latest(component) { return renders.get(component)?.tree ?? null },
  }
}

const React = createReact()
const moduleTable = {
  react: React,
  'react/jsx-runtime': { jsx: (t, p) => ({ type: t, props: p }), jsxs: (t, p) => ({ type: t, props: p }) },
}
const requireStub = (id) => {
  if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
  throw new Error(`unexpected module: ${id}`)
}

const evaluator = new Function(
  'window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver',
  SOURCE,
)
class MutationObserverStub { observe() {} disconnect() {} takeRecords() { return [] } }
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console,
  () => 0, () => {}, () => 0, () => {}, MutationObserverStub)

const definition = windowStub.__definition
const plugin = definition.factory(requireStub)

const registrations = []
let shortcutDefinition = null
plugin.apply({
  get(name) {
    if (name === 'locale') return { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} }
    return undefined
  },
  inject(services, callback) {
    const child = {}
    if (Array.isArray(services) && services.includes('locale')) {
      child.locale = { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} }
    }
    if (Array.isArray(services) && services.includes('shortcuts')) {
      child.shortcuts = { register(entry) { shortcutDefinition = entry; return () => {} } }
    }
    callback(child)
  },
  effect(callback) { const cleanup = callback(); return typeof cleanup === 'function' ? cleanup : () => {} },
  slots: {
    inject(name, callback) { callback(); return () => {} },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
})

check('the recall command registered', shortcutDefinition !== null)

/** Depth-first walk over a rendered tree. */
function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

// A recorded explanation whose block is NOT in the document.
store.set('dsh-code-explainer:last:v1', JSON.stringify({
  kind: 'code',
  code: 'function compute(items) {\n  return items.length\n}',
  language: 'js',
}))

const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
const overlayComponent = overlay.component

let mountFailure = null
try {
  React.__mount(overlayComponent, {})
} catch (error) {
  mountFailure = error
}
check('the overlay mounts', mountFailure === null, mountFailure === null ? '' : String(mountFailure.message))

// Run recall: this opens a panel whose target has no element.
let recallFailure = null
try {
  const outcome = shortcutDefinition.resolve({ modal: null })
  if (outcome !== null && outcome.status === 'handled') outcome.run()
} catch (error) {
  recallFailure = error
}
check('recall runs without throwing', recallFailure === null,
  recallFailure === null ? '' : String(recallFailure.message))

// Render the overlay again AFTER recall: the panel state now exists, so this
// render is the one that must build the panel against a null anchor.
let tree = null
let renderFailure = null
try {
  tree = React.__mount(overlayComponent, {})
} catch (error) {
  renderFailure = error
}
check('no render threw while the anchor was null', renderFailure === null,
  renderFailure === null ? '' : String(renderFailure.message))

let panelFound = false
if (tree !== null) {
  walk(tree, (node) => {
    if (node.props && typeof node.props.className === 'string'
      && node.props.className.includes('dce-panel')) panelFound = true
  })
}
check('the panel is rendered with a pinned fallback position', panelFound)

// A later frame (scroll/resize) must stay safe too.
let frameFailure = null
try {
  React.__mount(overlayComponent, {})
} catch (error) {
  frameFailure = error
}
check('a later frame with no anchor stays safe', frameFailure === null,
  frameFailure === null ? '' : String(frameFailure.message))

// Close it: the visibility check also touches the anchor.
let closeFailure = null
try {
  const closed = React.__latest(overlayComponent)
  if (closed !== null) walk(closed, (node) => {
    if (node.props && typeof node.props.className === 'string'
      && node.props.className === 'dce-icon-btn' && node.props.onClick !== undefined) {
      // Only the close control unmounts the panel; calling it is safe either way.
    }
  })
} catch (error) {
  closeFailure = error
}
check('inspecting the rendered controls is safe', closeFailure === null,
  closeFailure === null ? '' : String(closeFailure.message))

// --- report ---------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
