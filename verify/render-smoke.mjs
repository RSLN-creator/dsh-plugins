// Renders every component this plugin registers, in a browser double.
//
// A missing helper or a scope mistake only surfaces when a component actually
// runs, so each registered entry is mounted for real and a throw is a failure.
// This is the test that found a `field`/`toggle` scope bug in the cache tab:
// static text assertions had passed while the tab was unusable.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- browser double -------------------------------------------------------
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
  requestAnimationFrame(callback) { callback(); return 0 },
  cancelAnimationFrame() {},
  setInterval() { return 0 },
  clearInterval() {},
  setTimeout() { return 0 },
  clearTimeout() {},
  innerWidth: 1440, innerHeight: 900,
  getSelection() { return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} } },
  fetch: async (url) => {
    // The settings picker's route list comes from the Host; give it a real
    // two-provider payload so the model select can be driven for real.
    if (String(url).indexOf('/models') >= 0) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          options: [
            { provider: 'alpha', providerName: 'Alpha', model: 'a1', modelName: 'A One' },
            { provider: 'alpha', providerName: 'Alpha', model: 'a2', modelName: 'A Two' },
            { provider: 'beta', providerName: 'Beta', model: 'b1', modelName: 'B One' },
          ],
        }),
      }
    }
    return { ok: false, status: 500, json: async () => ({}) }
  },
}

/**
 * A React double that keeps state per component instance.
 *
 * Each component owns a state bucket and a hook cursor, so mounting one can
 * never read another's state. Setters mutate the bucket, which makes "press
 * this control, then render again" behave like the real thing.
 */
function createReact() {
  const buckets = new Map()
  let current = null
  let cursor = 0

  const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })

  const begin = (component) => {
    if (!buckets.has(component)) buckets.set(component, new Map())
    current = component
    cursor = 0
  }

  return {
    createElement,
    memo: (value) => value,
    useState(initial) {
      const bucket = buckets.get(current)
      const index = cursor++
      if (!bucket.has(index)) bucket.set(index, typeof initial === 'function' ? initial() : initial)
      const setValue = (next) => {
        const previous = bucket.get(index)
        bucket.set(index, typeof next === 'function' ? next(previous) : next)
      }
      return [bucket.get(index), setValue]
    },
    useRef(initial) {
      // Persisted per instance, like the browser: a ref written by one
      // handler must survive the next render, or panel-driven actions (which
      // read panelRef.current) read null in this double while working live.
      const bucket = buckets.get(current)
      const index = cursor++
      if (!bucket.has(index)) bucket.set(index, { current: initial })
      return bucket.get(index)
    },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useEffect(fn) {
      if (typeof fn !== 'function') return
      // Run the effect but never its cleanup: in the browser these components
      // stay mounted, and an immediately-invoked cleanup nulls published
      // handlers (the recall entry point) before any later control is pressed.
      fn()
    },
    /** Mount one component with its own state bucket. */
    __mount(component, props) {
      begin(component)
      return component(props)
    },
    /** Run a handler inside a component's hook context. */
    __callAs(component, fn) {
      begin(component)
      return fn()
    },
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

// Seed a cache so the browser tab has rows to build.
const cacheMap = {}
for (let index = 0; index < 9; index += 1) {
  cacheMap[`code:${(index % 5) + 1}:k${index}`] = {
    text: `解释 ${index}`,
    at: Date.now() - index * 1000,
    lang: index % 2 === 0 ? 'zh' : 'en',
    kind: ['code', 'terminal', 'diff', 'read', 'search'][index % 5],
    level: (index % 5) + 1,
    language: ['js', 'python', 'ts', '', 'diff'][index % 5],
    chars: 10,
    excerpt: `const value${index} = compute()`,
    lines: 2,
    code: `const value${index} = compute()`,
  }
}
// A source past the Host's size limit: its reopen must disclose the cut.
// The text also exercises the thematic-break renderer (`---`).
cacheMap['code:3:k-trunc'] = {
  text: '## 整体作用\n\n这段代码声明了变量。\n\n---\n\n补充：变量在声明时未赋值。',
  at: Date.now() + 1000,
  lang: 'zh',
  kind: 'code',
  level: 3,
  language: 'js',
  chars: 20,
  excerpt: 'x'.repeat(60),
  lines: 2,
  code: 'x'.repeat(32_001),
}
store.set('dsh-code-explainer:cache:v1', JSON.stringify(cacheMap))

const registrations = []
const commands = []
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
      child.shortcuts = { register(entry) { commands.push(entry); return () => {} } }
    }
    callback(child)
  },
  effect(callback) { const cleanup = callback(); return typeof cleanup === 'function' ? cleanup : () => {} },
  slots: {
    inject(name, callback) { callback(); return () => {} },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
})

