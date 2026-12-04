// Sanity-check the test DOM itself before trusting it.
//
// Several rounds were lost to a test double that behaved differently from a
// browser (textContent not aggregating, innerText empty). A double whose
// semantics are wrong produces false failures or, worse, false passes. These
// assertions pin the DOM semantics the client depends on.

import { readFile } from 'node:fs/promises'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// Load the DOM classes out of the scan test so there is exactly one definition.
const source = await readFile(new URL('./scan-families.mjs', import.meta.url), 'utf8')
const classStart = source.indexOf('class Node {')
const classEnd = source.indexOf('function matchSimple(')
if (classStart < 0 || classEnd < 0) throw new Error('Node class not found in scan-families')
const classSource = source.slice(classStart, classEnd)

// matchSimple / matchDescendant are needed by querySelector.
const matchStart = classEnd
const matchEnd = source.indexOf('const el = (tag, attrs, text) => {')
const matchSource = source.slice(matchStart, matchEnd)

const factory = new Function(`${classSource}${matchSource}; return { Node, matchSimple, matchDescendant }`)
const { Node } = factory()

const el = (tag, text) => {
  const node = new Node(tag)
  if (text !== undefined) node.textContent = text
  return node
}

// --- textContent aggregation (the browser contract) ----------------------
const parent = el('pre')
const child = el('code', 'hello world')
parent.appendChild(child)
check('textContent aggregates descendant text', parent.textContent === 'hello world',
  JSON.stringify(parent.textContent))

const nested = el('div')
const mid = el('div')
mid.appendChild(el('span', 'a'))
nested.appendChild(mid)
check('textContent aggregates through nesting', nested.textContent === 'a', JSON.stringify(nested.textContent))

// Assigning textContent clears children, as the platform does.
const replaced = el('div')
replaced.appendChild(el('span', 'old'))
replaced.textContent = 'new'
check('assigning textContent replaces children', replaced.textContent === 'new' && replaced.children.length === 0,
  `children=${replaced.children.length}`)

// --- innerText reflects the same aggregate ------------------------------
check('innerText matches textContent for simple trees', parent.innerText === parent.textContent,
  `${parent.innerText} vs ${parent.textContent}`)

// --- attribute-backed selectors -----------------------------------------
const banner = el('div')
banner.setAttribute('data-code-block-banner', '')
const heading = el('div')
const lang = el('span', 'js')
heading.appendChild(lang)
banner.appendChild(heading)
check('attribute selectors match', banner.hasAttribute('data-code-block-banner'))
check('querySelector finds a descendant', banner.querySelector('[data-code-block-banner]') === null
  && banner.querySelector('span') === lang, 'descendants only')

// --- closest walks ancestors --------------------------------------------
const outer = el('div')
outer.setAttribute('data-code-block-content', '')
const inner = el('code')
outer.appendChild(inner)
check('closest walks up to the ancestor', inner.closest('[data-code-block-content]') === outer)
check('closest returns null at the top', outer.closest('[data-terminal]') === null)

// --- dataset maps onto attributes ---------------------------------------
const node = el('div')
node.dataset.plugin = 'x'
check('dataset writes the data- attribute', node.getAttribute('data-plugin') === 'x',
  String(node.getAttribute('data-plugin')))
node.dataset.pluginCss = 'y'
check('dataset camelCase maps to dashed attributes', node.getAttribute('data-plugin-css') === 'y',
  String(node.getAttribute('data-plugin-css')))

// --- report --------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
