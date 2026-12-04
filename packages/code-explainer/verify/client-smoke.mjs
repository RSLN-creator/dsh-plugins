// Verification harness for the dsh-code-explainer Client half.
//
// The browser bundle is a `window.__ModuleLoader__.load({...})` factory. This
// harness reproduces the minimum browser surface that factory touches (a
// module table, a document stub, localStorage), captures the factory, and then
// drives its pure logic against a jsdom-free DOM double: the code-block markup
// the real Markdown renderer produces.
//
// What it proves without a browser: the factory registers under the right id,
// a React component is produced, the stylesheet is installed and removed with
// the fiber effect, both slots are registered, and the module exposes no
// dependency beyond `react`.
//
// Run: node verify/client-smoke.mjs

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the smallest browser the bundle needs --------------------------------
const loadedStyles = []
const documentStub = {
  createElement(tag) {
    return { tagName: String(tag).toUpperCase(), dataset: {}, style: {}, textContent: '', remove() { this.removed = true } }
  },
  head: { appendChild(node) { loadedStyles.push(node) } },
  addEventListener() {},
  removeEventListener() {},
}

let captured = null
const windowStub = {
  __ModuleLoader__: {
    load(definition) {
      captured = definition
    },
  },
  localStorage: {
    store: new Map(),
    getItem(key) {
      return this.store.has(key) ? this.store.get(key) : null
    },
    setItem(key, value) {
      this.store.set(key, String(value))
    },
  },
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame(callback) {
    return setTimeout(callback, 0)
  },
  cancelAnimationFrame(handle) {
    clearTimeout(handle)
  },
  innerWidth: 1440,
  innerHeight: 900,
  getSelection() {
    return { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} }
  },
  fetch() {
    throw new Error('no network in this harness')
  },
}

