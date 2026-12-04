// Real-markup scan coverage for EVERY card family.
//
// The previous version proved code fences and terminal cards. The client claims
// four more families (diff, read, search, bare <pre>) and those branches were
// never executed against renderer-shaped markup — exactly the blind spot that
// hid the injection `TypeError` for several rounds. This drives all six.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- minimal DOM with the accessors the client actually uses --------------
class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.nodeType = 1
    this.attributes = {}
    this.children = []
    this.parentElement = null
    this.ownText = ''
    this.isConnected = true
    this.className = ''
    this.style = {}
    this.dataset = new Proxy({}, {
      set: (target, key, value) => {
        target[key] = value
        this.setAttribute('data-' + String(key).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()), value)
        return true
      },
      get: (target, key) => target[key],
    })
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? null }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) }
  removeAttribute(name) { delete this.attributes[name] }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child }
  append(...nodes) { for (const node of nodes) this.appendChild(node) }
  insertAdjacentElement(position, node) {
    const parent = this.parentElement
    if (position === 'afterend') {
      if (parent === null) return node
      const index = parent.children.indexOf(this)
      parent.children.splice(index + 1, 0, node)
      node.parentElement = parent
      return node
    }
    if (position === 'beforebegin') {
      if (parent === null) return node
      const index = parent.children.indexOf(this)
      parent.children.splice(index, 0, node)
      node.parentElement = parent
      return node
    }
    if (position === 'afterbegin') {
      this.children.splice(0, 0, node)
      node.parentElement = this
      return node
    }
    this.appendChild(node)
    return node
  }
  insertBefore(child, before) {
    child.parentElement = this
    const index = before === null || before === undefined ? this.children.length : this.children.indexOf(before)
    this.children.splice(index < 0 ? this.children.length : index, 0, child)
    return child
  }
  remove() {
    if (this.parentElement !== null) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
      this.parentElement = null
    }
  }
  /** Attributes of the clone must be copied for selectors to find them. */
  cloneShallow() {
    const copy = new Node(this.tagName)
    copy.className = this.className
    copy.ownText = this.ownText
    for (const [name, value] of Object.entries(this.attributes)) copy.setAttribute(name, value)
    return copy
  }
  /** The real DOM aggregates descendant text; mirror that on write and read. */
  get textContent() {
    return this.children.length === 0
      ? (this.ownText === undefined ? '' : this.ownText)
      : this.collectText()
  }
  set textContent(value) {
    this.ownText = String(value)
    this.children = []
  }
  /** Deep copy, so the reader can strip plugin chrome from a throwaway tree. */
  cloneNode() {
    const copy = this.cloneShallow()
    for (const child of this.children) {
      const childCopy = child.cloneNode()
      childCopy.parentElement = copy
      copy.children.push(childCopy)
    }
    return copy
  }
    get firstElementChild() { return this.children.length > 0 ? this.children[0] : null }
  get lastElementChild() { return this.children.length > 0 ? this.children[this.children.length - 1] : null }
  get innerText() { return this.collectText() }
  collectText() {
    let out = this.ownText === undefined ? '' : String(this.ownText)
    for (const child of this.children) out += child.collectText()
    return out
  }
  getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 120, width: 200, height: 120 } }
  /** Recorded listeners, so a test can dispatch a real press. */
  listeners = {}
  addEventListener(type, handler) {
    if (!this.listeners[type]) this.listeners[type] = []
    this.listeners[type].push(handler)
  }
  removeEventListener(type, handler) {
    const list = this.listeners[type]
    if (list) this.listeners[type] = list.filter((entry) => entry !== handler)
  }
  /** Dispatch a click to the handlers the bundle attached. */
  click() {
    const event = { type: 'click', preventDefault() {}, stopPropagation() {}, target: this }
    for (const handler of this.listeners.click || []) handler(event)
  }
  all() { const out = [this]; for (const child of this.children) out.push(...child.all()); return out }
  matches(selector) { return matchSimple(this, selector) }
  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/)
    return this.all().slice(1).filter((node) => matchDescendant(node, parts))
  }
  querySelector(selector) {
    const found = this.querySelectorAll(selector)
    return found.length > 0 ? found[0] : null
  }
  closest(selector) {
    let node = this
    while (node !== null) {
      if (node.matches !== undefined && node.matches(selector)) return node
      node = node.parentElement
    }
    return null
  }
  contains(other) { return other === this || this.all().includes(other) }
}

