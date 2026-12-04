// Audit copy keys with both access patterns the bundle uses.
//
// Keys are read two ways: `copy.<name>` inside components, and
// `COPY[activeLang()].<name>` where the language is resolved at call time. An
// audit that only knows the first pattern reports live keys as dead, and an
// audit that only checks existence misses keys that are defined and NEVER
// rendered — which is how a "disclosure" was added but never appeared.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

const zhAt = SOURCE.indexOf('      zh: {')
const enAt = SOURCE.indexOf('      en: {')
const zhBody = SOURCE.slice(zhAt, enAt)
const enBody = SOURCE.slice(enAt, SOURCE.indexOf('    /** Optional Client locale service'))

const keysOf = (body) => new Set([...body.matchAll(/^ {8}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]))
const zh = keysOf(zhBody)
const en = keysOf(enBody)

// Both access patterns count as a use.
const used = new Set()
for (const match of SOURCE.matchAll(/\bcopy\.([A-Za-z][A-Za-z0-9]*)/g)) used.add(match[1])
for (const match of SOURCE.matchAll(/\bCOPY\[[^\]]*\]\.([A-Za-z][A-Za-z0-9]*)/g)) used.add(match[1])

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

const missingZh = [...used].filter((key) => !zh.has(key)).sort()
const missingEn = [...used].filter((key) => !en.has(key)).sort()
const dead = [...zh].filter((key) => !used.has(key)).sort()

check('every referenced key exists in zh', missingZh.length === 0, missingZh.join(', ') || 'none missing')
check('every referenced key exists in en', missingEn.length === 0, missingEn.join(', ') || 'none missing')
check('both languages define the same keys',
  [...zh].every((key) => en.has(key)) && [...en].every((key) => zh.has(key)),
  `zh=${zh.size} en=${en.size}`)
check('no copy key is defined but never rendered', dead.length === 0, dead.join(', ') || 'none dead')

// The disclosure that matters most: the cache stores block source. Assert the
// sentence is actually rendered, not merely defined.
check('the cache privacy note is rendered', SOURCE.includes('copy.pageCacheNote'),
  (SOURCE.match(/copy\.pageCacheNote/g) || []).length + ' reference(s)')
check('the privacy note mentions the stored source',
  /保存该代码块的原文|keeps the block/.test(SOURCE), 'disclosure text present')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