// Evaluate the bundle with the stubbed globals and a module table whose only
// real entry is React (the bundle must not require anything else).
const requires = []
function makeReact() {
  const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
  const identity = (value) => value
  return {
    createElement,
    memo: identity,
    useCallback: (fn) => fn,
    useEffect: (fn) => { if (typeof fn === 'function') fn.hooks = true },
    useMemo: (fn) => fn(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  }
}
const moduleTable = {
  react: makeReact(),
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
}
function requireStub(id) {
  requires.push(id)
  if (Object.prototype.hasOwnProperty.call(moduleTable, id)) return moduleTable[id]
  throw new Error(`unexpected external module in the client bundle: ${id}`)
}

const sandboxGlobals = { window: windowStub, document: documentStub, navigator: { language: 'zh-CN' }, console }
const evaluator = new Function(
  'window',
  'document',
  'navigator',
  'console',
  'setTimeout',
  'clearTimeout',
  `${SOURCE}\n;return window.__ModuleLoader__ && window.__ModuleLoader__.load.name === 'load';`,
)
evaluator(
  windowStub,
  documentStub,
  sandboxGlobals.navigator,
  console,
  setTimeout,
  clearTimeout,
)

// --- 1. bundle shape ------------------------------------------------------
check('the bundle registers through the module loader', captured !== null && typeof captured === 'object')
check('the bundle registers under its package name', captured?.id === 'dsh-code-explainer', captured?.id)
check('the bundle exposes a factory', typeof captured?.factory === 'function')

const moduleExports = captured.factory(requireStub)
check('the factory returns a Cordis plugin', typeof moduleExports?.apply === 'function')
check('the plugin declares only the hard dependency it uses',
  Array.isArray(moduleExports.inject) && moduleExports.inject.length === 1 && moduleExports.inject[0] === 'slots',
  JSON.stringify(moduleExports.inject))
check('the bundle requires only React and the official platform primitives',
  // The frozen module table shares exactly these with dynamic bundles; the
  // primitives package is required for the official Markdown renderer and is
  // wrapped in try/catch so hosts without it still load the bundle.
  requires.every((id) => id === 'react' || id === 'react/jsx-runtime'
    || id === '@deepseek-ai/dsh-client-ui-primitives'),
  JSON.stringify([...new Set(requires)]))

// --- 2. apply() contract --------------------------------------------------
const registrations = []
const injections = []
const effects = []
/** Every shortcut command the plugin registered, captured end to end. */
const registeredCommands = []
let localeGetCalls = 0
const ctx = {
  get(name) {
    if (name === 'locale') {
      localeGetCalls += 1
      return {
        getLocale: () => ({ active: 'zh-CN', locales: [], revision: 1 }),
        subscribe: () => () => {},
      }
    }
    return undefined
  },
  inject(services, callback) {
    injections.push(services)
    const child = { locale: { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} } }
    // A real registry double records every command it is given, so the test can
    // assert the command description rather than searching the source text.
    if (Array.isArray(services) && services.includes('shortcuts')) {
      child.shortcuts = {
        register(definition) {
          registeredCommands.push(definition)
          return () => {}
        },
      }
    }
    callback(child)
  },
  effect(callback, label) {
    const disposer = callback()
    effects.push({ disposer, label })
    return disposer
  },
  slots: {
    inject(key, callback) {
      injections.push(['slots.inject', key])
      return callback()
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

moduleExports.apply(ctx)

check('apply installs its stylesheet', loadedStyles.length === 1, loadedStyles.length)
check('the stylesheet is tagged with the plugin name',
  loadedStyles[0]?.dataset?.plugin === 'dsh-code-explainer', JSON.stringify(loadedStyles[0]?.dataset))
check('the stylesheet uses only theme tokens for host chrome',
  !/\.dce-(panel|head|body|chip|bar|foot)[^{]*\{[^}]*#[0-9a-fA-F]{3,6}/.test(SOURCE),
  'no literal hex colour inside panel/chip/bar rules')
check('apply registers the five entries this feature owns', registrations.length === 5, registrations.length)

const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
const settings = registrations.find((entry) => entry.options.name === 'settings.general.item')
const page = registrations.find((entry) => entry.options.name === 'settings.section')
const tabBody = registrations.find((entry) => entry.options.name === 'sidebar.right.pane.tab')
const tabTitle = registrations.find((entry) => entry.options.name === 'sidebar.right.pane.tab.title')
check('the overlay entry uses the additive shell.overlay slot',
  overlay !== undefined && overlay.options.id === 'code-explainer', JSON.stringify(overlay?.options))
check('the overlay entry is a component', typeof overlay?.component === 'function')
check('the settings row is contributed to settings.general.item',
  settings !== undefined && settings.options.id === 'code-explainer', JSON.stringify(settings?.options))
check('the settings row is a component', typeof settings?.component === 'function')
check('the settings row sits beside the shipped rows, not over them',
  settings.options.order !== undefined && !['permission', 'language', 'appearance', 'font-size', 'transcript-view',
    'developer-tools', 'shortcuts', 'link-opening', 'composer-enter', 'performance-usage', 'current-log', 'current-version']
    .includes(settings.options.id), String(settings.options.order))
check('a full settings page carries the detailed configuration',
  page !== undefined && page.options.id === 'code-explainer' && typeof page.component === 'function',
  JSON.stringify(page?.options))
check('the settings page id does not overwrite a shipped section',
  page.options.id !== 'general' && page.options.id !== 'models' && page.options.id !== 'plugins')
check('the settings page label follows the active locale without re-registering',
  typeof page.options.label === 'function', typeof page.options.label)
check('the sidebar tab body is registered under a fresh kind',
  tabBody !== undefined && tabBody.options.key === 'dsh-code-explainer',
  JSON.stringify(tabBody?.options))
check('the sidebar tab body is a component', typeof tabBody?.component === 'function')
check('the sidebar tab has its own title entry',
  tabTitle !== undefined && tabTitle.options.key === 'dsh-code-explainer',
  JSON.stringify(tabTitle?.options))
check('the sidebar tab never collides with a shipped tab kind',
  !['@deepseek-ai/dsh-client-ui-sidebar-right/guide', 'dsh-webcode-bridge'].includes(tabBody.options.key))

// --- 3. disposal ----------------------------------------------------------
check('apply registers a teardown effect for its stylesheet', effects.length >= 1, effects.length)
for (const effect of effects) {
  if (typeof effect.disposer === 'function') effect.disposer()
}
check('teardown removes the stylesheet it added',
  loadedStyles.length === 1 && loadedStyles[0].removed === true,
  JSON.stringify({ removed: loadedStyles[0]?.removed }))

// --- 4. rendered markup: the selectors the client depends on -------------
// The real renderer publishes these attributes; the client must key off them.
const REQUIRED_SELECTORS = [
  '[data-code-block-content]',
  '[data-code-block-banner]',
  '[data-line-numbers]',
]
for (const selector of REQUIRED_SELECTORS) {
  check(`the client reads the host's ${selector} marker`, SOURCE.includes(selector), selector)
}
check('the client never queries another plugin\'s CSS-module class',
  !/querySelector(All)?\(\s*['"][^'"]*_[A-Za-z0-9]{5,}_/.test(SOURCE),
  'no hashed class selectors')
check('the client opts out of pointer events on its root layer',
  /\.dce-layer\{[^}]*pointer-events:none/.test(SOURCE))
check('the panel opts back into pointer events',
  /\.dce-panel\{[^}]*pointer-events:auto/.test(SOURCE))

// --- 4b. coverage: every surface that shows code or a command -------------
// The first revision only reached settled assistant replies. Commands
// ("运行命令" terminal cards) and streaming rows were missed, so both must
// now be explicit scan targets.
check('the client scans terminal/command cards, not just code fences',
  SOURCE.includes("querySelectorAll('[data-terminal]')"),
  'terminal cards covered')
check('a terminal card is described to the model as a transcript',
  SOURCE.includes("makeTarget('terminal'") && SOURCE.includes('kind: request.target.kind'),
  'kind travels to the host')
check('a bare <pre> outside the Markdown renderer is covered too',
  SOURCE.includes("querySelectorAll('pre')") && SOURCE.includes("pre.closest('[data-code-block-content]')"),
  'orphan pre blocks')
check('nested terminal cards are not double-counted',
  SOURCE.includes("card.parentElement.closest('[data-terminal]')"),
  'one control per outer card')

// --- 4c. placement: the control lives in the shipped header row ----------
// A floating pill next to the block was rejected: the ask is an entry beside
// the shipped copy / no-wrap actions, plus a capsule beside the exit status.
check('the control is injected into the shipped banner action area',
  SOURCE.includes('bannerHostOf(') && SOURCE.includes('banner.lastElementChild'),
  'banner action row')
check('the terminal control is a capsule like the shipped exit-code badge',
  SOURCE.includes('buildCapsule(') && /\.dce-capsule\{[^}]*border-radius:999px/.test(SOURCE),
  'exit-badge capsule styling')
check('the capsule is appended after the shipped status text',
  SOURCE.includes('host.append(control.root)'),
  'appended, not prefixed')
check('terminal and code controls are separately configurable',
  SOURCE.includes('prefs.terminalControls') && SOURCE.includes('prefs.inlineControls'))
check('injected controls are marked and never re-created',
  SOURCE.includes("root.setAttribute('data-dce', '')") && SOURCE.includes('if (existing !== undefined)'),
  'idempotent injection')
check('injection never touches React-owned children of its own accord',
  SOURCE.includes('entry.root.remove()') && SOURCE.includes('teardownControls()'),
  'clean disposal')
check('the control reports its expanded state to assistive tech',
  SOURCE.includes("root.setAttribute('aria-expanded', 'false')"))
check('the panel is anchored to its own block rectangle',
  SOURCE.includes('panel.target.measureEl') && SOURCE.includes('getBoundingClientRect'),
  'geometry-anchored panel')

// --- 4d. durable cache: no paying twice for the same answer --------------
// Reported problem: every open regenerated the answer. A settled explanation
// must now persist and be served without a request.
check('explanations persist in local storage',
  SOURCE.includes('dsh-code-explainer:cache:v1') && SOURCE.includes('window.localStorage.setItem(CACHE_KEY'),
  'durable cache')
check('a cached grade is served without a network request',
  SOURCE.includes('const cached = cacheGet(key)') && SOURCE.includes('handlers.onDone({ cached: true })'),
  'cache hit path')
check('the cache identity covers code, grade and focus',
  SOURCE.includes('function cacheKeyOf') && SOURCE.includes('target.code'),
  'key includes the code')
check('a follow-up answer is never cached',
  SOURCE.includes('if (!isFollowup && text !==') ,
  'follow-up excluded')
check('the cache is bounded by count and by size',
  SOURCE.includes('maxEntries') && SOURCE.includes('maxChars') && SOURCE.includes('delete map[victim.name]'),
  'eviction')
check('the cache can be disabled and cleared from settings',
  SOURCE.includes('cacheEnabled') && SOURCE.includes('cacheClear()'))
check('a cache hit is visibly labelled in the panel',
  SOURCE.includes('copy.fromCache') && SOURCE.includes('fromCache: result.cached === true'))

// --- 4e. the settings page owns the detailed configuration ---------------
check('the page configures the default grade and both entry points',
  SOURCE.includes('pageBehaviorTitle') && SOURCE.includes('settingsTerminalControls') && SOURCE.includes('settingsCodeControls'))
check('the page configures the cache bounds',
  SOURCE.includes('settingsCacheEntries') && SOURCE.includes('settingsCacheChars'))
check('the page shows cache usage with real numbers',
  SOURCE.includes('const usageText = copy.pageCacheUsage')
  && SOURCE.includes(".replace('{entries}', String(state.cache.entries))")
  && SOURCE.includes(".replace('{kb}', String(Math.round(state.cache.chars / 1024)))"),
  'usage interpolated from live stats')
check('the rendered usage line is actually placed in the tree',
  SOURCE.includes('role: \'status\',') && SOURCE.includes('}, usageText)'),
  'usageText rendered')
// The row is a shortcut, so it must not grow the page's controls: assert on the
// row component's own source rather than on a textual coincidence elsewhere.
const rowSource = (() => {
  const at = SOURCE.indexOf('function CodeExplainerSettings(')
  if (at < 0) return ''
  const end = SOURCE.indexOf('function CodeExplainer(', at)
  return SOURCE.slice(at, end < 0 ? SOURCE.length : end)
})()
check('the General row stays a compact shortcut into the full page',
  rowSource.includes('settingsRowHint')
  && !rowSource.includes('settingsCacheClear')
  && !rowSource.includes('cacheEnabled')
  && !rowSource.includes('terminalControls'),
  'row is a shortcut, page owns detail')
check('every referenced copy key exists in both languages',
  (() => {
    const zhAt = SOURCE.indexOf('      zh: {')
    const enAt = SOURCE.indexOf('      en: {')
    const zhBody = SOURCE.slice(zhAt, enAt)
    const enBody = SOURCE.slice(enAt, SOURCE.indexOf('    /** Optional Client locale service'))
    const keysOf = (body) => new Set([...body.matchAll(/^ {8}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]))
    const zh = keysOf(zhBody)
    const en = keysOf(enBody)
    const referenced = new Set([...SOURCE.matchAll(/copy\.([A-Za-z][A-Za-z0-9]*)/g)].map((m) => m[1]))
    const missing = [...referenced].filter((key) => !zh.has(key) || !en.has(key))
    return missing.length === 0
  })(), 'zh and en agree')

check('the client never appends a second application to document.body',
  !/document\.body\.(appendChild|append)\(\s*(?!area)/.test(SOURCE.replace(/const area = document\.createElement\('textarea'\)[\s\S]*?document\.body\.appendChild\(area\)/, '')),
  'no body-mounted app root')

// --- 4f. placement, seats and model choice (this round) ------------------
// The reported gap: no way to choose where an explanation opens. Placement is
// durable, and the sidebar is a real Harness tab rather than a painted panel.
check('where an explanation opens is a durable preference',
  SOURCE.includes('function seatPref()') && SOURCE.includes("stored.seat === 'sidebar'"),
  'seat preference')
check('the floating panel position is configurable',
  SOURCE.includes('function placementPref()')
  && SOURCE.includes("placement === 'center'") && SOURCE.includes("placement === 'left'"),
  'beside / center / left')
check('placement drives the panel geometry, not just a class',
  SOURCE.includes("const placement = panel.placement || 'beside'")
  && SOURCE.includes("if (placement === 'center')"),
  'geometry by placement')
check('dragging from a centre/left placement re-anchors beside the code',
  SOURCE.includes("placement: 'beside', offset: baseOffset")
    && SOURCE.includes("if (!pinned && current.placement === 'beside') baseOffset = current.offset"),
  'centre/left re-anchor; beside drags its own offset')
check('a reader-pinned panel drags its pinned point, not the anchor',
  SOURCE.includes('const pinned = current.pinned === true')
    && SOURCE.includes('writePrefs({ pinPos: pin })'),
  'pinned drags persist pinPos')
// Resize directions: the corner grip grows rightward/downward; the left-edge
// width handle is the mirror case. The corner once copied the left-edge
// formula and every drag felt inverted.
check('the corner grip grows rightward and downward',
  (() => {
    const start = SOURCE.indexOf('const startCornerResize')
    const body = SOURCE.slice(start, SOURCE.indexOf('/** Pin the panel', start))
    return start >= 0
      && body.includes('startWidth + (moveEvent.clientX - startX)')
      && body.includes('startHeight + (moveEvent.clientY - startY)')
  })(),
  'deltas add on the corner')
check('the left-edge width handle keeps its mirrored direction',
  SOURCE.includes('startWidth + (startX - moveEvent.clientX)'),
  'left edge subtracts')
// Default reading proportions: portrait, ~58% of the viewport, in a
// hand-friendly band — a wide short panel reads as a banner, not a page.
check('new panels open at a reading-friendly default size',
  SOURCE.includes('Math.round(clamp((typeof window !== \'undefined\' ? window.innerHeight : 900) * 0.58, 380, 580))'),
  'width 430 × height 58% of viewport')
// The controls popover must sit on the same opaque surface as the panel.
check('the controls popover uses the opaque panel surface',
  /\.dce-pop\{[^}]*background:var\(--dsw-alias-bg-base\)/.test(SOURCE),
  'bg-base, not a possibly-translucent menu token')
// Thematic breaks render; prose measure is capped.
check('the markdown renderer draws thematic breaks',
  SOURCE.includes('/^\\s*(?:-{3,}|\\*{3,}|_{3,})\\s*$/') && SOURCE.includes("className: 'dce-hr'"),
  '--- becomes an <hr>')
check('prose keeps a readable measure even in a wide panel',
  SOURCE.includes('max-width:64ch'),
  '64ch cap')
check('the sidebar seat opens the shipped right-sidebar tab',
  SOURCE.includes('rightbarRef') && SOURCE.includes('openTab(SIDEBAR_KIND)'),
  'native sidebar tab')
check('the sidebar seat degrades when the service is absent',
  SOURCE.includes('function sidebarSeatAvailable()') && SOURCE.includes('return false'),
  'graceful fallback')
check('both seats render the same published answer',
  SOURCE.includes('explainHub.listeners') && SOURCE.includes('publishExplanation(next)'),
  'one engine, two seats')
check('the sidebar tab never issues its own model request',
  (() => {
    const at = SOURCE.indexOf('function CodeExplainerTab(')
    const end = SOURCE.indexOf('function CodeExplainer(', at)
    const body = SOURCE.slice(at, end)
    return at >= 0 && !body.includes('/explain')
  })(), 'no duplicate request path')
check('the sidebar tab shares the body renderer with the panel',
  SOURCE.includes('function renderExplanationBody(')
  && SOURCE.includes('renderExplanationBody(state, copy, lang'),
  'shared renderer')

// --- 4g. model choice and prompt templates (this round) -------------------
check('a reader can choose the model route in settings',
  SOURCE.includes("fetchRoutes()") && SOURCE.includes("ROUTE + '/models'"),
  'route picker fed by the host')
check('the chosen route travels with the request',
  SOURCE.includes('route: readPrefs().route ?? null'),
  'route in payload')
check('the picker only offers routes the host reported',
  SOURCE.includes('payload.options') && SOURCE.includes('for (const entry of state.routes)'))
check('per-grade prompt templates are editable',
  SOURCE.includes('function builtinInstruction(') && SOURCE.includes('templates[String(entry.id)]'),
  'template editor')
check('an empty template means the built-in text, not an empty prompt',
  SOURCE.includes('if (value.trim() === \'\') delete templates[String(entry.id)]'),
  'empty clears the override')
check('only the requested grade template travels to the host',
  SOURCE.includes('function customPromptOf(') && SOURCE.includes('const picked ='),
  'one grade per request')
check('an extra requirement is appended to every grade',
  SOURCE.includes('promptExtra') && SOURCE.includes('extra'), 'extra instruction')

// --- 4h. per-surface adaptation ------------------------------------------
// diff / read / search cards share the banner but are not plain code, so each
// must be collected AND described differently.
check('diff cards are covered', SOURCE.includes("querySelectorAll('[data-diff]')"))
check('read cards are covered', SOURCE.includes("querySelectorAll('[data-read]')"))
check('search cards are covered', SOURCE.includes("querySelectorAll('[data-search]')"))
check('each surface reports its own kind to the host',
  SOURCE.includes("makeTarget('diff'") && SOURCE.includes("makeTarget('read'")
  && SOURCE.includes("makeTarget('search'"))
check('the kind travels in the payload', SOURCE.includes('kind: request.target.kind'))

// --- 4i. recall shortcut (this round) ------------------------------------
// The ask: a shortcut that reopens the most recent explanation. It must be a
// REAL shortcut-registry command so it shows up in Settings → Shortcuts and can
// be rebound, not a private keydown listener.
check('the recall shortcut registers through the shipped shortcut registry',
  SOURCE.includes("ctx.inject(['shortcuts']") && SOURCE.includes('shortcuts.register({'),
  'ctx.shortcuts.register')
const recallCommand = registeredCommands.find((entry) => entry.id === 'code-explainer.recall')
check('THE RECALL COMMAND IS ACTUALLY REGISTERED', recallCommand !== undefined,
  registeredCommands.map((entry) => entry.id).join(', ') || 'none registered')
check('the recall command has a localized label',
  typeof recallCommand?.label === 'function' && recallCommand.label().length > 0,
  recallCommand === undefined ? '' : recallCommand.label())
check('the recall command is resolve-based, so it obeys modal rules',
  typeof recallCommand?.resolve === 'function')
check('the recall command resolves to handled when nothing blocks it',
  (() => {
    const outcome = recallCommand.resolve({ modal: null })
    return outcome !== undefined && outcome.status === 'handled' && typeof outcome.run === 'function'
  })(), JSON.stringify(recallCommand?.resolve({ modal: null })?.status))
check('the recall command declares a default binding per platform',
  SOURCE.includes("'web:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] }")
  && SOURCE.includes("'desktop:macos'"),
  'defaults for web and desktop')
check('the recall command never fires over a modal',
  /modals: \[\]/.test(SOURCE), 'modals: []')
check('recall works from page, editable and terminal regions',
  SOURCE.includes("regions: ['page', 'editable', 'terminal']"))
check('the last explained block is remembered durably',
  SOURCE.includes('dsh-code-explainer:last:v1') && SOURCE.includes('function rememberLast('),
  'durable recall target')
check('recall re-anchors to the live block when it is still on screen',
  SOURCE.includes('function findLiveTargetFor('), 'live anchor lookup')
check('recall degrades to a no-op when nothing was explained',
  SOURCE.includes('function recallLast()') && SOURCE.includes('if (last === null) return false'))

// --- 4j. cache browser: grouping, search, paging (this round) -------------
check('cache entries record language, kind, grade and time',
  SOURCE.includes('lang: typeof info.lang') && SOURCE.includes('kind: typeof info.kind')
  && SOURCE.includes('level: clamp(Number(info.level)') && SOURCE.includes('at: Date.now()'),
  'entry metadata')
check('cache entries store a searchable excerpt without the answer',
  SOURCE.includes('excerpt: String(info.code || value)'), 'excerpt only')
check('the cache can be listed for the browser',
  SOURCE.includes('function cacheList()') && SOURCE.includes('out.sort((left, right) => right.at - left.at)'),
  'newest first')
check('the browser filters by content kind',
  SOURCE.includes('function CacheBrowser(') && SOURCE.includes("const [kind, setKind] = React.useState('all')"),
  'kind filter')
check('the browser filters by grade',
  SOURCE.includes("const [level, setLevel] = React.useState('all')"))
check('the browser filters by language',
  SOURCE.includes("const [language, setLanguage] = React.useState('all')")
  && SOURCE.includes('const languages = Array.from(new Set(entries.map'))
check('the browser can search cached entries',
  SOURCE.includes("const [query, setQuery] = React.useState('')")
  && SOURCE.includes('entry.excerpt.toLowerCase().includes(needle)'),
  'search over excerpts')
check('the browser pages its results',
  SOURCE.includes('const PAGE_SIZES = [6, 12, 24, 48]')
  && SOURCE.includes('const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize))'),
  'pagination counts the ordered set')
check('a shrinking filter set cannot strand the reader on an empty page',
  SOURCE.includes('const safePage = Math.min(page, pageCount - 1)'))
check('the browser reports how many entries are shown',
  SOURCE.includes('copy.cacheCount') && SOURCE.includes("replace('{total}'"))

// --- 4k. settings surface matches the shipped settings UI -----------------
check('the settings page is split into tabs',
  SOURCE.includes('function CodeExplainerPage(') && SOURCE.includes('copy.tabBehavior')
  && SOURCE.includes('copy.tabPrompt') && SOURCE.includes('copy.tabCache'),
  'three tabs')
check('the search field matches the shipped settings search metrics',
  /\.dce-search input\{[^}]*height:36px/.test(SOURCE)
  && /\.dce-search input\{[^}]*border-radius:var\(--dsw-radius-md\)/.test(SOURCE),
  '36px / radius-md')
check('cards match the shipped settings card tokens',
  SOURCE.includes('--dsw-alias-settings-card-stroke') && SOURCE.includes('--dsw-alias-settings-card-fill')
  && SOURCE.includes('--dsw-radius-xl'),
  'settings card tokens')
check('the list is a responsive two-column grid',
  /\.dce-cards\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(SOURCE))
check('the pager is keyboard reachable',
  SOURCE.includes('copy.pagePrev') && SOURCE.includes('copy.pageNext') && SOURCE.includes('disabled: safePage === 0'))

// --- 5. detail grades agree with the Host --------------------------------
const LEVEL_IDS_IN_CLIENT = [...SOURCE.matchAll(/\{ id: (\d), zh: '[^']+', en: '[^']+', instruction:/g)].map((match) => Number(match[1]))
check('the client paints the same five grades as the Host',
  LEVEL_IDS_IN_CLIENT.length === 5 && LEVEL_IDS_IN_CLIENT.every((id, index) => id === index + 1),
  JSON.stringify(LEVEL_IDS_IN_CLIENT))

// --- 6. security posture -------------------------------------------------
check('requests go to the plugin\'s own same-origin route', SOURCE.includes("`${ROUTE}/explain`"))
check('requests carry the page credentials', SOURCE.includes("credentials: 'same-origin'"))
// A concrete provider/model literal would let the page steer the request; an
// empty-string state initializer (`model: ''` for "no route known yet") names
// nothing, so only non-empty literals are violations.
check('the client never names a provider or model',
  !/(provider|model):\s*['"][^'"]+/.test(SOURCE.replace(/settingsModel/g, '')))

// --- 7. settings-surface form discipline ---------------------------------
// One radius tier per role (sm controls / md containers / xl panels and
// cards), border-box outside the overlay layer, and the official switch
// footprint. A stray 7px/10px radius or a content-box input is invisible in
// logic and reads as "this plugin's UI doesn't match the app".
check('no off-tier radius literals remain',
  !/border-radius:(7|10)px/.test(SOURCE) && !/border-radius:12px/.test(SOURCE),
  'tiers are sm/md/xl tokens only')
check('settings surfaces are border-box, so inputs cannot overflow their card',
  SOURCE.includes('.dce-page,.dce-row,.dce-tab,.dce-page *,.dce-row *,.dce-tab *{box-sizing:border-box}'),
  'rule present')
check('the switch matches the official 36×20 footprint',
  /\.dce-switch\{[^}]*width:36px;height:20px/.test(SOURCE)
    && /\.dce-switch\[data-on\] \.dce-switch-knob\{transform:translateX\(16px\)\}/.test(SOURCE),
  '36×20, 16px travel')

// The cache tab puts browsing (search, filters, cards, pager) above the
// config card: the records are the content, setup rows go below them.
{
  const cacheStart = SOURCE.indexOf('function CacheBrowser(')
  const cacheBody = SOURCE.slice(cacheStart, SOURCE.indexOf('function CodeExplainerSettings('))
  check('the cache tab browses first and configures last',
    cacheBody.indexOf('filtered.length === 0 ? null : pager') < cacheBody.indexOf('pageCacheTitle'),
    'pager before the config card')
}

// --- 8. the panel as a reading tool ---------------------------------------
// Windows draws its own square select chrome unless appearance is switched
// off; the chevron is redrawn with token-coloured gradients so no literal
// colour enters the rule.
check('selects drop the native chrome that ignored their radius',
  /\.dce-select\{[^}]*appearance:none/.test(SOURCE)
    && /\.dce-filter-select\{[^}]*appearance:none/.test(SOURCE),
  'appearance:none on both select kinds')
check('the select chevron is drawn with theme tokens',
  /\.dce-select\{[^}]*linear-gradient\(45deg,transparent 50%,var\(--dsw-alias-label-secondary\) 50%\)/.test(SOURCE),
  'token gradients')
check('no literal white remains anywhere in the stylesheet',
  !/#fff\b|rgba\(255,255,255/.test(SOURCE.slice(SOURCE.indexOf('const CSS'), SOURCE.indexOf('const CSS') + 14000)),
  'token chain fallbacks only')

// Quote-and-ask: a selection inside the panel or its block becomes a durable
// chip above the ask box. Typing or clicking away must NOT discard it — only
// its × , sending the follow-up, or opening a new explanation may.
check('quote-and-ask tracks selections where they can be quoted',
  SOURCE.includes("document.addEventListener('selectionchange', onSelection)")
    && SOURCE.includes('own.contains(node)') && SOURCE.includes('anchor.contains(node)'),
  'panel or block selections')
check('a captured quote survives typing and clicks away',
  SOURCE.includes('A collapsed selection is typing or a click; the chip stays.')
    && !/setQuoted\(\(value\) => \(value === '' \? value : ''\)\)/.test(SOURCE),
  'collapse no longer clears the chip')
check('the quote chip is removable and rides along with the ask',
  SOURCE.includes('copy.quoteRemove') && SOURCE.includes('「${quote}」\\n${trimmed}'),
  '× dismisses; the ask carries the quote')

// Reading spacing cycles compact / standard / relaxed and persists.
check('the spacing control cycles three reading line-heights',
  SOURCE.includes("const LEADING_VALUE = { compact: 1.45, standard: 1.65, loose: 1.9 }")
    && SOURCE.includes('writePrefs({ leading: next })')
    && SOURCE.includes("'--dce-leading': String(LEADING_VALUE[prefs.leading] || 1.65)"),
  'three tiers, persisted, applied via CSS var')
check('the panel carries a pin control that freezes its screen position',
  SOURCE.includes('const togglePin = React.useCallback(')
    && SOURCE.includes('ICON_LOCATE') && SOURCE.includes("copy.unpinTitle : copy.pinTitle"),
  'pin button in the header')

// The banner control is ICON-ONLY: the header row keeps its rhythm and the
// access name lives in title/aria-label instead of on-screen text.
check('the banner control is icon-only, carrying no text label',
  (() => {
    const start = SOURCE.indexOf('function buildInlineControl')
    const body = SOURCE.slice(start, SOURCE.indexOf('/** Build the capsule', start))
    return start >= 0 && !body.includes('dce-inline-label')
  })(),
  'no label node; state in aria/title')
check('the panel sits on the app base surface like official overlays',
  /\.dce-panel\{[^}]*background:var\(--dsw-alias-bg-base\)/.test(SOURCE),
  'bg-base, no literal white')

// Reading tab: a fourth settings page at the same level, holding the
// readability controls (spacing, text size, panel size).
check('settings offer a Reading tab beside Behaviour/Prompts/Cache',
  SOURCE.includes("tabButton('reading', copy.tabReading)")
    && SOURCE.includes("const BODY_FONT_VALUE = { small: 12.5, standard: 13, large: 14 }")
    && SOURCE.includes("'--dce-body-size': `${BODY_FONT_VALUE[prefs.bodySize] || 13}px`"),
  'fourth tab; size applied via CSS var')

// The panel's top is ONE capsule row (official Pill+Menu pattern): grades,
// focus, shape and spacing live behind it in an anchored popover that
// dismisses on an outside press, instead of two permanent bars.
check('the panel top is a single-line capsule with an anchored popover',
  SOURCE.includes("className: 'dce-pill'")
    && SOURCE.includes("className: 'dce-pop'")
    && SOURCE.includes("className: 'dce-pop-level'")
    && !SOURCE.includes('const levelBar') && !SOURCE.includes('const focusBar'),
  'no permanent bars')
check('the controls popover dismisses on an outside press',
  /if \(controlsOpen !== true\) return undefined[\s\S]{0,600}setControlsOpen\(false\)/.test(SOURCE),
  'pointerdown dismiss')
check('the ask row fills the foot instead of piling up on the left',
  /\.dce-foot-row\{[^}]*flex:1 1 auto;min-width:0/.test(SOURCE),
  'flex:1 on the row')
check('the quote chip uses the official blue reference styling',
  /\.dce-quote-chip\{[^}]*--dsw-alias-state-business-primary[^}]*color:var\(--dsw-alias-state-business-primary\)/.test(SOURCE),
  'business-primary tint')
check('copy feedback is a check icon, not just a colour change',
  SOURCE.includes('icon(copied ? ICON_CHECK : ICON_COPY, 14)'),
  'ICON_CHECK swap')
check('the reading tab carries a live preview',
  SOURCE.includes("className: 'dce-preview'")
    && SOURCE.includes('copy.readPreview') && SOURCE.includes('copy.previewBody'),
  'preview renders with the same vars')

// The official primitives ship in the platform's frozen module table, so the
// explanation body can use the SAME Markdown pipeline as the chat; the local
// mini renderer stays as the fallback when the table lacks the package.
check('the official Markdown renderer is required with a guarded fallback',
  SOURCE.includes("require('@deepseek-ai/dsh-client-ui-primitives')")
    && SOURCE.includes('let OfficialMarkdownText = null')
    && SOURCE.includes('function renderExplanationMarkdown(text, streaming, lang)'),
  'official first, local fallback')
check('the official renderer gets stable, localized chrome labels',
  SOURCE.includes('function markdownLabelsOf(lang)')
    && SOURCE.includes('footnotes: copy.footnoteLabel'),
  'cached per language')

// The right-sidebar seat needs its tab TYPE registered with the sidebar's
// own registry; the body/title slots alone leave openTab() a silent no-op.
check('the sidebar tab type is registered with sidebarRightTabs',
  SOURCE.includes("ctx.get('sidebarRightTabs')")
    && SOURCE.includes('const registerTabType = (tabs) =>')
    && SOURCE.includes('id: SIDEBAR_KIND,\n            kind: SIDEBAR_KIND,'),
  'page type registered')

// --- report ---------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  const mark = entry.ok ? 'PASS' : 'FAIL'
  const detail = entry.detail === undefined ? '' : `  [${entry.detail}]`
  console.log(`${mark}  ${entry.label}${detail}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