function matchSimple(node, selector) {
  if (node === null || node === undefined || node.nodeType !== 1) return false
  let rest = selector
  while (rest.length > 0) {
    if (rest.startsWith('.')) {
      const name = rest.slice(1).split(/[[.#\s]/)[0]
      if (!String(node.className).split(/\s+/).includes(name)) return false
      rest = rest.slice(1 + name.length)
      continue
    }
    if (rest.startsWith('[')) {
      const close = rest.indexOf(']')
      const inner = rest.slice(1, close)
      const eq = inner.indexOf('=')
      if (eq < 0) {
        if (!node.hasAttribute(inner)) return false
      } else {
        const name = inner.slice(0, eq)
        const raw = inner.slice(eq + 1).replace(/^["']|["']$/g, '')
        if (node.getAttribute(name) !== raw) return false
      }
      rest = rest.slice(close + 1)
      continue
    }
    const tag = rest.split(/[[.#\s]/)[0]
    if (node.tagName !== tag.toUpperCase()) return false
    rest = rest.slice(tag.length)
  }
  return true
}

function matchDescendant(node, parts) {
  if (!matchSimple(node, parts[parts.length - 1])) return false
  let index = parts.length - 2
  let ancestor = node.parentElement
  while (index >= 0) {
    if (ancestor === null) return false
    if (matchSimple(ancestor, parts[index])) index -= 1
    ancestor = ancestor.parentElement
  }
  return true
}

const el = (tag, attrs, text) => {
  const node = new Node(tag)
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value)
  if (text !== undefined) node.textContent = text
  return node
}

/** The shared header both the code and read/diff banners use. */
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

// --- the six markup shapes ------------------------------------------------
function makeCodeBlock() {
  const card = el('div', { 'data-line-numbers': '' })
  const wrap = el('div', {})
  wrap.appendChild(makeBanner('js'))
  const content = el('div', { 'data-code-block-content': '' })
  const pre = el('pre', {})
  const code = el('code', {})
  for (const line of ['const a = 1', 'return a']) code.appendChild(el('span', { class: 'line' }, line))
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
  const status = el('div', {}, 'exit code 1')
  header.appendChild(prompt)
  header.appendChild(status)
  const output = el('div', {})
  output.appendChild(el('div', { class: 'line' }, '> build failed'))
  card.appendChild(header)
  card.appendChild(output)
  return card
}

function makeDiff() {
  const card = el('div', { 'data-diff': '' })
  card.appendChild(makeBanner('diff'))
  const body = el('div', {})
  body.appendChild(el('div', { class: 'line' }, '- old line'))
  body.appendChild(el('div', { class: 'line' }, '+ new line'))
  card.appendChild(body)
  return card
}

function makeRead() {
  const card = el('div', { 'data-read': '' })
  card.appendChild(makeBanner('python'))
  const body = el('div', {})
  for (const line of ['1  def f(x):', '2      return x']) body.appendChild(el('div', { class: 'line' }, line))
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

function makeOrphanPre() {
  const wrapper = el('div', {})
  const pre = el('pre', {})
  const code = el('code', {})
  code.textContent = 'orphan snippet long enough'
  pre.appendChild(code)
  wrapper.appendChild(pre)
  return wrapper
}

// --- evaluate the bundle -------------------------------------------------
const store = new Map()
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

// --- build the document with one card of every family --------------------
const root = new Node('div')
const cards = {
  code: makeCodeBlock(),
  terminal: makeTerminal(),
  diff: makeDiff(),
  read: makeRead(),
  search: makeSearch(),
  pre: makeOrphanPre(),
}
for (const node of Object.values(cards)) root.appendChild(node)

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
let mountFailure = null
try {
  overlay.component({})
} catch (error) {
  mountFailure = error
}
check('the overlay mounts against all six markup families', mountFailure === null,
  mountFailure === null ? '' : String(mountFailure.message))

/** Controls directly under one subtree. */
const ownControls = (node) => node.all().filter((child) => child !== node && child.hasAttribute('data-dce'))

// Each family must have received exactly one control.
check('the code fence received exactly one control', ownControls(cards.code).length === 1,
  `${ownControls(cards.code).length}`)
check('the terminal card received a control', ownControls(cards.terminal).length === 1,
  `${ownControls(cards.terminal).length}`)
check('the diff card received exactly one control', ownControls(cards.diff).length === 1,
  `${ownControls(cards.diff).length}`)
check('the read card received exactly one control', ownControls(cards.read).length === 1,
  `${ownControls(cards.read).length}`)
check('the search card received exactly one control', ownControls(cards.search).length === 1,
  `${ownControls(cards.search).length}`)
check('the bare pre received a control', ownControls(cards.pre).length === 1,
  `${ownControls(cards.pre).length}`)

// Where each control landed: banner families must be INSIDE the banner.
const inBanner = (card) => {
  const banner = card.querySelector('[data-code-block-banner]')
  return banner === null ? 0 : ownControls(banner).length
}
check('the diff control sits inside the shipped banner', inBanner(cards.diff) === 1, `${inBanner(cards.diff)}`)
check('the read control sits inside the shipped banner', inBanner(cards.read) === 1, `${inBanner(cards.read)}`)

// The terminal capsule must follow the shipped status text.
const terminalHeader = cards.terminal.children[0]
const headerChildren = terminalHeader.children
const capsuleIndex = headerChildren.findIndex((child) => child.hasAttribute('data-dce'))
check('the terminal capsule follows the shipped status text',
  capsuleIndex === headerChildren.length - 1, `index ${capsuleIndex} of ${headerChildren.length}`)

// A second scan must not duplicate anything.
let secondFailure = null
try {
  overlay.component({})
} catch (error) {
  secondFailure = error
}
check('a second scan does not throw', secondFailure === null,
  secondFailure === null ? '' : String(secondFailure.message))
const total = ownControls(root).length
check('a second scan does not duplicate controls', total === 6, `${total} controls for 6 cards (one per card; the banner carries only the explain word)`)

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
