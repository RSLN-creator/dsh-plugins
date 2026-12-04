// Verify the client's per-line view.
//
// The parser must survive models that wrap the JSON in a fence or prose, drop
// malformed entries and dedupe; the rendering contract must keep notes out of
// the host's React tree (the whole reason the plugin exists), highlight lines
// by attribute rather than by inserted nodes, and pin inline notes to the
// overlay instead of the code block.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- rebuild the parser and the cache identity as the bundle defines them -
const parseStart = SOURCE.indexOf('function parsePerLine(raw, options)')
const parseEnd = SOURCE.indexOf('/** Look one settled explanation up. */')
const textFnStart = SOURCE.indexOf('function perLineTextOf(state)')
const textFnEnd = SOURCE.indexOf('/** The text the copy action should put')
if (parseStart < 0 || parseEnd < 0 || textFnStart < 0 || textFnEnd < 0) throw new Error('per-line functions not found')
const parserBody = SOURCE.slice(parseStart, parseEnd) + '\n' + SOURCE.slice(textFnStart, textFnEnd)
const parser = new Function(`${parserBody.replace(/^    /gm, '')}; return { parsePerLine, perLineTextOf }`)
const { parsePerLine, perLineTextOf } = parser()

// --- the happy path ------------------------------------------------------
const plain = parsePerLine('[{"line": 2, "text": "返回 a"}, {"line": 1, "text": "声明 a"}]')
check('entries are returned sorted by line', JSON.stringify(plain) === '[{"line":1,"text":"声明 a"},{"line":2,"text":"返回 a"}]', 'sorted')

// --- models wrap things --------------------------------------------------
check('a fenced array parses', parsePerLine('```json\n[{"line": 1, "text": "x"}]\n```') !== null, 'fence tolerated')
check('prose around the array parses', parsePerLine('好的，以下是逐行解释：\n[{"line": 1, "text": "x"}]\n希望有帮助') !== null, 'prose tolerated')
check('a markdown code fence in prose does not win over the real array',
  parsePerLine('用 ```json 包裹：\n[{"line": 1, "text": "x"}]') !== null, 'outermost bracket found')

// --- junk is dropped, not crashed on ------------------------------------
check('invalid lines are dropped', JSON.stringify(parsePerLine('[{"line": 0, "text": "x"}, {"line": 2, "text": "ok"}, {"line": "a", "text": "y"}, {"line": 3}, {"line": 4, "text": "  "}]')) === '[{"line":2,"text":"ok"}]', 'only valid entries')
check('duplicate lines keep the first', JSON.stringify(parsePerLine('[{"line": 1, "text": "first"}, {"line": 1, "text": "second"}]')) === '[{"line":1,"text":"first"}]', 'deduped')
check('a non-array payload is rejected', parsePerLine('{"line": 1, "text": "x"}') === null, 'object rejected')
check('an empty answer is rejected', parsePerLine('') === null && parsePerLine('   ') === null, 'empty rejected')
check('unparseable text is rejected', parsePerLine('这段代码把 a 声明出来') === null, 'prose-only rejected')
check('an array of nothing is rejected', parsePerLine('[{"line": 1, "text": ""}]') === null, 'all entries invalid')

// --- partial parsing: rows appear while the array is still open -----------
// Streaming JSON has no closing bracket yet; the display-only partial path
// salvages the entries that have closed, so the reader watches rows appear
// instead of raw JSON. A settled answer never takes this path.
check('partial mode salvages the closed entries of an open array',
  JSON.stringify(parsePerLine('[{"line": 1, "text": "a"}, {"line": 2, "text": "b"', { partial: true }))
    === '[{"line":1,"text":"a"}]', 'the half-written entry is dropped')
check('partial mode keeps every entry whose brace has closed',
  JSON.stringify(parsePerLine('[{"line": 1, "text": "a"}, {"line": 2, "text": "b"}', { partial: true }))
    === '[{"line":1,"text":"a"},{"line":2,"text":"b"}]', 'missing only the ]')
check('partial mode walks back past a brace inside a note',
  JSON.stringify(parsePerLine('[{"line": 1, "text": "返回 {x}"}, {"line": 2, "text": "尚未闭',
    { partial: true })) === '[{"line":1,"text":"返回 {x}"}]', 'string brace tolerated')
check('partial mode with no complete entry yields nothing',
  parsePerLine('[{"line": 1, "text": "尚未闭合', { partial: true }) === null, 'nothing closed')
check('the strict path still rejects an open array',
  parsePerLine('[{"line": 1, "text": "a"}') === null, 'strict unchanged')

// --- copyable form: rows, not raw JSON ------------------------------------
check('a per-line answer copies as readable rows',
  perLineTextOf({ text: '[{"line": 12, "text": "声明 a"},{"line": 13, "text": "返回 a"}]' })
    === 'L12 · 声明 a\nL13 · 返回 a', 'L<n> · note per line')
