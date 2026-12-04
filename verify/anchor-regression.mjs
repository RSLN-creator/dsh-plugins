// Proves the anchor null-guard is what makes the recall path safe.
//
// A regression test is only worth something if it fails without the fix. This
// temporarily restores the unguarded expression in memory, runs the same
// scenario, and asserts the failure actually happens.
import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const store = new Map()
const localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size },
}
const makeElement = (tag) => ({
  tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '', children: [],
  setAttribute() {}, removeAttribute() {}, hasAttribute() { return false },
  appendChild(c) { this.children.push(c); return c }, append(c) { this.children.push(c) },
  insertBefore(c) { this.children.push(c); return c }, remove() {},
  addEventListener() {}, removeEventListener() {},
  querySelector() { return null }, querySelectorAll() { return [] },
  closest() { return null }, contains() { return false },
  getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 } },
})
const documentStub = {
  createElement: makeElement, createElementNS: () => makeElement('svg'),
  head: { appendChild() {} }, body: { appendChild() {} },
  querySelector() { return null }, querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
}

/** Evaluate the bundle against one variant of the source. */
function mountWith(source) {
  const hasOwnStore = new Map()
  const storage = {
    getItem: (k) => (hasOwnStore.has(k) ? hasOwnStore.get(k) : (store.has(k) ? store.get(k) : null)),
    setItem: (k, v) => hasOwnStore.set(k, String(v)),
    removeItem: (k) => hasOwnStore.delete(k),
    key: (i) => Array.from(hasOwnStore.keys())[i] ?? null,
    get length() { return hasOwnStore.size },
  }
  const windowStub = {
    __ModuleLoader__: { load(d) { windowStub.__definition = d } },
    localStorage: storage, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(cb) { cb(); return 0 }, cancelAnimationFrame() {},
    setInterval() { return 0 }, clearInterval() {}, setTimeout() { return 0 }, clearTimeout() {},
    innerWidth: 1440, innerHeight: 900,
    getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  }

  const buckets = new Map()
  const renders = new Map()
  let current = null
  let cursor = 0
  const createElement = (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat() })
  const render = (component, props) => {
    if (!buckets.has(component)) buckets.set(component, new Map())
    current = component
    cursor = 0
    const tree = component(props)
    renders.set(component, { tree, props })
    return tree
  }
  const React = {
    createElement,
    memo: (v) => v,
    useState(initial) {
      const bucket = buckets.get(current)
      const index = cursor++
      if (!bucket.has(index)) bucket.set(index, typeof initial === 'function' ? initial() : initial)
      const component = current
      const setValue = (next) => {
        const previous = bucket.get(index)
        bucket.set(index, typeof next === 'function' ? next(previous) : next)
        const recorded = renders.get(component)
        if (recorded !== undefined) render(component, recorded.props)
      }
      return [bucket.get(index), setValue]
    },
    useRef(i) { return { current: i } },
    useCallback(f) { return f },
    useMemo(f) { return f() },
    useEffect(f) { if (typeof f === 'function') f() },
    __mount: render,
  }

  const moduleTable = { react: React, 'react/jsx-runtime': { jsx: (t, p) => ({ type: t, props: p }), jsxs: (t, p) => ({ type: t, props: p }) } }
  const requireStub = (id) => {
    if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
    throw new Error(`unexpected: ${id}`)
  }
  const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver', source)
  class MO { observe() {} disconnect() {} takeRecords() { return [] } }
  evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, () => 0, () => {}, () => 0, () => {}, MO)

  const plugin = windowStub.__definition.factory(requireStub)
  const registrations = []
  let shortcutDefinition = null
  plugin.apply({
    get(n) { return n === 'locale' ? { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} } : undefined },
    inject(services, cb) {
      const child = {}
      if (Array.isArray(services) && services.includes('locale')) child.locale = { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} }
      if (Array.isArray(services) && services.includes('shortcuts')) child.shortcuts = { register(e) { shortcutDefinition = e; return () => {} } }
      cb(child)
    },
    effect(cb) { const d = cb(); return typeof d === 'function' ? d : () => {} },
    slots: {
      inject(n, cb) { cb(); return () => {} },
      register(o, c) { registrations.push({ options: o, component: c }); return () => {} },
    },
  })

  storage.setItem('dsh-code-explainer:last:v1', JSON.stringify({ kind: 'code', code: 'x = 1', language: 'js' }))
  const overlay = registrations.find((r) => r.options.name === 'shell.overlay')
  render(overlay.component, {})
  const outcome = shortcutDefinition.resolve({ modal: null })
  if (outcome && outcome.status === 'handled') outcome.run()
  // This render is the one that must build a panel with a null anchor.
  render(overlay.component, {})
  return { ok: true }
}

// --- the fixed bundle must pass -----------------------------------------
let fixedFailure = null
try {
  mountWith(SOURCE)
} catch (error) {
  fixedFailure = error
}
check('the shipped bundle survives a null anchor', fixedFailure === null,
  fixedFailure === null ? '' : String(fixedFailure.message))

// --- the unguarded expression must throw --------------------------------
const broken = SOURCE.replace(
  "const connected = anchorEl !== null && anchorEl !== undefined && anchorEl.isConnected !== false",
  "const connected = anchorEl.isConnected !== false",
)
check('the guard is present in the shipped bundle', broken !== SOURCE,
  broken === SOURCE ? 'guard expression not found' : 'guard found and removable')

let brokenFailure = null
try {
  mountWith(broken)
} catch (error) {
  brokenFailure = error
}
check('REMOVING THE GUARD REPRODUCES THE CRASH', brokenFailure !== null,
  brokenFailure === null ? 'no failure — this test cannot catch the regression' : String(brokenFailure.message))
check('the crash is the null-anchor TypeError',
  brokenFailure !== null && /isConnected|Cannot read properties of null/.test(String(brokenFailure.message)),
  brokenFailure === null ? '' : String(brokenFailure.message))

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
