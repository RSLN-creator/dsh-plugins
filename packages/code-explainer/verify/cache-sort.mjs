// Verify the cache browser's ordering actually reorders the list.
//
// The brief asks for the cached explanations to be browsable "按代码难易/时间".
// Filtering and pagination already existed; sorting did not, and the ordering was
// whatever the store returned. This drives the real sort comparators and checks
// the resulting sequence, including that pagination follows the new order.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the UI must offer the control and render it -----------------------
check('a sort control row exists', SOURCE.includes('const sortRow = h('))
check('the sort row is mounted in the tree', (SOURCE.match(/sortRow/g) || []).length >= 2,
  `${(SOURCE.match(/sortRow/g) || []).length} mentions`)
check('sorting is announced to assistive technology',
  /'aria-label': copy\.filterSort/.test(SOURCE), 'labelled group')
check('the sort control has a label in both languages',
  SOURCE.includes("filterSort: '排序'") && SOURCE.includes("filterSort: 'Sort'"))

// --- ordering is applied after filtering, before slicing ---------------
const orderedAt = SOURCE.indexOf('const ordered = React.useMemo(')
const pageCountAt = SOURCE.indexOf('Math.ceil(ordered.length / pageSize)')
const sliceAt = SOURCE.indexOf('const slice = ordered.slice(')
check('the order is computed from the filtered set',
  orderedAt > 0 && SOURCE.slice(orderedAt, orderedAt + 200).includes('filtered.slice()'))
check('pagination counts the ordered set', pageCountAt > 0)
check('pagination slices the ordered set', sliceAt > 0)
check('ordering happens before the page count',
  orderedAt > 0 && pageCountAt > orderedAt)

// --- every offered mode has a comparator --------------------------------
const modes = ['recent', 'oldest', 'hard', 'easy', 'long']
for (const mode of modes) {
  check(`a comparator exists for "${mode}"`,
    SOURCE.includes(`sort === '${mode}'`) && SOURCE.includes(`setSort('${mode}')`),
    'wired in both directions')
}

// --- drive the real comparators -----------------------------------------
/** Pull the comparator block out of the bundle and run it. */
function buildArranger() {
  const start = SOURCE.indexOf("const arranged = filtered.slice()")
  const end = SOURCE.indexOf('return arranged', start)
  if (start < 0 || end < 0) throw new Error('comparator block not found')
  const body = SOURCE.slice(start, end + 'return arranged'.length)
  return new Function('filtered', 'sort', `${body}`)
}
const arrange = buildArranger()

// Deliberately unsorted: mixed ages, grades and sizes.
const entries = [
  { key: 'a', at: 100, level: 1, chars: 300 },
  { key: 'b', at: 400, level: 5, chars: 2000 },
  { key: 'c', at: 250, level: 3, chars: 900 },
  { key: 'd', at: 400, level: 2, chars: 1200 },
]
const keys = (list) => list.map((entry) => entry.key).join(',')

check('"recent" puts the newest first',
  keys(arrange(entries, 'recent')) === 'b,d,c,a',
  keys(arrange(entries, 'recent')))
// b and d share at=400; a stable sort keeps their original relative order.
check('"oldest" puts the oldest first',
  keys(arrange(entries, 'oldest')) === 'a,c,b,d',
  keys(arrange(entries, 'oldest')))
check('"hard" puts the highest grade first',
  keys(arrange(entries, 'hard')) === 'b,c,d,a',
  keys(arrange(entries, 'hard')))
check('"easy" puts the lowest grade first',
  keys(arrange(entries, 'easy')) === 'a,d,c,b',
  keys(arrange(entries, 'easy')))
check('"long" puts the longest answer first',
  keys(arrange(entries, 'long')) === 'b,d,c,a',
  keys(arrange(entries, 'long')))

// Ties must break deterministically, otherwise a re-render can shuffle rows.
const tied = [
  { key: 'x', at: 100, level: 3, chars: 500 },
  { key: 'y', at: 300, level: 3, chars: 500 },
]
check('equal grades break the tie by recency',
  keys(arrange(tied, 'hard')) === 'y,x',
  keys(arrange(tied, 'hard')))
check('the input list is not mutated',
  keys(arrange(entries, 'hard')) === 'b,c,d,a' && keys(entries) === 'a,b,c,d',
  `after: ${keys(entries)}`)

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
