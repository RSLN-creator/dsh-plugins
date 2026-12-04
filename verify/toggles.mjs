// Proves the entry-point toggles actually turn entry points off.
//
// Both switches wrote a preference, and the settings UI read it back, but the
// scanner never consulted either one — so flipping a switch changed nothing at
// all. This drives the real scanner with the preference set and asserts that the
// corresponding family receives no control.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

/** Load the DOM classes out of the family test so there is one definition. */
const families = await readFile(new URL('./scan-families.mjs', import.meta.url), 'utf8')
const classStart = families.indexOf('class Node {')
const classEnd = families.indexOf('function matchSimple(')
if (classStart < 0 || classEnd < 0) throw new Error('Node class not found')
const matchEnd = families.indexOf('const el = (tag, attrs, text) => {')
const factory = new Function(
  `${families.slice(classStart, classEnd)}${families.slice(classEnd, matchEnd)}; return { Node }`,
)
const { Node } = factory()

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

/**
 * Run the scanner with a given preference set.
 * @param prefs - durable preferences written before mounting.
 * @returns counts of controls on each family.
 */
function runWith(prefs) {
  const store = new Map()
  store.set('dsh-code-explainer:v1', JSON.stringify(prefs))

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
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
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
  const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver', 'Node', SOURCE)
  class MO { observe() {} disconnect() {} takeRecords() { return [] } }
  evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, () => 0, () => {}, () => 0, () => {}, MO, Node)

  const plugin = windowStub.__definition.factory(requireStub)

  const root = new Node('div')
  const code = makeCodeBlock()
  const terminal = makeTerminal()
  root.appendChild(code)
  root.appendChild(terminal)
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

  const count = (node) => node.all().filter((child) => child !== node && child.hasAttribute('data-dce')).length
  return { code: count(code), terminal: count(terminal) }
}

// --- defaults: both on ---------------------------------------------------
const bothOn = runWith({})
check('by default the code family gets exactly one control', bothOn.code === 1, `${bothOn.code}`)
check('by default the terminal family gets a control', bothOn.terminal === 1, `${bothOn.terminal}`)

// --- code entry points off ----------------------------------------------
const codeOff = runWith({ inlineControls: false })
check('turning code entry points off removes them', codeOff.code === 0, `${codeOff.code} controls`)
check('turning code entry points off leaves terminal alone',
  codeOff.terminal === 1, `${codeOff.terminal}`)

// --- terminal entry points off ------------------------------------------
const terminalOff = runWith({ terminalControls: false })
check('turning terminal entry points off removes them', terminalOff.terminal === 0,
  `${terminalOff.terminal} controls`)
check('turning terminal entry points off leaves code alone', terminalOff.code === 1, `${terminalOff.code}`)

// --- both off ------------------------------------------------------------
const bothOff = runWith({ inlineControls: false, terminalControls: false })
check('turning both off leaves no entry points at all',
  bothOff.code === 0 && bothOff.terminal === 0,
  `code=${bothOff.code} terminal=${bothOff.terminal}`)

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
