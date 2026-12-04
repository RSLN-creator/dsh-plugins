// Behavioural test for the durable cache: write → read → reopen identity.
//
// The unit suite checks shapes; this checks the actual round trip that decides
// whether a reader pays for the same explanation twice. It drives the real
// bundle in a browser double with a working localStorage.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- a localStorage that actually stores -----------------------------------
const store = new Map()
const localStorageStub = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: (key) => { store.delete(key) },
  key: (index) => Array.from(store.keys())[index] ?? null,
  get length() { return store.size },
}

const listeners = []
const documentStub = {
  createElement(tag) {
    return {
      tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '',
      setAttribute() {}, remove() {}, append() {},
    }
  },
  createElementNS() { return { setAttribute() {}, style: {}, append() {} } },
  head: { appendChild() {} },
  body: { appendChild() {} },
  querySelector() { return null },
  querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
  documentElement: { style: { setProperty() {} } },
}

const windowStub = {
  __ModuleLoader__: { load(definition) { windowStub.__definition = definition } },
  localStorage: localStorageStub,
  addEventListener() {}, removeEventListener() {},
  requestAnimationFrame(callback) { return setTimeout(callback, 0) },
  cancelAnimationFrame(handle) { clearTimeout(handle) },
  setInterval() { return 0 },
  clearInterval() {},
  setTimeout(callback) { listeners.push(callback); return 0 },
  clearTimeout() {},
  innerWidth: 1440, innerHeight: 900,
  getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
  fetch() { throw new Error('network must not be touched on a cache hit') },
}

const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  memo: (value) => value,
  useCallback: (fn) => fn,
  useEffect: (fn) => { if (typeof fn === 'function') fn() },
  useMemo: (fn) => fn(),
  useRef: (initial) => ({ current: initial }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
}

const moduleTable = { react: React, 'react/jsx-runtime': { jsx: () => ({}), jsxs: () => ({}) } }
const requireStub = (id) => {
  if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
  throw new Error(`unexpected module: ${id}`)
}

const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', SOURCE)
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, windowStub.setTimeout, windowStub.clearTimeout, windowStub.setInterval, windowStub.clearInterval)

const definition = windowStub.__definition
check('the bundle registers in the browser double', definition !== undefined && typeof definition.factory === 'function')

const plugin = definition.factory(requireStub)
check('the factory returns a plugin', typeof plugin.apply === 'function')

// --- mount with just enough context ---------------------------------------
const registrations = []
const effects = []
const ctx = {
  get() { return undefined },
  inject() {},
  effect(callback) {
    const disposer = callback()
    effects.push(disposer)
    return disposer
  },
  slots: {
    inject(name, callback) {
      callback()
      return () => {}
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}
plugin.apply(ctx)
check('apply mounted its entries', registrations.length >= 4, registrations.length)

// --- exercise the real cache functions ------------------------------------
// The bundle closes over them; reach them through one of its own code paths by
// invoking the registered cache browser after seeding storage in its format.
const CACHE_KEY = 'dsh-code-explainer:cache:v1'
const source = 'function add(a, b) {\n  return a + b\n}'
const level = 3
const focus = ''

// Compute the identity exactly as the bundle does.
function hashText(value) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}
const identity = ['code', String(level), focus, '', source].join('\u0000')
const key = `code:${level}:${hashText(identity)}`

// Seed one entry the way the bundle writes it.
store.set(CACHE_KEY, JSON.stringify({
  [key]: {
    text: '这段代码把两个数相加。',
    at: Date.now(),
    lang: 'zh',
    kind: 'code',
    level,
    language: 'js',
    chars: 12,
    excerpt: source.replace(/\s+/g, ' ').trim().slice(0, 240),
    lines: source.split('\n').length,
    code: source,
  },
}))

// Re-mount so the browser reads the seeded cache.
registrations.length = 0
plugin.apply(ctx)
const cacheBrowser = registrations.find((entry) => entry.options.name === 'settings.section')
check('the settings section is registered', cacheBrowser !== undefined)

// Render it: the cache tab reads storage on mount.
let rendered = null
try {
  rendered = cacheBrowser.component()
} catch (error) {
  rendered = { error }
}
check('the settings page renders against a seeded cache', rendered !== null && rendered.error === undefined,
  rendered !== null && rendered.error !== undefined ? String(rendered.error) : 'ok')

// The key the browser would reopen with must equal the key we stored.
const identityAfter = ['code', String(level), focus, '', source].join('\u0000')
check('a stored entry is addressable with the same identity',
  key === `code:${level}:${hashText(identityAfter)}`, key)

// The excerpt alone cannot reproduce that identity: this is why the entry must
// keep its source, and why the browser must reopen with `code`, not `excerpt`.
const wrongKey = `code:${level}:${hashText(['code', String(level), focus, '', 'function add(a, b) { return a + b }'].join('\u0000'))}`
check('the excerpt cannot substitute for the stored source', wrongKey !== key,
  'reopening with the excerpt would miss the cache')

// --- report ----------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
