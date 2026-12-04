// Verify the logging facility behaves as advertised.
//
// The developer log exists so a broken surface is diagnosable from the page
// console without a rebuild. Its contract: warn/error always reach the
// console, debug/info stay silent unless localStorage['dsh-code-explainer:debug']
// is '1', every line carries the plugin prefix, and logging never leaks into
// the request payload. The Host half mirrors this: per-request lines only when
// DSH_CODE_EXPLAINER_LOG=1, so a long-running profile's log stays quiet.

import { readFile } from 'node:fs/promises'

const CLIENT = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const HOST = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- rebuild the logging block exactly as the bundle defines it ----------
const logStart = CLIENT.indexOf('// ---- logging')
const logEnd = CLIENT.indexOf('/** UI copy for both languages. */')
if (logStart < 0 || logEnd < 0) throw new Error('logging block not found')
const logBody = CLIENT.slice(logStart, logEnd)
  .replace(/^    /gm, '')

function buildLogger(store) {
  const lines = []
  const console = {
    debug: (...args) => lines.push({ level: 'debug', text: args.join(' ') }),
    info: (...args) => lines.push({ level: 'info', text: args.join(' ') }),
    warn: (...args) => lines.push({ level: 'warn', text: args.join(' ') }),
    error: (...args) => lines.push({ level: 'error', text: args.join(' ') }),
  }
  // DEBUG_KEY lives in the bundle's constant block, i.e. one scope above the
  // logging block; the extracted body sees it exactly the way the bundle does.
  const factory = new Function('localStorage', 'console', 'DEBUG_KEY', `${logBody}
    return { debugEnabled, logDebug, logWarn, logError }`)
  const api = factory({
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
  }, console, 'dsh-code-explainer:debug')
  return { api, lines }
}

// --- default: silent for debug, loud for warn/error ----------------------
{
  const { api, lines } = buildLogger(new Map())
  api.logDebug('scan', '3 target(s)')
  api.logWarn('scan failed', 'boom')
  api.logError('request', 'HTTP 500')
  check('debug lines are silent while the switch is off',
    lines.every((entry) => entry.level !== 'debug'),
    lines.map((e) => e.level).join(','))
  check('warn reaches the console without a switch',
    lines.some((entry) => entry.level === 'warn' && entry.text.includes('scan failed')),
    'present')
  check('error reaches the console without a switch',
    lines.some((entry) => entry.level === 'error' && entry.text.includes('HTTP 500')),
    'present')
}

// --- switch on: debug lines appear --------------------------------------
{
  const { api, lines } = buildLogger(new Map([['dsh-code-explainer:debug', '1']]))
  api.logDebug('scan', '3 target(s): code=3')
  check('the debug switch turns debug lines on',
    lines.some((entry) => entry.level === 'debug' && entry.text.includes('3 target(s): code=3')),
    lines.length === 0 ? 'nothing logged' : 'present')
  check('every line carries the plugin prefix',
    lines.every((entry) => entry.text.startsWith('[dsh-code-explainer]')),
    'prefixed')
}

// --- a broken localStorage must not break logging ------------------------
{
  const { api, lines } = buildLogger(new Map())
  api.localStorage = undefined
  // debugEnabled catches its own errors; simulate by a throwing store instead.
  const throwing = buildLogger({ getItem() { throw new Error(' SecurityError') } })
  throwing.api.logDebug('scan', 'x')
  throwing.api.logWarn('s', 'y')
  check('a throwing localStorage still lets warn through',
    throwing.lines.some((entry) => entry.level === 'warn'),
    'survived')
}

// --- the switch key matches the documented one ---------------------------
check('the debug key is dsh-code-explainer:debug',
  CLIENT.includes("'dsh-code-explainer:debug'"),
  'DEBUG_KEY')

// --- instrumentation exists at the load-bearing points -------------------
check('the scan reports what it found',
  /logDebug\('scan'/.test(CLIENT), 'scan logDebug')
check('the request path logs cache hits, sends, completions and failures',
  /logDebug\('request'/.test(CLIENT) && /logError\('request'/.test(CLIENT),
  'debug + error')
check('cache-hit and completion lines exist',
  CLIENT.includes('cache hit') && CLIENT.includes('done in '),
  'hit + duration')
check('the request failure path logs at error level',
  /logError\('request'/.test(CLIENT), 'error level')

// --- logging must never reach the model ----------------------------------
const bodyStart = CLIENT.indexOf('body: JSON.stringify({')
const bodyEnd = CLIENT.indexOf('})', bodyStart)
const bodySource = CLIENT.slice(bodyStart, bodyEnd)
check('the request payload carries no log fields',
  !/log(Debug|Warn|Error)|debug/i.test(bodySource) || !bodySource.includes('log'),
  bodySource.includes('log') ? 'log reference inside payload' : 'clean')

// --- Host half: per-request log is opt-in via environment ----------------
check('the Host has a per-request logger',
  HOST.includes('function requestLog('), 'requestLog')
check('it is gated on DSH_CODE_EXPLAINER_LOG=1',
  HOST.includes("process.env.DSH_CODE_EXPLAINER_LOG !== '1'") && HOST.includes('return'),
  'env gate')
check('the gate sits before any logger call',
  HOST.indexOf("DSH_CODE_EXPLAINER_LOG !== '1'") < HOST.indexOf('ctx.logger.info'),
  'ordered')
check('explain logs the request and its outcome',
  HOST.includes('requestLog(ctx, `explain kind=') && HOST.includes('explain ok in ') && HOST.includes('explain FAILED'),
  'start + ok + failed')
check('the Host logger is best-effort too',
  /try \{/.test(HOST.slice(HOST.indexOf('function requestLog('), HOST.indexOf('function requestLog(') + 700)),
  'wrapped')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
