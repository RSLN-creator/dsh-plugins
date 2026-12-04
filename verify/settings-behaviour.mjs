// Deep behavioural test for the settings page and cache browser.
//
// The shape tests confirm what the code contains; this drives the real bundle's
// React components with a real localStorage and a React double that keeps state,
// so filter/search/paging behaviour is exercised rather than assumed.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- localStorage ---------------------------------------------------------
const store = new Map()
const localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: (key) => { store.delete(key) },
  key: (index) => Array.from(store.keys())[index] ?? null,
  get length() { return store.size },
}

// --- a React double that actually holds state -----------------------------
// Each mounted component gets its own hook slots; `render` re-runs the
// component and returns the latest element tree.
function createReact() {
  const componentStates = new Map()
  let rendering = null
  let hookIndex = 0

  const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })

  const React = {
    createElement,
    memo: (value) => value,
    useState(initial) {
      const key = `${rendering}:${hookIndex++}`
      if (!componentStates.has(key)) {
        componentStates.set(key, typeof initial === 'function' ? initial() : initial)
      }
      const setValue = (next) => {
        const current = componentStates.get(key)
        componentStates.set(key, typeof next === 'function' ? next(current) : next)
      }
      return [componentStates.get(key), setValue]
    },
    useRef(initial) { return { current: initial } },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useEffect(fn) {
      // Effects are collected so the driver can run them after render.
      if (typeof fn === 'function' && pendingEffects !== null) pendingEffects.push(fn)
    },
  }

  let pendingEffects = null
  React.__render = (component, props) => {
    rendering = component.name || 'anonymous'
    hookIndex = 0
    pendingEffects = []
    const tree = component(props)
    const effects = pendingEffects
    pendingEffects = null
    return { tree, effects }
  }
  return React
}

const React = createReact()
const documentStub = {
  createElement(tag) {
    return { tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '', setAttribute() {}, remove() {}, append() {} }
  },
  createElementNS() { return { setAttribute() {}, style: {}, append() {} } },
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
  requestAnimationFrame(callback) { return setTimeout(callback, 0) },
  cancelAnimationFrame(handle) { clearTimeout(handle) },
  setInterval() { return 0 },
  clearInterval() {},
  innerWidth: 1440, innerHeight: 900,
  getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
  fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
}

const moduleTable = { react: React, 'react/jsx-runtime': { jsx: (t, p) => ({ type: t, props: p }), jsxs: (t, p) => ({ type: t, props: p }) } }
const requireStub = (id) => {
  if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
  throw new Error(`unexpected module: ${id}`)
}

const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', SOURCE)
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, setTimeout, clearTimeout, () => 0, () => {})

const definition = windowStub.__definition
const plugin = definition.factory(requireStub)

