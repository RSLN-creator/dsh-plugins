// Verify the Host's per-line mode.
//
// A per-line request is a different question than a walkthrough: the answer is
// a JSON array of {line, text} notes, the grade budgets one line's note rather
// than a document outline, follow-ups carry no meaning, and the output token
// cap must scale with the line count instead of the fixed per-grade value.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- rebuild the prompt machinery exactly as the Host runs it ------------
// Constants first (the prompt code clamps through them), then the levels
// table and every function down to the SSE frame writer.
const start = SOURCE.indexOf('/** Largest accepted JSON request body (bytes). */')
const end = SOURCE.indexOf('/** One SSE frame. */')
if (start < 0 || end < 0) throw new Error('prompt machinery not found')
const body = SOURCE.slice(start, end)
const factory = new Function(`${body}; return { normalizeKind, normalizeMode, perLineMaxTokens, buildPrompt, text }`)
const { normalizeMode, perLineMaxTokens, buildPrompt } = factory()

// --- mode normalization --------------------------------------------------
check('per-line is the only non-default mode', normalizeMode('per-line') === 'per-line' && normalizeMode('walkthrough') === 'walkthrough', 'both named')
check('unknown modes fall back to the walkthrough', normalizeMode('inline') === 'walkthrough' && normalizeMode(undefined) === 'walkthrough', 'safe default')

// --- the walkthrough path is unchanged -----------------------------------
const base = buildPrompt({ code: 'const a = 1\nreturn a', kind: 'code', level: 3, lang: 'zh', mode: 'walkthrough' })
check('the walkthrough system prompt asks for prose, not JSON',
  !base.system.includes('JSON'), 'no JSON requirement')
check('a walkthrough request keeps the fixed per-grade token cap',
  base.maxTokens === 1100, `${base.maxTokens}`)

// --- the per-line system prompt ------------------------------------------
const pl = buildPrompt({ code: 'const a = 1\nreturn a\n', kind: 'code', level: 3, lang: 'zh', mode: 'per-line' })
check('the per-line prompt demands a JSON array of {line, text}',
  pl.system.includes('{"line"') || pl.system.includes('{"line":'), 'shape stated')
check('line numbering starts at 1 in the order the code is given',
  pl.system.includes('行号从 1 开始') || pl.system.includes('numbering from 1'), 'anchor stated')
check('the per-line prompt forbids fences and prose',
  pl.system.includes('不要围栏') || pl.system.includes('no fences'), 'bare array required')
check('blank and structural lines may be skipped',
  pl.system.includes('空行') || pl.system.includes('Blank lines'), 'sparse output allowed')
check('the per-line grade budget replaces the document outline',
  pl.user.includes('本等级要求：每行'), 'grade is a per-line budget, stated in the header')

// --- per-line request payload --------------------------------------------
check('the per-line header states the line count',
  pl.user.includes('3 行') || pl.user.includes('3 lines'), 'line count stated')
check('per-line ignores follow-up questions',
  buildPrompt({ code: 'a\nb', kind: 'code', level: 3, lang: 'zh', mode: 'per-line', question: 'ZZTESTZZ' }).user.includes('ZZTESTZZ') === false,
  'question dropped')
check('per-line ignores follow-up history',
  buildPrompt({ code: 'a\nb', kind: 'code', level: 3, lang: 'zh', mode: 'per-line', history: [{ role: 'assistant', text: '旧答案' }] }).user.includes('旧答案') === false,
  'history dropped')
check('the walkthrough still honours questions and history',
  buildPrompt({ code: 'a\nb', kind: 'code', level: 3, lang: 'zh', mode: 'walkthrough', question: 'ZZTESTZZ' }).user.includes('ZZTESTZZ'),
  'question kept')

// --- the token cap scales with the line count ----------------------------
check('a per-line cap grows with lines', perLineMaxTokens({ perLineTokens: 60 }, 10) === 900,
  `10 lines -> ${perLineMaxTokens({ perLineTokens: 60 }, 10)}`)
check('a one-line block still gets the fixed allowance', perLineMaxTokens({ perLineTokens: 60 }, 1) === 360,
  `1 line -> ${perLineMaxTokens({ perLineTokens: 60 }, 1)}`)
check('the cap is bounded even for pathological line counts',
  perLineMaxTokens({ perLineTokens: 140 }, 1_000_000) === 8_000, '8 000 ceiling')
check('the per-line request uses the scaled cap',
  buildPrompt({ code: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl', kind: 'code', level: 3, lang: 'zh', mode: 'per-line' }).maxTokens === 300 + 12 * 60,
  '12 lines -> 1020')

// --- the meta frame carries the mode -------------------------------------
check('the meta frame reports the mode', SOURCE.includes('mode: prompt.mode'), 'mode in meta')
check('the request log carries the mode', SOURCE.includes('mode=${prompt.mode}'), 'log line')
check('the explain handler normalizes the caller mode',
  SOURCE.includes('mode: normalizeMode(body.mode)'), 'handler input')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