check('every entry registered', registrations.length === 5, registrations.length)
check('the recall command registered',
  commands.some((entry) => entry.id === 'code-explainer.recall'),
  commands.map((entry) => entry.id).join(',') || 'none')

/** Depth-first walk over a rendered tree. */
function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

// --- render every registered entry ---------------------------------------
for (const entry of registrations) {
  const label = `${entry.options.name}`
    + (entry.options.id === undefined ? '' : `#${entry.options.id}`)
    + (entry.options.key === undefined ? '' : `#${entry.options.key}`)
  let failure = null
  try {
    React.__mount(entry.component, {})
  } catch (error) {
    failure = error
  }
  check(`renders without throwing: ${label}`, failure === null,
    failure === null ? '' : String(failure.message))
}

// --- settings page, cache tab, cache browser ----------------------------
const page = registrations.find((entry) => entry.options.name === 'settings.section')
let pageTree = null
let pageFailure = null
// The cache browser component and props, found by the block below and reused
// by the panel-interaction section further down.
let browserType = null
let browserProps = null
let browserTree = null
try {
  pageTree = React.__mount(page.component, {})
} catch (error) {
  pageFailure = error
}
check('the settings page renders', pageFailure === null,
  pageFailure === null ? '' : String(pageFailure.message))

// --- the model picker: grouped options, and a choice that sticks ----------
// The picker once wrote the parsed route OBJECT into the select's state while
// the select binds the `provider::model` STRING: no option ever matched and
// the dropdown read "follow the session" no matter what was chosen.
if (pageTree !== null) {
  for (let step = 0; step < 10; step += 1) await Promise.resolve()
  const freshPage = React.__mount(page.component, {})
  let modelSelect = null
  let optgroups = 0
  walk(freshPage, (node) => {
    if (node.type === 'select' && node.props && node.props['aria-label'] === '使用模型') modelSelect = node
    if (node.type === 'optgroup') optgroups += 1
  })
  check('the model picker groups its options by provider', optgroups >= 2, `${optgroups} groups`)

  let chooseFailure = null
  if (modelSelect !== null) {
    try {
      React.__callAs(page.component, () => modelSelect.props.onChange({ target: { value: 'alpha::a2' } }))
    } catch (error) {
      chooseFailure = error
    }
  }
  const afterChoice = chooseFailure === null ? React.__mount(page.component, {}) : null
  let echoed = null
  if (afterChoice !== null) {
    walk(afterChoice, (node) => {
      if (node.type === 'select' && node.props && node.props['aria-label'] === '使用模型') echoed = node
    })
  }
  check('a chosen model stays chosen in the picker',
    chooseFailure === null && echoed !== null && echoed.props.value === 'alpha::a2',
    chooseFailure === null ? `value=${echoed === null ? 'gone' : echoed.props.value}` : String(chooseFailure.message))
  let storedRoute = null
  try {
    storedRoute = JSON.parse(store.get('dsh-code-explainer:v1') || '{}').route ?? null
  } catch {
    storedRoute = null
  }
  check('the choice is stored as a route object, not a string',
    storedRoute !== null && typeof storedRoute === 'object'
      && storedRoute.provider === 'alpha' && storedRoute.model === 'a2',
    JSON.stringify(storedRoute))
}