check('an unparseable per-line answer has no row form',
  perLineTextOf({ text: '不是 JSON' }) === null, 'null on prose')

// --- highlight by attribute, never by inserted nodes ---------------------
const rowsFn = SOURCE.indexOf('function renderPerLineRows(state, options)')
const rowsEnd = SOURCE.indexOf('/** Render one explanation body as Markdown or as its status.')
const rowsBody = rowsFn < 0 ? '' : SOURCE.slice(rowsFn, rowsEnd)
check('rows highlight lines through attributes',
  rowsBody.includes("data-dce-line-active") || rowsBody.includes('setActiveLine'), 'attribute path')
check('rows locate a line through the same attribute path',
  rowsBody.includes('locateLine'), 'locate wired')

const highlightStart = SOURCE.indexOf('function setActiveLine(contentEl, line, on)')
const highlightEnd = SOURCE.indexOf('function locateLine(contentEl, line)')
const highlightBody = highlightStart < 0 ? '' : SOURCE.slice(highlightStart, highlightEnd)
check('the highlight sets an attribute on the shipped line',
  highlightBody.includes("setAttribute('data-dce-line-active'"), 'setAttribute')
check('the highlight never inserts a node',
  !highlightBody.includes('appendChild') && !highlightBody.includes('insertAdjacentElement'), 'no insertion')

// --- inline notes live in the overlay, not the code block ----------------
const notesStart = SOURCE.indexOf('function renderInlineNotes(panel)')
const notesEnd = SOURCE.indexOf('function CodeExplainerTab()')
const notesBody = notesStart < 0 ? '' : SOURCE.slice(notesStart, notesEnd)
check('the inline note layer exists', notesBody !== '', 'renderInlineNotes')
check('notes anchor to each line viewport rectangle',
  notesBody.includes('getBoundingClientRect'), 'rect-based')
check('notes render into the fixed overlay, never the block',
  notesBody.includes("dce-notes-layer"), 'overlay layer')
check('a line the block no longer renders gets no note',
  notesBody.includes('if (line > allLines.length) continue'), 'sparse')

// The inline seat is opt-in and off by default.
check('inline notes default to off', SOURCE.includes('perLineInline: stored.perLineInline === true'), 'default off')
check('the inline seat is gated on the preference',
  /perLineInline === true/.test(SOURCE), 'preference gate')

// --- the entry points: banner stays clean, the panel owns the switch ------
// The banner on every code block carries exactly one plugin word ("解释");
// per-line is a reading shape of the same panel, so its switch lives in the
// panel's grade row and in the context menu — never as more banner text.
check('no standalone per-line button is built for the banners',
  !SOURCE.includes('buildPerLineControl'), 'banner stays single-word')
check('the floating panel offers the per-line switch in its controls popover',
  (() => {
    // The panel's selectors live behind the single-line capsule; the shape
    // switch (whole-block vs per-line) is one of the popover's rows.
    const pop = SOURCE.indexOf('let controlsPop = null')
    const region = pop < 0 ? '' : SOURCE.slice(pop, pop + 4200)
    return region.includes("mode: 'per-line'") && region.includes("mode: 'walkthrough'") && region.includes('copy.perLine')
      && SOURCE.includes("className: 'dce-pill'")
  })(),
  'capsule + popover switch wired')
check('the sidebar tab offers the same switch',
  SOURCE.includes("explainHub.actions.switchMode('per-line')")
  && SOURCE.includes("explainHub.actions.switchMode('walkthrough')"),
  'tab switch wired')
check('the context menu offers per-line',
  SOURCE.includes("openPanel(menu.target, prefs.level, { mode: 'per-line' })"),
  'menu entry wired')

// --- the panel body falls back, never blanks -----------------------------
const bodyStart = SOURCE.indexOf('function renderExplanationBody(state, copy, lang, options)')
const bodyEnd = SOURCE.indexOf('function renderInlineNotes(panel)')
const bodyRegion = bodyStart < 0 ? '' : SOURCE.slice(bodyStart, bodyEnd)
check('a per-line answer that never parses still renders as Markdown',
  bodyRegion.includes('renderExplanationMarkdown(state.text, state.streaming === true, lang)'),
  'official renderer with local fallback')
check('a streaming per-line answer renders rows progressively',
  bodyRegion.includes('renderPerLineRows(state, { partial: state.streaming === true })'),
  'partial rows while streaming')
check('a truncated source says so inside the body',
  bodyRegion.includes('truncatedNotice'), 'truncation notice rendered')

// --- the follow-up box is replaced in per-line mode ----------------------
check('the floating panel hides the follow-up in per-line mode',
  SOURCE.includes("panel.mode === 'per-line'\n          ? h('div', { key: 'foot', className: 'dce-foot dce-foot-nofollow' }") || SOURCE.includes("dce-foot-nofollow"), 'foot swapped')
check('both languages carry the per-line hint',
  (SOURCE.match(/perLineHint:/g) || []).length >= 2, 'zh and en')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
