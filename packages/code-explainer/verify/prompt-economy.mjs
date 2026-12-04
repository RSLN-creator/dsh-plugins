// Measure what one request actually costs, and look for waste.
//
// The brief says "少 tokens 消耗". The chrome leak fixed last round was one
// source of waste; this inspects the rest of the prompt: how much is fixed
// overhead, whether the code is repeated, and whether history is duplicated.

import { readFile } from 'node:fs/promises'

const HOST = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- run the real prompt builder ----------------------------------------
// One contiguous slice of the Host module: constants, grade table, helpers and
// the prompt builder. Loading them in their original order means the test runs
// the real code rather than a reimplementation of it.
const sliceStart = HOST.indexOf('/** Route prefix owned by this plugin. */')
const sliceEnd = HOST.indexOf('/** Collect streamed text-delta chunks')
if (sliceStart < 0 || sliceEnd < 0) throw new Error('prompt builder region not found')

const factory = new Function(
  `${HOST.slice(sliceStart, sliceEnd)}
   return { buildPrompt, LEVELS }`,
)
const { buildPrompt, LEVELS } = factory()

const code = `function compute(items) {
  return items.reduce((sum, item) => sum + item.price, 0)
}`

/** Rough token estimate: CJK counts ~1 per char, latin ~1 per 4 chars. */
function estimate(text) {
  let cjk = 0
  let other = 0
  for (const char of text) {
    if (/[\u4e00-\u9fff]/.test(char)) cjk += 1
    else other += 1
  }
  return Math.round(cjk + other / 4)
}

// --- grade 1: the cheapest grade ---------------------------------------
const gist = buildPrompt({ code, selection: '', language: 'js', kind: 'code', level: 1, focus: '', question: '', history: [], lang: 'zh' })
const gistPromptTokens = estimate(gist.system) + estimate(gist.user)
console.log('grade 1 system tokens:', estimate(gist.system), 'user tokens:', estimate(gist.user))
console.log('grade 1 maxTokens budget:', LEVELS[0].maxTokens)

check('the system prompt is not bloated for a one-line answer',
  estimate(gist.system) < 200, `${estimate(gist.system)} tokens`)
check('the user message stays near the code size plus instructions',
  estimate(gist.user) < 400, `${estimate(gist.user)} tokens`)

// --- the code should appear ONCE, not duplicated ------------------------
const occurrences = gist.user.split('items.reduce').length - 1
check('the code appears once in the prompt', occurrences === 1, `${occurrences} occurrences`)

// --- no dangling sections when optional inputs are empty -----------------
check('an empty focus adds no line', !gist.user.includes('侧重') || !/侧重[:：]\s*\n/.test(gist.user),
  gist.user.split('\n').filter((line) => line.includes('侧重')).join(' | ') || 'none')
check('an empty selection adds no fragment section',
  !gist.user.includes('选中的片段'), 'no selection section')
check('no history adds no exchange section',
  !gist.user.includes('之前的问答'), 'no history section')

// A blank line where a filtered line was dropped would be waste.
const blankRuns = gist.user.match(/\n{3,}/g)
check('no run of blank lines in the user message',
  blankRuns === null, blankRuns === null ? 'none' : `${blankRuns.length} runs`)

// --- history is bounded -------------------------------------------------
const withHistory = buildPrompt({
  code, selection: '', language: 'js', kind: 'code', level: 3, focus: '',
  question: '', lang: 'zh',
  history: Array.from({ length: 20 }, (_unused, index) => ({ role: 'assistant', text: `answer ${index}` })),
})
const historyLines = withHistory.user.split('\n').filter((line) => line.includes('answer ')).length
check('history is capped, not appended without limit', historyLines <= 8, `${historyLines} entries kept`)

// --- a very long code block is bounded ----------------------------------
// The bound lives in the route: it clamps the payload with text(body.code,
// MAX_CODE_CHARS) before buildPrompt is called. Assert that clamp exists and is
// applied to the code, rather than pretending the builder truncates by itself.
check('the route clamps the code payload before building the prompt',
  HOST.includes('const code = text(body.code, MAX_CODE_CHARS)'),
  'clamp present in the route')
check('the clamp bound is a sane size',
  /const MAX_CODE_CHARS = ([\d_]+)/.test(HOST)
  && Number(HOST.match(/const MAX_CODE_CHARS = ([\d_]+)/)[1].replace(/_/g, '')) <= 64_000,
  String(HOST.match(/const MAX_CODE_CHARS = ([\d_]+)/)?.[1]))

// --- grade 5 should be allowed to say more, grade 1 less ----------------
check('grade budgets increase with the grade',
  LEVELS[0].maxTokens < LEVELS[2].maxTokens && LEVELS[2].maxTokens < LEVELS[4].maxTokens,
  LEVELS.map((entry) => entry.maxTokens).join(' < '))

// --- the fixed overhead stays small -------------------------------------
// Every request pays for the system prompt, so its size is a product decision,
// not a style preference. These numbers are the current budget; raising them
// should be a deliberate change, not an accident.
const zhSystem = buildPrompt({ code, selection: '', language: 'js', kind: 'code', level: 1, focus: '', question: '', history: [], lang: 'zh' }).system
const enSystem = buildPrompt({ code, selection: '', language: 'js', kind: 'code', level: 1, focus: '', question: '', history: [], lang: 'en' }).system

check('the Chinese system prompt stays under 150 tokens',
  estimate(zhSystem) <= 150, `${estimate(zhSystem)} tokens`)
check('the English system prompt stays under 150 tokens',
  estimate(enSystem) <= 150, `${estimate(enSystem)} tokens`)

// The behavioural rules that remain must still state the essentials.
check('the system prompt still forbids inventing unseen behaviour',
  zhSystem.includes('不假设') || zhSystem.includes('假设'), 'assumption rule kept')
check('the system prompt still fixes the output language',
  zhSystem.includes('简体中文'), 'language rule kept')
check('the system prompt still fixes the output format',
  zhSystem.includes('Markdown'), 'format rule kept')

// Nothing should be stated twice inside the fixed text.
check('no rule is duplicated between system and grade instruction',
  !zhSystem.includes('详细度等级') && !zhSystem.includes('等级越高信息越多'),
  'grade guidance lives only in the per-grade instruction')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