if (pageTree !== null) {
  let cacheTab = null
  walk(pageTree, (node) => {
    if (node.type === 'button' && node.props && node.props.role === 'tab'
      && JSON.stringify(node.children).includes('缓存')) cacheTab = node
  })
  check('the cache tab exists on the page', cacheTab !== null)
  if (cacheTab !== null) cacheTab.props.onClick()

  let readingTab = null
  walk(pageTree, (node) => {
    if (node.type === 'button' && node.props && node.props.role === 'tab'
      && JSON.stringify(node.children).includes('阅读')) readingTab = node
  })
  check('the reading tab exists beside the others', readingTab !== null)
  if (readingTab !== null) readingTab.props.onClick()
  const readingTree = React.__mount(page.component, {})
  let readingShown = false
  let readingChips = 0
  walk(readingTree, (node) => {
    if (node.props && typeof node.props.className === 'string' && node.props.className.includes('dce-card-title')
      && JSON.stringify(node.children).includes('阅读与悬浮窗')) readingShown = true
    if (node.type === 'button' && node.props && node.props.className === 'dce-filter') readingChips += 1
  })
  check('the reading tab renders its controls', readingShown && readingChips >= 6,
    `title=${readingShown}, chips=${readingChips}`)
  // Back to the cache tab: the block below exercises the cache browser.
  if (cacheTab !== null) cacheTab.props.onClick()

  let afterTab = null
  let tabFailure = null
  try {
    afterTab = React.__mount(page.component, {})
  } catch (error) {
    tabFailure = error
  }
  check('the page re-renders after switching tabs', tabFailure === null,
    tabFailure === null ? '' : String(tabFailure.message))

  if (afterTab !== null) {
    walk(afterTab, (node) => {
      if (typeof node.type === 'function' && node.props !== undefined && node.props !== null
        && Object.prototype.hasOwnProperty.call(node.props, 'usageText')
        && Object.prototype.hasOwnProperty.call(node.props, 'setState')) {
        browserType = node.type
        browserProps = node.props
      }
    })
  }
  check('the cache browser is mounted by the tab', browserType !== null)

  let browserFailure = null
  if (browserType !== null) {
    try {
      browserTree = React.__mount(browserType, browserProps)
    } catch (error) {
      browserFailure = error
    }
  }
  check('the cache browser renders', browserFailure === null,
    browserFailure === null ? '' : String(browserFailure.message))

  if (browserTree !== null) {
    const chips = []
    walk(browserTree, (node) => {
      if (node.props && node.props.className === 'dce-filter') chips.push(node)
    })
    check('filter chips render', chips.length > 0, `${chips.length} chips`)
    let chipFailure = null
    for (const chip of chips) {
      try {
        React.__callAs(browserType, () => chip.props.onClick())
      } catch (error) {
        chipFailure = error
      }
    }
    check('every filter chip is safe to press', chipFailure === null,
      chipFailure === null ? '' : String(chipFailure.message))

    const cards = []
    walk(browserTree, (node) => {
      if (node.props && node.props.className === 'dce-card-btn') cards.push(node)
    })
    check('cache cards render', cards.length > 0, `${cards.length} cards`)
    let cardFailure = null
    for (const card of cards) {
      try {
        React.__callAs(browserType, () => card.props.onClick())
      } catch (error) {
        cardFailure = error
      }
    }
    check('every cache card is safe to expand', cardFailure === null,
      cardFailure === null ? '' : String(cardFailure.message))

    let search = null
    walk(browserTree, (node) => {
      if (node.type === 'input' && node.props && node.props.type === 'search') search = node
    })
    check('the search field renders', search !== null)
    let searchFailure = null
    if (search !== null) {
      try {
        React.__callAs(browserType, () => search.props.onChange({ target: { value: 'value3' } }))
      } catch (error) {
        searchFailure = error
      }
    }
    check('the search field accepts input', searchFailure === null,
      searchFailure === null ? '' : String(searchFailure.message))

    const pagerButtons = []
    walk(browserTree, (node) => {
      if (node.props && node.props.className === 'dce-pager-btn') pagerButtons.push(node)
    })
    let pagerFailure = null
    for (const button of pagerButtons) {
      try {
        React.__callAs(browserType, () => button.props.onClick())
      } catch (error) {
        pagerFailure = error
      }
    }
    check('the pager renders and is safe to press', pagerButtons.length === 2 && pagerFailure === null,
      `${pagerButtons.length} controls`)
  }
}