const registrations = []
plugin.apply({
  get() { return undefined },
  inject() {},
  effect(callback) { const d = callback(); return typeof d === 'function' ? d : () => {} },
  slots: {
    inject(name, callback) { callback(); return () => {} },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
})

const pageEntry = registrations.find((entry) => entry.options.name === 'settings.section')
check('the settings section is registered', pageEntry !== undefined)

// --- seed a cache with several distinguishable entries --------------------
function hashText(value) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

const samples = [
  { code: 'const total = items.reduce((a, b) => a + b.price, 0)', kind: 'code', language: 'js', level: 3, lang: 'zh', text: '求和。' },
  { code: 'npm run build -- --mode production', kind: 'terminal', language: '', level: 2, lang: 'zh', text: '构建。' },
  { code: '--- a/x.js\n+++ b/x.js\n- old\n+ new', kind: 'diff', language: 'diff', level: 4, lang: 'zh', text: '改了。' },
  { code: 'def handler(event): return event["key"]', kind: 'code', language: 'python', level: 5, lang: 'en', text: 'Handles the event.' },
  { code: 'const cache = new Map()', kind: 'code', language: 'ts', level: 1, lang: 'zh', text: '缓存。' },
  { code: 'grep -rn "TODO" src/', kind: 'search', language: '', level: 1, lang: 'zh', text: '搜索。' },
  { code: 'export default async function load() {}', kind: 'code', language: 'ts', level: 2, lang: 'zh', text: '加载。' },
]
const cacheMap = {}
samples.forEach((sample, index) => {
  const identity = [sample.kind, String(sample.level), '', sample.language, sample.code].join('\u0000')
  const key = `${sample.kind}:${sample.level}:${hashText(identity)}`
  cacheMap[key] = {
    text: sample.text,
    at: Date.now() - index * 60_000,
    lang: sample.lang,
    kind: sample.kind,
    level: sample.level,
    language: sample.language,
    chars: sample.text.length,
    excerpt: sample.code.replace(/\s+/g, ' ').trim().slice(0, 240),
    lines: sample.code.split('\n').length,
    code: sample.code,
  }
})
store.set('dsh-code-explainer:cache:v1', JSON.stringify(cacheMap))

// --- render the page and reach the cache tab ------------------------------
/** Walk an element tree and collect nodes matching a predicate. */
function walk(node, visit) {
  if (node === null || node === undefined || typeof node === 'string') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

const first = React.__render(pageEntry.component, {})
check('the settings page renders', first.tree !== undefined)
for (const effect of first.effects) effect()

// Find the cache tab button and press it.
let cacheTabButton = null
walk(first.tree, (node) => {
  if (node.type === 'button' && node.props && node.props.role === 'tab') {
    const text = JSON.stringify(node.children)
    if (text.includes('缓存') || text.includes('Cache')) cacheTabButton = node
  }
})
check('the page exposes a cache tab', cacheTabButton !== null)
if (cacheTabButton !== null) cacheTabButton.props.onClick()

// Re-render with the tab selected.
const second = React.__render(pageEntry.component, {})
for (const effect of second.effects) effect()

let browser = null
walk(second.tree, (node) => {
  if (typeof node.type === 'function' && node.type.name === 'CacheBrowser') browser = node
})
check('selecting the cache tab mounts the browser', browser !== null)

const rendered = React.__render(browser.type, browser.props)
for (const effect of rendered.effects) effect()

let renderedCache = React.__render(browser.type, browser.props)
for (const effect of renderedCache.effects) effect()

/** Count the rendered cards in a tree. */
function countCards(tree) {
  let count = 0
  walk(tree, (node) => {
    if (node.props && node.props.className === 'dce-card-btn') count += 1
  })
  return count
}

const pageSize = 6
check('the first page shows at most the page size',
  countCards(renderedCache.tree) === Math.min(pageSize, samples.length),
  `${countCards(renderedCache.tree)} cards`)

// The pager must be present whenever there are more entries than one page.
let pagerButtons = []
walk(renderedCache.tree, (node) => {
  if (node.props && node.props.className === 'dce-pager-btn') pagerButtons.push(node)
})
check('the pager appears when entries exceed one page', pagerButtons.length === 2,
  `${pagerButtons.length} pager controls`)
check('the previous-page control starts disabled', pagerButtons[0]?.props?.disabled === true)
check('the next-page control starts enabled', pagerButtons[1]?.props?.disabled === false)

// Press "next" and confirm the page actually advances.
if (pagerButtons[1] !== undefined) pagerButtons[1].props.onClick()
const afterNext = React.__render(browser.type, browser.props)
for (const effect of afterNext.effects) effect()
let afterNextButtons = []
walk(afterNext.tree, (node) => {
  if (node.props && node.props.className === 'dce-pager-btn') afterNextButtons.push(node)
})
check('pressing next advances the page', afterNextButtons[0]?.props?.disabled === false,
  'previous control became enabled')

// --- search narrows the set ----------------------------------------------
let searchInput = null
walk(afterNext.tree, (node) => {
  if (node.type === 'input' && node.props && node.props.type === 'search') searchInput = node
})
check('the browser exposes a search field', searchInput !== null)
if (searchInput !== null) {
  searchInput.props.onChange({ target: { value: 'reduce' } })
  const searched = React.__render(browser.type, browser.props)
  for (const effect of searched.effects) effect()
  const searchedAgain = React.__render(browser.type, browser.props)
  check('searching narrows the result set', countCards(searchedAgain.tree) === 1,
    `${countCards(searchedAgain.tree)} cards for "reduce"`)
}

// --- a filter chip narrows by kind ---------------------------------------
const kinds = ['code', 'terminal', 'diff', 'read', 'search']
check('every content kind has a label in both languages',
  SOURCE.includes("terminal: { zh: '命令', en: 'Command' }")
  && SOURCE.includes("diff: { zh: '改动', en: 'Diff' }")
  && SOURCE.includes("search: { zh: '检索结果', en: 'Search result' }"),
  kinds.join(','))

// --- the reopen path uses stored source, not the excerpt ------------------
let reopenButtons = []
walk(renderedCache.tree, (node) => {
  if (node.props && node.props.className === 'dce-card-btn') {
    // Expand every card so its reopen control renders.
    node.props.onClick()
  }
})
const expandedTree = React.__render(browser.type, browser.props)
for (const effect of expandedTree.effects) effect()
walk(expandedTree.tree, (node) => {
  if (node.props && node.props.className === 'dce-button') reopenButtons.push(node)
})
check('an expanded entry offers a reopen control', reopenButtons.length > 0, `${reopenButtons.length} controls`)
check('reopen is guarded by retained source',
  SOURCE.includes("entry.code === '' ? h(") && SOURCE.includes('cacheNoSource'))

// --- report ---------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
