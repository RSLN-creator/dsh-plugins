// Verify the cache degrades visibly when it cannot be written.
//
// `writeCache` returns false when localStorage is full, and its comment says it
// drops silently. Dropping silently is wrong here: the settings page reports a
// cache size, so a reader whose storage is full would see "0 cached" and keep
// expecting reopening to be free — when it is actually re-requesting the model
// every time. A silent failure that the UI contradicts is worse than an error.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the primitive must report failure ---------------------------------
const writeStart = SOURCE.indexOf('function writeCache(map)')
const writeEnd = SOURCE.indexOf('/** Build the cache identity for one request. */', writeStart)
if (writeStart < 0 || writeEnd < 0) throw new Error('writeCache not found')
const writeSource = SOURCE.slice(writeStart, writeEnd)
check('the cache write reports whether it succeeded',
  writeSource.includes('return true') && writeSource.includes('return false'),
  'boolean returned')

// --- the caller must act on it -----------------------------------------
const putStart = SOURCE.indexOf('function cachePut(key, value, meta)')
const putEnd = SOURCE.indexOf('/** Forget every cached explanation. */', putStart)
if (putStart < 0 || putEnd < 0) throw new Error('cachePut not found')
const putSource = SOURCE.slice(putStart, putEnd)

check('the insert path reads the write result',
  /writeCache\(map\)/.test(putSource) && /if \(/.test(putSource.slice(putSource.lastIndexOf('writeCache(map)') - 40)),
  /const stored = writeCache\(map\)|if \(!writeCache\(map\)\)/.test(putSource) ? 'handled' : 'IGNORED')

check('a failed write flips a state the UI can read',
  putSource.includes('cacheWritable = false'), 'flag set')
check('a successful write restores the state',
  putSource.includes('cacheWritable = true'), 'flag cleared')

// --- the settings page must not claim a size it does not have ----------
check('the cache size shown comes from storage, not from hopes',
  SOURCE.includes('function cacheStats') && /Object\.keys\(map\)\.length|entries:/.test(SOURCE),
  'stats read the stored map')

// --- what the reader is told -------------------------------------------
check('there is copy for a full cache',
  SOURCE.includes('cacheUnavailable') || SOURCE.includes('cacheFull'),
  SOURCE.includes('cacheUnavailable') ? 'cacheUnavailable' : (SOURCE.includes('cacheFull') ? 'cacheFull' : 'missing'))
check('the full-cache message exists in both languages',
  (SOURCE.match(/cacheUnavailable:/g) || []).length + (SOURCE.match(/cacheFull:/g) || []).length >= 2,
  'zh and en')

// --- the warning must be RENDERED, not just defined --------------------
const pageStart = SOURCE.indexOf('function CacheBrowser')
const pageEnd = SOURCE.indexOf('function CodeExplainerSettings')
const page = pageStart < 0 ? '' : SOURCE.slice(pageStart, pageEnd < 0 ? SOURCE.length : pageEnd)

check('the settings page renders the storage warning',
  page.includes("role: 'alert'") && page.includes('copy.cacheUnavailable'),
  page.includes('copy.cacheUnavailable') ? 'rendered' : 'defined but never shown')
check('the warning is hidden while storage works',
  page.includes('cacheStatus().writable'), 'conditional')
check('the warning uses the shipped warning colour',
  SOURCE.includes('.dce-note-warn{color:var(--dsw-alias-state-warn-primary)}'),
  'themed')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