// --- the reader panel: disclosure, presets, and the conditional hint -------
// Driven through the cache browser's real "reopen" button — the one path this
// double can press without a DOM — which hands the stored answer to the
// overlay's recall handler and opens the panel for it.
const overlayEntry = registrations.find((entry) => entry.options.name === 'shell.overlay')
if (overlayEntry !== undefined && overlayEntry !== null && browserType !== null) {
  const overlayComponent = overlayEntry.component
  const renderOverlay = () => React.__mount(overlayComponent, {})

  // The search test above leaves a query behind, the filter-chip loop leaves
  // a kind/level/language filter on, and the pager loop leaves the browser on
  // the last page; all three keep the newest (truncated) entry off screen.
  // Reset through the real controls, from a FRESH render — an older tree's
  // handlers close over stale query, filter and page values.
  const pagedTree = React.__mount(browserType, browserProps)
  walk(pagedTree, (node) => {
    if (node.type === 'button' && node.props && node.props.className === 'dce-search-clear') {
      React.__callAs(browserType, () => node.props.onClick())
    }
    if (node.type === 'button' && node.props && node.props.className === 'dce-filter'
      && JSON.stringify(node.children) === JSON.stringify(['全部'])) {
      React.__callAs(browserType, () => node.props.onClick())
    }
    if (node.type === 'button' && node.props && node.props.className === 'dce-pager-btn'
      && node.props['aria-label'] === '上一页') {
      React.__callAs(browserType, () => node.props.onClick())
    }
  })

  let firstCard = null
  const pageOne = React.__mount(browserType, browserProps)
  walk(pageOne, (node) => {
    if (firstCard === null && node.props && node.props.className === 'dce-card-btn') firstCard = node
  })
  let reopenFailure = null
  let reopened = false
  if (firstCard !== null) {
    try {
      React.__callAs(browserType, () => firstCard.props.onClick())
      const expandedTree = React.__mount(browserType, browserProps)
      walk(expandedTree, (node) => {
        if (node.type === 'button' && node.props && node.props.className === 'dce-button'
          && JSON.stringify(node.children).includes('重新打开')) {
          React.__callAs(browserType, () => node.props.onClick())
          reopened = true
        }
      })
    } catch (error) {
      reopenFailure = error
    }
  }
  check('a cache entry can be reopened through the real button',
    reopened && reopenFailure === null,
    reopenFailure === null ? '' : String(reopenFailure.message))

  if (reopened) {
    const panelTree = renderOverlay()
    let truncNote = null
    let presets = null
    let hint = null
    let hrNode = null
    walk(panelTree, (node) => {
      if (node.props && node.props.className === 'dce-trunc dce-note-warn') truncNote = node
      if (node.props && node.props.className === 'dce-followups') presets = node
      if (node.props && node.props.className === 'dce-hint') hint = node
      if (node.type === 'hr' && node.props && node.props.className === 'dce-hr') hrNode = node
    })
    check('a thematic break renders as a rule, not glued prose', hrNode !== null,
      hrNode === null ? 'no <hr> rendered' : '<hr> rendered')
    check('a truncated source discloses the cut in the panel',
      truncNote !== null && JSON.stringify(truncNote.children).includes('32 000'),
      truncNote === null ? 'no notice rendered' : 'notice rendered')
    const presetButtons = presets === null ? []
      : presets.children.filter((child) => child !== null && typeof child === 'object' && child.type === 'button')
    check('follow-up presets appear on a settled answer',
      presetButtons.length === 3, `${presetButtons.length} presets`)
    check('the shortcut hint yields its row once an answer settles', hint === null,
      hint === null ? '' : 'hint still rendered')

    let askFailure = null
    if (presetButtons.length > 0) {
      try {
        React.__callAs(overlayComponent, () => presetButtons[0].props.onClick())
      } catch (error) {
        askFailure = error
      }
    }
    let askedLine = null
    let hintWhileStreaming = null
    if (askFailure === null) {
      const askedTree = renderOverlay()
      walk(askedTree, (node) => {
        if (node.props && node.props.className === 'dce-asked') askedLine = node
        if (node.props && node.props.className === 'dce-hint') hintWhileStreaming = node
      })
    }
    check('pressing a preset asks that question',
      askFailure === null && askedLine !== null && JSON.stringify(askedLine.children).includes('展开讲讲'),
      askFailure === null ? '' : String(askFailure.message))
    check('the shortcut hint returns while a follow-up streams', hintWhileStreaming !== null)

    // The pin control freezes the panel at its screen position.
    let pinButton = null
    walk(panelTree, (node) => {
      if (node.type === 'button' && node.props && node.props.title === '固定位置（不再跟随代码滚动）') pinButton = node
    })
    let pinFailure = null
    if (pinButton !== null) {
      try {
        React.__callAs(overlayComponent, () => pinButton.props.onClick())
      } catch (error) {
        pinFailure = error
      }
    }
    const pinnedTree = pinFailure === null ? renderOverlay() : null
    let unpinShown = false
    let pinnedPos = null
    if (pinnedTree !== null) {
      walk(pinnedTree, (node) => {
        if (node.type === 'button' && node.props && node.props.title === '取消固定，恢复跟随代码') unpinShown = true
        if (node.props && node.props.className === 'dce-panel' && node.props.style
          && node.props.style.left !== undefined) pinnedPos = node.props.style
      })
      try {
        pinnedPos = JSON.parse(store.get('dsh-code-explainer:v1') || '{}').pinPos ?? pinnedPos
      } catch {
        /* store assertions below use unpinShown as the primary signal */
      }
    }
    check('pinning freezes the panel and offers unpin',
      pinFailure === null && unpinShown && pinnedPos !== null,
      pinFailure === null ? '' : String(pinFailure.message))

    // The spacing control lives in the controls popover: open the capsule
    // first, then cycle the spacing from the popover's real button.
    let capsuleButton = null
    if (pinnedTree !== null) {
      walk(pinnedTree, (node) => {
        if (node.type === 'button' && node.props && node.props.className === 'dce-pill') capsuleButton = node
      })
    }
    let spacingButton = null
    let spacingFailure = null
    if (capsuleButton !== null) {
      try {
        React.__callAs(overlayComponent, () => capsuleButton.props.onClick())
        const poppedTree = renderOverlay()
        walk(poppedTree, (node) => {
          if (node.type === 'button' && node.props && node.props.className === 'dce-level'
            && JSON.stringify(node.children).includes('行距')) spacingButton = node
        })
        if (spacingButton !== null) {
          React.__callAs(overlayComponent, () => spacingButton.props.onClick())
        }
      } catch (error) {
        spacingFailure = error
      }
    }
    let storedLeading = null
    try {
      storedLeading = JSON.parse(store.get('dsh-code-explainer:v1') || '{}').leading ?? null
    } catch {
      storedLeading = null
    }
    check('the capsule opens the controls and spacing cycles + persists',
      spacingFailure === null && spacingButton !== null && storedLeading === 'loose',
      spacingFailure !== null ? String(spacingFailure.message) : `button=${spacingButton !== null}, leading=${storedLeading}`)
  }
}

// --- report ---------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
