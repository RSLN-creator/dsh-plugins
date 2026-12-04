// Drives a real click all the way to the outgoing request.
//
// Every previous test either inspected source text or rendered components. None
// followed the actual user action — press the injected button, and observe the
// HTTP request that leaves the page. That path spans the injector, the toggle
// handler, panel state, the request builder and the cache; a break anywhere in
// it means pressing the button does nothing.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- reuse the DOM double from the family test --------------------------
const families = await readFile(new URL('./scan-families.mjs', import.meta.url), 'utf8')
const classStart = families.indexOf('class Node {')
const classEnd = families.indexOf('function matchSimple(')
const matchEnd = families.indexOf('const el = (tag, attrs, text) => {')
const { Node } = new Function(
  `${families.slice(classStart, classEnd)}${families.slice(classEnd, matchEnd)}; return { Node }`,
)()

const el = (tag, attrs, text) => {
  const node = new Node(tag)
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value)
  if (text !== undefined) node.textContent = text
  return node
}

// A code block shaped like the shipped renderer, with a clickable action row.
function makeCodeBlock() {
  const card = el('div', { 'data-line-numbers': '' })
  const wrap = el('div', {})
  const banner = el('div', { 'data-code-block-banner': '' })
  const heading = el('div', {})
  heading.appendChild(el('span', {}, 'js'))
  const actions = el('div', {})
  actions.appendChild(el('button', {}, 'Copy'))
  banner.appendChild(heading)
  banner.appendChild(actions)
  wrap.appendChild(banner)
  const content = el('div', { 'data-code-block-content': '' })
  const pre = el('pre', {})
  const code = el('code', {})
  code.appendChild(el('span', { class: 'line' }, 'const total = items.length'))
  code.appendChild(el('span', { class: 'line' }, 'return total'))
  pre.appendChild(code)
  content.appendChild(pre)
  card.appendChild(wrap)
  card.appendChild(content)
  return card
}

// --- capture the outgoing request ---------------------------------------
const store = new Map()
const requests = []
const documentStub = {
  createElement: (tag) => new Node(tag),
  createElementNS: (_ns, tag) => new Node(tag),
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
  fetch(url, options) {
    requests.push({ url: String(url), options: options || {} })
    // A stream that immediately closes: the test only cares that it was asked.
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({}),
      body: {
        getReader() {
          let done = false
          return {
            read: async () => {
              if (done) return { done: true, value: undefined }
              done = true
              return { done: false, value: new TextEncoder().encode('data: {"type":"done"}\n\n') }
            },
          }
        },
      },
    })
  },
}

const React = {
  createElement: (t, p, ...c) => ({ type: t, props: p || {}, children: c.flat() }),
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
const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver', 'Node', 'TextEncoder', SOURCE)
class MO { observe() {} disconnect() {} takeRecords() { return [] } }
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, () => 0, () => {}, () => 0, () => {}, MO, Node, TextEncoder)

const plugin = windowStub.__definition.factory(requireStub)

const root = new Node('div')
const block = makeCodeBlock()
root.appendChild(block)
documentStub.querySelectorAll = (selector) => root.querySelectorAll(selector)
documentStub.querySelector = (selector) => root.querySelector(selector)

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

const overlay = registrations.find((r) => r.options.name === 'shell.overlay')
overlay.component({})

// --- find the injected control ------------------------------------------
const controls = root.querySelectorAll('[data-dce]')
check('the injected control exists', controls.length > 0, `${controls.length} controls`)

const button = controls.find((node) => node.tagName === 'BUTTON')
check('the control is a button', button !== undefined)

// --- press it ------------------------------------------------------------
// The injector attaches a click handler; the double records listeners.
let clickFailure = null
try {
  if (button !== undefined && typeof button.click === 'function') button.click()
  else if (button !== undefined && Array.isArray(button.listeners?.click)) {
    for (const handler of button.listeners.click) handler({ preventDefault() {}, stopPropagation() {} })
  }
} catch (error) {
  clickFailure = error
}
check('pressing the control does not throw', clickFailure === null,
  clickFailure === null ? '' : String(clickFailure.message))

check('pressing the control issues an explanation request',
  requests.some((entry) => entry.url.includes('/dsh-code-explainer/explain')),
  requests.map((entry) => entry.url).join(', ') || 'no requests')

// --- the request must carry what the Host needs -------------------------
const explain = requests.find((entry) => entry.url.includes('/explain'))
let payload = null
try {
  payload = explain === undefined ? null : JSON.parse(explain.options.body)
} catch {
  payload = null
}
check('the request body parses', payload !== null,
  payload === null ? 'unparsable body' : 'ok')
check('the request carries the block source',
  payload !== null && typeof payload.code === 'string' && payload.code.includes('items.length'),
  payload === null ? '' : String(payload.code).slice(0, 60))
check('the request carries a grade', payload !== null && typeof payload.level === 'number',
  payload === null ? '' : String(payload.level))
check('the request carries the content kind', payload !== null && payload.kind === 'code',
  payload === null ? '' : String(payload.kind))
check('the request is same-origin and credentialed',
  explain !== undefined && explain.options.credentials === 'same-origin',
  explain === undefined ? '' : String(explain.options.credentials))
check('the request is a POST with JSON',
  explain !== undefined && explain.options.method === 'POST'
  && String(explain.options.headers?.['content-type'] || '').includes('json'),
  explain === undefined ? '' : String(explain.options.method))

// --- a second report -----------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
