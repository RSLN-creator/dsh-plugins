// Verify the cache identity covers the explanation shape.
//
// The cache key gained the template and the language late, after both produced
// "the setting did nothing" bugs. Mode is the same class of fact: a per-line
// answer is not the answer to a walkthrough request, and serving one for the
// other reads as the per-line button being broken. This pins mode into the
// identity and confirms the two shapes never collide.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// The bundle closes over `cacheKeyOf`; rebuild it from source.
const body = SOURCE.slice(
  SOURCE.indexOf('function hashText('),
  SOURCE.indexOf('/** Look one settled explanation up. */'),
)
const factory = new Function(`${body}; return { hashText, cacheKeyOf }`)
const { cacheKeyOf } = factory()

const target = { kind: 'code', language: 'js', code: 'const a = 1' }

// --- mode participates in the identity -----------------------------------
const walkthrough = cacheKeyOf(target, 3, '', '', 'zh', 'walkthrough')
const perLine = cacheKeyOf(target, 3, '', '', 'zh', 'per-line')
check('the two shapes produce different keys', walkthrough !== perLine,
  walkthrough === perLine ? 'mode is IGNORED by the cache key' : 'mode covered')

// An absent mode means the walkthrough (the caller's default), so old
// five-argument call sites keep working and the default never collides with
// an explicit walkthrough request.
const legacy = cacheKeyOf(target, 3, '', '', 'zh')
check('a missing mode equals the walkthrough key', legacy === walkthrough, 'default stable')

// --- per-line requests carry no template ---------------------------------
// --- the request path actually sends the mode ----------------------------
const streamAt = SOURCE.indexOf('function streamExplanation(request, handlers)')
const streamEnd = SOURCE.indexOf('// ---- panel anchoring')
const streamBody = streamAt < 0 ? '' : SOURCE.slice(streamAt, streamEnd)

// The template shapes the walkthrough outline, so per-line requests send none;
// that is the CALLER's duty (it passes an empty template for per-line), and
// the identity reflects whatever the caller sent.
const withTemplate = cacheKeyOf(target, 3, '', '按章节讲解', 'zh', 'walkthrough')
check('a walkthrough template changes the walkthrough key', withTemplate !== walkthrough, 'template still covered')
check('the request passes no template for per-line',
  streamBody.includes("mode === 'per-line' ? '' : templateIdentityOf("),
  'caller sends empty template in per-line mode')

// --- mode does not disturb the other dimensions --------------------------
check('a different grade is still a different key',
  cacheKeyOf(target, 4, '', '', 'zh', 'per-line') !== perLine, 'grade covered')
check('different source is still a different key',
  cacheKeyOf({ ...target, code: 'const b = 2' }, 3, '', '', 'zh', 'per-line') !== perLine, 'code covered')
check('a different answer language is still a different key',
  cacheKeyOf(target, 3, '', '', 'en', 'per-line') !== perLine, 'language covered')

check('the request passes its mode into the key',
  streamBody.includes('cacheKeyOf(') && streamBody.includes('mode,'), 'mode in identity call')
check('the payload carries the per-line mode',
  streamBody.includes("mode: 'per-line'"), 'mode in payload')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
