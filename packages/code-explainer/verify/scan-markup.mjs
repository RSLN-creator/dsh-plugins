// Drives the block-scanning logic against REAL renderer markup.
//
// Every previous test used a hand-written element stub whose querySelector
// always returned null, so the scanning code (collectTargets, blockOf,
// extractCodeText, bannerHostOf) never actually ran. This builds a small DOM
// that supports exactly the selectors the client uses, then feeds it the markup
// shapes taken from the installed renderer.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- minimal DOM ----------------------------------------------------------
class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.nodeType = 1
    this.attributes = {}
    this.children = []
    this.parentElement = null
    this.textContent = ''
    this.isConnected = true
    this.className = ''
    this.style = {}
    // The bundle sets `dataset.plugin`; the real DOM maps that onto data-plugin.
    // A plain object keeps the property, and setAttribute keeps the attribute so
    // selectors like [data-plugin] still match.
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
  remove() { if (this.parentElement !== null) this.parentElement.children = this.parentElement.children.filter((c) => c !== this) }
  get firstElementChild() { return this.children.length > 0 ? this.children[0] : null }
  get lastElementChild() { return this.children.length > 0 ? this.children[this.children.length - 1] : null }
    get innerText() { return this.collectText() }
  /** Text of this node and its descendants, leaf text included. */
  collectText() {
    let out = typeof this.textContent === 'string' ? this.textContent : ''
    for (const child of this.children) out += child.collectText()
    return out
  }
  getBoundingClientRect() { return { top: 0, left: 0, right: 200, bottom: 120, width: 200, height: 120 } }
  addEventListener() {}
  removeEventListener() {}

  /** Collect this node and every descendant. */
  all() {
    const out = [this]
    for (const child of this.children) out.push(...child.all())
    return out
  }
  matches(selector) { return matchSimple(this, selector) }
  /** Support only the compound selectors this client actually uses. */
  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/)
    return this.all().slice(1).filter((node) => matchDescendant(node, parts, this))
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
  contains(other) {
    return other === this || this.all().includes(other)
  }
}

/** Match one simple selector: tag, [attr], [attr="v"], .class. */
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

/** Match `a b` where the final part applies to node and earlier parts are ancestors. */
function matchDescendant(node, parts, root) {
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

/** Build a numbered Markdown code block, matching the shipped renderer. */
function makeCodeBlock(lang, lines) {
  const card = new Node('div')
  card.className = 'md-code-block'
  card.setAttribute('data-line-numbers', '')

  const bannerWrap = new Node('div')
  const banner = new Node('div')
  banner.setAttribute('data-code-block-banner', '')
  const heading = new Node('div')
  const langSpan = new Node('span')
  langSpan.textContent = lang
  heading.appendChild(langSpan)
  const actions = new Node('div')
  const copyButton = new Node('button')
  copyButton.textContent = 'Copy'
  actions.appendChild(copyButton)
  banner.appendChild(heading)
  banner.appendChild(actions)
  bannerWrap.appendChild(banner)

  const content = new Node('div')
  content.setAttribute('data-code-block-content', '')
  const pre = new Node('pre')
  const code = new Node('code')
  for (const line of lines) {
    const span = new Node('span')
    span.className = 'line'
    span.textContent = line
    code.appendChild(span)
  }
  pre.appendChild(code)
  content.appendChild(pre)

  card.appendChild(bannerWrap)
  card.appendChild(content)
  return card
}

/** Build a terminal card, matching TerminalBlock. */
function makeTerminalBlock(commandLines, outputLines) {
  const card = new Node('div')
  card.setAttribute('data-terminal', '')
  const header = new Node('div')
  const prompt = new Node('div')
  for (const line of commandLines) {
    const promptLine = new Node('div')
    promptLine.textContent = '$ ' + line
    prompt.appendChild(promptLine)
  }
  const status = new Node('div')
  status.textContent = 'exit code 1'
  const copyButton = new Node('button')
  copyButton.textContent = 'Copy'
  header.appendChild(prompt)
  header.appendChild(status)
  header.appendChild(copyButton)

  const output = new Node('div')
  for (const line of outputLines) {
    const lineNode = new Node('div')
    lineNode.className = 'line'
    lineNode.textContent = line
    output.appendChild(lineNode)
  }
  card.appendChild(header)
  card.appendChild(output)
  return card
}

// --- evaluate the bundle with this DOM ------------------------------------
const elements = []
const documentStub = {
  createElement(tag) { const node = new Node(tag); elements.push(node); return node },
  createElementNS(_ns, tag) { const node = new Node(tag); elements.push(node); return node },
  head: { appendChild() {} },
  body: { appendChild() {} },
  querySelector() { return null },
  querySelectorAll() { return [] },
  addEventListener() {},
  removeEventListener() {},
}

const store = new Map()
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

const evaluator = new Function('window', 'document', 'navigator', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'MutationObserver', 'Element', 'Node', SOURCE)
class MO { observe() {} disconnect() {} takeRecords() { return [] } }
evaluator(windowStub, documentStub, { language: 'zh-CN' }, console, () => 0, () => {}, () => 0, () => {}, MO, Node, Node)

const plugin = windowStub.__definition.factory(requireStub)

// Point the document at the real markup BEFORE mounting, so the scan finds it.
const root = new Node('div')
const codeBlock = makeCodeBlock('js', ['const total = items.length', 'return total'])
const terminalBlock = makeTerminalBlock(['npm run build'], ['> build failed'])
root.appendChild(codeBlock)
root.appendChild(terminalBlock)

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

// Mounting the overlay runs the injector against the real markup.
const overlay = registrations.find((r) => r.options.name === 'shell.overlay')
let mountFailure = null
try {
  overlay.component({})
} catch (error) {
  mountFailure = error
}
check('the overlay mounts against real renderer markup', mountFailure === null,
  mountFailure === null ? '' : String(mountFailure.message))

// --- the controls must now be inside the shipped header rows -------------
const injected = root.querySelectorAll('[data-dce]')
check('the scan injected controls into the real markup', injected.length > 0,
  `${injected.length} injected`)

const codeBanner = codeBlock.querySelector('[data-code-block-banner]')
const bannerButtons = codeBanner === null ? [] : codeBanner.querySelectorAll('[data-dce]')
check('a control landed INSIDE the code banner, not beside the block',
  bannerButtons.length > 0, `${bannerButtons.length} in banner`)

const terminalHeader = terminalBlock.children[0]
const headerControls = terminalHeader.querySelectorAll('[data-dce]')
check('a control landed in the terminal header', headerControls.length > 0,
  `${headerControls.length} in header`)

// The capsule must follow the shipped status text, i.e. be appended rather than
// prepended: its position among the header's children matters.
const children = terminalHeader.children
const controlIndex = children.findIndex((child) => child.hasAttribute('data-dce'))
check('the terminal capsule is appended after the shipped status',
  controlIndex > 0 && controlIndex === children.length - 1,
  `index ${controlIndex} of ${children.length}`)

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
