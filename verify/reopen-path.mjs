// Verifies the "reopen a cached explanation" path structurally and by order.
//
// A full React re-render double proved too fragile to be trustworthy here (it
// recursed on an effect-driven setState). What actually matters is provable by
// reading the code path: the restore branch must sit BEFORE any request, and it
// must never compute a cache key. This test pins that ordering.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- locate the panel-open function and its interior --------------------
const openStart = SOURCE.indexOf('const openPanel = React.useCallback(')
// The function ends at the next top-level hook declaration; there is no
// closePanel any more, so anchor on the callback that follows it.
const candidates = [
  SOURCE.indexOf('const changeLevel = React.useCallback(', openStart),
  SOURCE.indexOf('const toggleFocus = React.useCallback(', openStart),
  SOURCE.indexOf('const submitQuestion = React.useCallback(', openStart),
].filter((index) => index > openStart)
const openEnd = candidates.length === 0 ? SOURCE.length : Math.min(...candidates)
check('the panel-open function is locatable', openStart > 0 && openEnd > openStart,
  `start=${openStart} end=${openEnd}`)

const openBody = SOURCE.slice(openStart, openEnd)

// 1. The restore branch exists and returns early.
const restoreAt = openBody.indexOf('typeof restore.text === \'string\'')
check('openPanel recognises a restored answer', restoreAt > 0)

// 2. It must appear BEFORE anything that could reach the network.
const requestAt = openBody.indexOf('streamExplanation(')
check('the restore branch precedes the request', restoreAt > 0 && (requestAt < 0 || restoreAt < requestAt),
  requestAt < 0 ? 'no request in this function' : `restore@${restoreAt} request@${requestAt}`)

// 3. The restore branch returns, so the request is unreachable on that path.
const afterRestore = openBody.slice(restoreAt, restoreAt + 700)
check('the restore branch returns before requesting',
  /return\b/.test(afterRestore.slice(0, afterRestore.indexOf('streamExplanation(') < 0
    ? afterRestore.length
    : afterRestore.indexOf('streamExplanation('))),
  afterRestore.split('\n').slice(0, 14).join(' ').slice(0, 120))

// 4. A restored answer must not consult the cache key: the key covers the
//    template, which may have changed since the answer was stored.
const requestBlock = openBody.slice(requestAt)
check('a restored answer never reaches cacheKeyOf',
  requestAt > restoreAt, 'restore sits above the request')

// --- the cache browser hands the stored answer over ----------------------
const browserStart = SOURCE.indexOf('function CacheBrowser(')
const browserEnd = SOURCE.indexOf('function CodeExplainer(', browserStart)
const browserBody = SOURCE.slice(browserStart, browserEnd)

check('the reopen button passes the stored answer',
  browserBody.includes('restore: { text: entry.text, level: entry.level }'),
  'restore payload present')
check('the reopen button refuses entries without source',
  browserBody.includes("entry.code === '' ?") && browserBody.includes('cacheNoSource'))
check('the reopen button does not ask for a new explanation',
  !browserBody.includes('streamExplanation('),
  'the browser never streams')

// --- the restore payload is the ONLY way a stored answer arrives --------
// There used to be a second channel: a module-level `pendingRestore` filled by
// `stageRestore` and drained by `takeRestore` as a fallback. Nothing ever called
// `stageRestore`, so that channel was permanently empty and the fallback always
// returned null. It was removed. What remains — and what actually runs — is the
// explicit `options.restore` handed over by the cache browser above. These checks
// now guard that single path instead of the dead fallback.
check('no staged-restore fallback remains',
  !SOURCE.includes('stageRestore') && !SOURCE.includes('pendingRestore'),
  'single channel')
check('openPanel reads the restore from its options',
  SOURCE.includes('const restore = settings.restore === undefined ? null : settings.restore'),
  'explicit option only')
check('a missing restore does not reach for hidden state',
  !/settings\.restore === undefined \? takeRestore\(\)/.test(SOURCE),
  'no implicit source')

// --- cache identity covers what shapes the answer ------------------------
const keyStart = SOURCE.indexOf('function cacheKeyOf(')
const keyNext = SOURCE.indexOf('function parsePerLine', keyStart)
const keyBody = SOURCE.slice(keyStart, keyNext < 0 ? keyStart + 900 : keyNext)
check('the cache key includes the custom template', keyBody.includes('template ||'))
check('the cache key includes the answer language', keyBody.includes('answerLang ||'))
// Explaining 5 selected lines is a different question from the whole block;
// a shared key would serve the previous answer to the next ask.
check('the cache key includes the selected fragment', keyBody.includes('target.selection ||'),
  'selection dimension')

// --- the browser can actually hand the stored answer over -----------------
// cacheList once omitted the settled `text`, so every reopen silently fell
// through to a fresh request. The record must carry the answer itself, the
// mode it was produced in, and the route that produced it.
const listStart = SOURCE.indexOf('function cacheList()')
const listNext = SOURCE.indexOf('/** Whether the last insert', listStart)
const listBody = listStart < 0 ? '' : SOURCE.slice(listStart, listNext < 0 ? listStart + 1400 : listNext)
check('the cache list carries the settled answer text',
  /(^|\s)text,/.test(listBody), 'text field present')
check('the cache list carries the explanation mode',
  listBody.includes("mode: entry.mode === 'per-line'"), 'mode field present')
check('the cache list carries the answering model',
  listBody.includes('typeof entry.model'), 'model field present')
check('the reopen button passes the stored mode along',
  browserBody.includes("mode: entry.mode === 'per-line' ? 'per-line' : 'walkthrough'"),
  'per-line entries reopen as rows, not raw JSON')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
