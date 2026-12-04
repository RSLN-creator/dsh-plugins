// Every card family must produce a request with its OWN kind.
//
// Pressing the button is only half the promise: a diff must not be sent as plain
// code, and a terminal card must not be sent as source. This presses each family
// separately and checks the `kind` that reaches the Host.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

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

function makeBanner(lang) {
  const banner = el('div', { 'data-code-block-banner': '' })
  const heading = el('div', {})
  heading.appendChild(el('span', {}, lang))
  const actions = el('div', {})
  actions.appendChild(el('button', {}, 'Copy'))
  banner.appendChild(heading)
  banner.appendChild(actions)
  return banner
}

function makeCodeBlock() {
  const card = el('div', { 'data-line-numbers': '' })
  const wrap = el('div', {})
  wrap.appendChild(makeBanner('js'))
  const content = el('div', { 'data-code-block-content': '' })
  const pre = el('pre', {})
  const code = el('code', {})
  code.appendChild(el('span', { class: 'line' }, 'const a = 1'))
  pre.appendChild(code)
  content.appendChild(pre)
  card.appendChild(wrap)
  card.appendChild(content)
  return card
}

function makeTerminal() {
  const card = el('div', { 'data-terminal': '' })
  const header = el('div', {})
  const prompt = el('div', {})
  prompt.appendChild(el('div', {}, '$ npm run build'))
  header.appendChild(prompt)
  header.appendChild(el('div', {}, 'exit code 1'))
  const output = el('div', {})
  output.appendChild(el('div', { class: 'line' }, '> failed'))
  card.appendChild(header)
  card.appendChild(output)
  return card
}

function makeDiff() {
  const card = el('div', { 'data-diff': '' })
  card.appendChild(makeBanner('diff'))
  const body = el('div', {})
  body.appendChild(el('div', { class: 'line' }, '- old'))
  body.appendChild(el('div', { class: 'line' }, '+ new'))
  card.appendChild(body)
  return card
}

function makeRead() {
  const card = el('div', { 'data-read': '' })
  card.appendChild(makeBanner('python'))
  const body = el('div', {})
  body.appendChild(el('div', { class: 'line' }, '1  def f(x):'))
  card.appendChild(body)
  return card
}

function makeSearch() {
  const card = el('div', { 'data-search': 'matches' })
  const header = el('div', {})
  header.appendChild(el('span', {}, '3 matches'))
  const body = el('div', {})
  body.appendChild(el('div', {}, 'src/a.js:12: TODO'))
  card.appendChild(header)
  card.appendChild(body)
  return card
}

/**
 * Press the control inside one family and report the kind that was requested.
 * @param build - builds the card to place in the document.
 * @returns the request payload, or null when nothing was sent.
 */
function pressIn(build) {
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
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
        body: {
          getReader() {
            let done = false
            return { read: async () => (done ? { done: true } : (done = true, { done: false, value: new TextEncoder().encode('data: {"type":"done"}\n\n') })) }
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
  const card = build()
  root.appendChild(card)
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
  registrations.find((r) => r.options.name === 'shell.overlay').component({})

  const control = root.querySelectorAll('[data-dce]').find((node) => node.tagName === 'BUTTON')
  if (control === undefined) return null
  control.click()

  const explain = requests.find((entry) => entry.url.includes('/explain'))
  if (explain === undefined) return null
  try {
    return JSON.parse(explain.options.body)
  } catch {
    return null
  }
}

const expectations = [
  { family: 'code', build: makeCodeBlock, kind: 'code' },
  { family: 'terminal', build: makeTerminal, kind: 'terminal' },
  { family: 'diff', build: makeDiff, kind: 'diff' },
  { family: 'read', build: makeRead, kind: 'read' },
  { family: 'search', build: makeSearch, kind: 'search' },
]

for (const entry of expectations) {
  const payload = pressIn(entry.build)
  check(`${entry.family}: pressing sends a request`, payload !== null,
    payload === null ? 'no request' : 'ok')
  check(`${entry.family}: the request carries kind="${entry.kind}"`,
    payload !== null && payload.kind === entry.kind,
    payload === null ? '' : String(payload.kind))
  check(`${entry.family}: the request carries content`,
    payload !== null && typeof payload.code === 'string' && payload.code.length > 0,
    payload === null ? '' : String(payload.code).replace(/\s+/g, ' ').slice(0, 50))
}

// --- the payload must contain content, not chrome -----------------------
// Re-press each family and inspect what the model would actually read.
const chromeTokens = ['Copy', '解释', '▾', '▴', 'Copy', 'exit code']
for (const entry of expectations) {
  const payload = pressIn(entry.build)
  const text = payload === null ? '' : String(payload.code)
  const found = chromeTokens.filter((token) => text.includes(token))
  check(`${entry.family}: the payload carries no interface chrome`,
    found.length === 0,
    found.length === 0 ? 'clean' : 'leaked: ' + found.join(', '))
}

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
