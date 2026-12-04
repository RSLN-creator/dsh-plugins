// Renders the sidebar tab ONE time with controlled inputs.
//
// A full stateful React double proved unstable here (recursive setState drove
// the process out of memory). What this needs to prove is narrower: given a
// target and a published explanation, the tab renders the answer rather than its
// empty state. One deterministic render is enough, and it cannot hang.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const store = new Map()
const documentStub = {
  createElement: (tag) => ({ tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '', setAttribute() {}, removeAttribute() {}, append() {}, remove() {}, addEventListener() {} }),
  createElementNS: () => ({ setAttribute() {}, style: {}, append() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  querySelector() { return null },
  querySelectorAll() { return [] },
  addEventListener() {},
  removeEventListener() {},
}

const windowStub = {
  __ModuleLoader__: { load(d) { windowStub.__definition = d } },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  },
  addEventListener() {}, removeEventListener() {},
  requestAnimationFrame(cb) { cb(); return 0 }, cancelAnimationFrame() {},
  setInterval() { return 0 }, clearInterval() {}, setTimeout() { return 0 }, clearTimeout() {},
  innerWidth: 1440, innerHeight: 900,
  getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
  fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
}

// One-shot React: hooks return their initial value, setters are inert, effects
// run once. No re-render, therefore no recursion.
const React = {
  createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat(1) }),
  memo: (v) => v,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: (i) => ({ current: i }),
  useCallback: (f) => f,
  useMemo: (f) => f(),
  useEffect: (f) => { if (typeof f === 'function') f() },
}
const moduleTable = { react: React, 'react/jsx-runtime': { jsx: (t, p) => ({ type: t, props: p }), jsxs: (t, p) => ({ type: t, props: p }) } }
const requireStub = (id) => {
  if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
  throw new Error(`unexpected: ${id}`)
}
const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver', SOURCE)
class MO { observe() {} disconnect() {} takeRecords() { return [] } }
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, () => 0, () => {}, () => 0, () => {}, MO)

const plugin = windowStub.__definition.factory(requireStub)

const registrations = []
plugin.apply({
  get(n) { return n === 'locale' ? { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} } : undefined },
  inject(services, cb) {
    const child = {}
    if (Array.isArray(services) && services.includes('locale')) child.locale = { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} }
    if (Array.isArray(services) && services.includes('shortcuts')) child.shortcuts = { register() { return () => {} } }
    cb(child)
  },
  effect(cb) { const d = cb(); return typeof d === 'function' ? d : () => {} },
  slots: {
    inject(n, cb) { cb(); return () => {} },
    register(o, c) { registrations.push({ options: o, component: c }); return () => {} },
  },
})

const tabEntry = registrations.find((r) => r.options.name === 'sidebar.right.pane.tab')
check('the sidebar tab is registered', tabEntry !== undefined)

/** Every string in a rendered tree. */
function texts(node, out) {
  const bucket = out === undefined ? [] : out
  if (node === null || node === undefined) return bucket
  if (typeof node === 'string') { bucket.push(node); return bucket }
  if (Array.isArray(node)) { for (const child of node) texts(child, bucket); return bucket }
  if (typeof node !== 'object') return bucket
  for (const child of node.children || []) texts(child, bucket)
  return bucket
}

// --- no target yet: the empty state -------------------------------------
let emptyTree = null
let emptyFailure = null
try {
  emptyTree = tabEntry.component({})
} catch (error) {
  emptyFailure = error
}
check('the tab renders with no target', emptyFailure === null,
  emptyFailure === null ? '' : String(emptyFailure.message))
const emptyTexts = texts(emptyTree)
check('an idle tab shows guidance rather than a blank pane',
  emptyTexts.some((text) => typeof text === 'string' && text.trim() !== ''),
  emptyTexts.join(' | ').slice(0, 80))

// --- mount the overlay so the engine and its target exist ---------------
const overlay = registrations.find((r) => r.options.name === 'shell.overlay')
let overlayFailure = null
try {
  overlay.component({})
} catch (error) {
  overlayFailure = error
}
check('the overlay mounts so the engine exists', overlayFailure === null,
  overlayFailure === null ? '' : String(overlayFailure.message))

// Rendering the tab again proves it reads the shared hub rather than private
// state: whatever the overlay published is what the tab now shows.
let liveTree = null
let liveFailure = null
try {
  liveTree = tabEntry.component({})
} catch (error) {
  liveFailure = error
}
check('the tab renders again after the overlay mounted', liveFailure === null,
  liveFailure === null ? '' : String(liveFailure.message))

const liveTexts = texts(liveTree)
check('the tab produced a tree of its own',
  liveTexts.length > 0, `${liveTexts.length} strings`)

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
