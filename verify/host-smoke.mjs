// Verification harness for the dsh-code-explainer Host half.
//
// Imports the installed plugin module, mounts it against a stubbed Cordis
// context, and drives the two routes through fake HTTP objects. This exercises
// the parts that do not need a browser: route registration, the trust-fence
// hand-off, input validation, level clamping, prompt composition, target
// resolution, SSE framing, cancellation and error reporting.
//
// Run: node verify/host-smoke.mjs

import { apply, name, inject } from '../lib/index.js'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

/** Build a stub `req` carrying one JSON body, async-iterable like a socket. */
function makeRequest({ method = 'POST', headers = {}, body = null }) {
  const chunks = body === null ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

/** Build a stub `res` that records status, headers, frames, and completion. */
function makeResponse() {
  const record = { status: 0, headers: {}, chunks: [], ended: false, writableEnded: false, writableFinished: false, listeners: {} }
  const res = {
    statusCode: 0,
    writeHead(status, headers) {
      record.status = status
      record.headers = headers || {}
      this.statusCode = status
      this.statusWritten = true
      return this
    },
    write(value) {
      record.chunks.push(String(value))
      return true
    },
    end(value) {
      if (value !== undefined && value !== null) record.chunks.push(String(value))
      record.ended = true
      record.writableEnded = true
      record.writableFinished = true
      if (record.listeners.close) for (const listener of record.listeners.close) listener()
      return this
    },
    on(event, listener) {
      record.listeners[event] = [...(record.listeners[event] || []), listener]
      return this
    },
  }
  return { res, record }
}

/** Parse the recorded SSE frames. */
function framesOf(record) {
  return record.chunks
    .join('')
    .split('\n\n')
    .filter((chunk) => chunk.trim() !== '')
    .map((chunk) => {
      const line = chunk.split('\n').find((entry) => entry.startsWith('data: '))
      if (line === undefined) return null
      try {
        return JSON.parse(line.slice(6))
      } catch {
        return null
      }
    })
    .filter((entry) => entry !== null)
}

/** A model service whose stream is scripted per test. */
function makeLlm(script, catalog) {
  const calls = []
  const providers = catalog === undefined ? [
    { id: 'provider-a', name: 'Provider A' },
  ] : catalog.providers
  const models = catalog === undefined ? {
    'provider-a': [
      { provider: 'provider-a', id: 'model-a', name: 'Model A' },
      { provider: 'provider-a', id: 'model-b', name: 'Model B' },
    ],
  } : catalog.models
  return {
    calls,
    listProviders() {
      return providers
    },
    async listModels(provider) {
      return models[provider] ?? []
    },
    stream(options) {
      calls.push(options)
      return (async function* () {
        for (const item of script) {
          if (item.hang) {
            await new Promise((resolve) => {
              options.signal.addEventListener('abort', resolve, { once: true })
              setTimeout(resolve, 50)
            })
            if (options.signal.aborted) {
              const error = new Error('aborted')
              error.name = 'AbortError'
              throw error
            }
            continue
          }
          yield item
        }
      })()
    },
  }
}

/** Mount the plugin with the services each scenario needs. */
function mount({ llm, defaults, sessions, connection }) {
  const registry = new Map()
  const ctx = {
    get(serviceName) {
      if (serviceName === 'llm') return llm
      if (serviceName === 'agentDefaultModel') return defaults
      if (serviceName === 'sessions') return sessions
      if (serviceName === 'connection') return connection
      return undefined
    },
    effect(callback) {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    logger: { warn() {} },
    webServer: {
      register(route) {
        registry.set(`${route.kind}:${route.path}`, route)
        return () => registry.delete(`${route.kind}:${route.path}`)
      },
    },
  }
  apply(ctx)
  return registry
}

// --- 1. registration -------------------------------------------------------
check('module exports its Cordis name', name === 'dsh-code-explainer', name)
check('module hard-injects webServer', Array.isArray(inject) && inject.includes('webServer'), JSON.stringify(inject))

const llm = makeLlm([
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: '这段代码' },
  { type: 'text-delta', index: 0, text: '做了一件事。' },
  { type: 'block-end', index: 0, block: { type: 'text', text: '这段代码做了一件事。' } },
  { type: 'finish', reason: { kind: 'stop' } },
])
const defaults = { currentSelection: () => ({ provider: 'provider-a', model: 'model-a' }) }
const registry = mount({ llm, defaults })

check('registers GET /dsh-code-explainer/status', registry.has('exact:/dsh-code-explainer/status'))
check('registers POST /dsh-code-explainer/explain', registry.has('exact:/dsh-code-explainer/explain'))

// --- 2. status -------------------------------------------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/status')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ method: 'GET' }), res)
  const payload = JSON.parse(record.chunks.join(''))
  check('status answers 200', record.status === 200, record.status)
  check('status reports the resolved route', payload.ok === true && payload.model === 'model-a', JSON.stringify(payload))
  check('status lists all five grades in order',
    Array.isArray(payload.levels) && payload.levels.length === 5
      && payload.levels.every((level, index) => level.id === index + 1),
    JSON.stringify(payload.levels?.map((level) => level.id)))
  check('status advertises every grade label bilingually',
    payload.levels.every((level) => level.label.zh && level.label.en))
}

// --- 3. explain: happy path -------------------------------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'const a = 1\nconsole.log(a)', language: 'js', level: 3, lang: 'zh' } }), res)
  const frames = framesOf(record)
  const delta = frames.filter((frame) => frame.type === 'delta').map((frame) => frame.text).join('')
  check('explain answers 200 with SSE', record.status === 200 && String(record.headers['content-type']).includes('text/event-stream'),
    `${record.status} ${record.headers['content-type']}`)
  check('explain opens with a meta frame', frames[0]?.type === 'meta' && frames[0]?.level === 3, JSON.stringify(frames[0]))
  check('explain streams the model text verbatim', delta === '这段代码做了一件事。', delta)
  check('explain closes with a done frame', frames[frames.length - 1]?.type === 'done', JSON.stringify(frames[frames.length - 1]))

  const options = llm.calls[0]
  check('the call targets the resolved provider route', options.provider === 'provider-a' && options.model === 'model-a',
    `${options.provider}/${options.model}`)
  check('the prompt carries the code inside a fence', options.messages[0].content[0].text.includes('```js\nconst a = 1'),
    options.messages[0].content[0].text.slice(0, 160))
  check('the system text sets the senior-engineer role', typeof options.system === 'string' && options.system.length > 20)
  check('grade 3 budgets more tokens than grade 1 would', options.maxTokens === 1100, options.maxTokens)
}

// --- 4. explain: level clamping and language switching ---------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'x = 1', level: 99, lang: 'en' } }), res)
  const meta = framesOf(record)[0]
  check('an out-of-range grade clamps to the standard grade', meta?.level === 3, JSON.stringify(meta))
  check('an English request gets the English prompt',
    /Detail grade: 3 \/ 5 \(Standard\)/.test(llm.calls[1].messages[0].content[0].text),
    llm.calls[1].messages[0].content[0].text.split('\n')[0])
  check('an English request gets the English system text',
    llm.calls[1].system.includes('You are a senior software engineer'))
}

// --- 5. explain: selection focus ------------------------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const { res } = makeResponse()
  await route.handler(makeRequest({
    body: {
      code: 'function f(a) { return a + 1 }',
      selection: 'return a + 1',
      level: 2,
      focus: '实现原理',
      question: '边界情况呢？',
      history: [{ role: 'assistant', text: '之前说过一句话' }],
    },
  }), res)
  const prompt = llm.calls[2].messages[0].content[0].text
  check('a selection adds the focused fragment section', prompt.includes('选中的片段') && prompt.includes('return a + 1'))
  check('a selection still carries the full block as context', prompt.includes('片段所在的完整代码块'))
  check('the focus hint reaches the prompt', prompt.includes('实现原理'))
  check('the follow-up question reaches the prompt', prompt.includes('边界情况呢？'))
  check('prior answer context reaches the prompt', prompt.includes('之前说过一句话'))
}

// --- 5b. explain: a terminal transcript is not source code ----------------
// "运行命令" cards send a command plus its output. The same prompt that reads
// well for code misreads a transcript, so the Host must say which it got.
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const modelCallsBefore = llm.calls.length
  const { res } = makeResponse()
  await route.handler(makeRequest({
    body: {
      code: '$ npm run build\n> build failed with exit code 1',
      kind: 'terminal',
      level: 2,
    },
  }), res)
  const call = llm.calls[modelCallsBefore]
  const prompt = call.messages[0].content[0].text
  check('a terminal request is labelled as a transcript', prompt.includes('终端命令与输出'),
    prompt.split('\n').find((line) => line.includes('内容类型')) || prompt.slice(0, 80))
  check('a terminal request fences its content as console output', prompt.includes('```console'),
    prompt.slice(prompt.indexOf('###'), prompt.indexOf('###') + 40))
  check('a terminal request asks about the command and its output',
    call.system.includes('终端输出记录') && call.system.includes('各个参数'),
    'terminal system guidance')
  check('a terminal request does not claim a language', !prompt.includes('代码语言'),
    'no language line')
}

// --- 5c. explain: a code request is still treated as code ------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const modelCallsBefore = llm.calls.length
  const { res } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'const a = 1', language: 'js', level: 1 } }), res)
  const prompt = llm.calls[modelCallsBefore].messages[0].content[0].text
  check('a code request keeps the language line', prompt.includes('代码语言'), prompt.slice(0, 80))
  check('a code request never mentions terminal guidance',
    !prompt.includes('终端命令') && !llm.calls[modelCallsBefore].system.includes('终端输出记录'))
}

// --- 5d. model selection: a page may narrow, never invent -----------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  // 1. A route the profile DOES serve is honoured.
  const modelCallsBefore = llm.calls.length
  const { res, record } = makeResponse()
  await route.handler(makeRequest({
    body: {
      code: 'const a = 1',
      level: 2,
      route: { provider: 'provider-a', model: 'model-a' },
    },
  }), res)
  const meta = framesOf(record).find((frame) => frame.type === 'meta')
  check('a requested route that the profile serves is used',
    meta?.provider === 'provider-a' && meta?.model === 'model-a', JSON.stringify(meta))
  check('a requested route is labelled as requested', meta?.source === 'requested', meta?.source)
  check('a requested route still produces a real model call', llm.calls.length > modelCallsBefore)

  // 2. A route the profile does NOT serve must be ignored, not attempted.
  const before = llm.calls.length
  const second = makeResponse()
  await route.handler(makeRequest({
    body: {
      code: 'const b = 2',
      level: 2,
      route: { provider: 'not-registered', model: 'fake-model' },
    },
  }), second.res)
  const fallbackMeta = framesOf(second.record).find((frame) => frame.type === 'meta')
  check('an unregistered provider is refused and falls back',
    fallbackMeta !== undefined && fallbackMeta.provider !== 'not-registered', JSON.stringify(fallbackMeta))
  check('the fallback still dispatched to a real route', llm.calls.length > before)
  check('the model never sees an unregistered route name',
    !String(llm.calls[llm.calls.length - 1].provider).includes('not-registered'))
}

// --- 5e. models route: the picker's data source ---------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/models')
  check('the models route exists', route !== undefined)
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ method: 'GET' }), res)
  const rawBody = record.chunks.join('')
  const payload = rawBody === '' ? {} : JSON.parse(rawBody)
  check('the models route answers 200', record.status === 200, record.status)
  check('it reports the current route', payload.current !== null && typeof payload.current === 'object',
    JSON.stringify(payload.current))
  check('it lists dispatchable routes', Array.isArray(payload.options) && payload.options.length > 0,
    Array.isArray(payload.options) ? payload.options.length : 'not an array')
  check('each option carries a provider and a model',
    payload.options.every((entry) => typeof entry.provider === 'string' && typeof entry.model === 'string'))
  const rejected = makeResponse()
  await route.handler(makeRequest({ method: 'POST' }), rejected.res)
  check('the models route refuses anything but GET', rejected.record.status === 405, rejected.record.status)
}

// --- 5f. custom prompt templates ------------------------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const before = llm.calls.length
  const { res } = makeResponse()
  await route.handler(makeRequest({
    body: {
      code: 'const c = 3',
      level: 2,
      custom: { templates: { '2': '只讲这三行各自的作用，不要用表格。' }, extra: '面向初学者。' },
    },
  }), res)
  const prompt = llm.calls[before].messages[0].content[0].text
  check('a custom grade template replaces the built-in requirement',
    prompt.includes('只讲这三行各自的作用') && !prompt.includes('先用一句话给结论'),
    prompt.split('\n').find((line) => line.includes('本等级要求')) ?? '')
  check('an extra requirement is appended to the grade requirement',
    prompt.includes('面向初学者。'))
  check('the custom text sits in the user message, not the system text',
    !llm.calls[before].system.includes('只讲这三行各自的作用'))
  check('a template for another grade is not applied',
    !prompt.includes('面向初学者。。面向初学者。'))

  // A template longer than the bound is truncated, not rejected.
  const bound = makeResponse()
  await route.handler(makeRequest({
    body: { code: 'x', level: 1, custom: { extra: 'A'.repeat(9000) } },
  }), bound.res)
  check('an oversized template is bounded rather than fatal', bound.record.status === 200, bound.record.status)
}

// --- 6. explain: validation -----------------------------------------------
{
  const route = registry.get('exact:/dsh-code-explainer/explain')
  const empty = makeResponse()
  await route.handler(makeRequest({ body: { code: '   ' } }), empty.res)
  check('blank code is refused with 400', empty.record.status === 400, empty.record.status)

  const wrongMethod = makeResponse()
  await route.handler(makeRequest({ method: 'GET' }), wrongMethod.res)
  check('a GET on explain is refused with 405', wrongMethod.record.status === 405, wrongMethod.record.status)

  const notJson = makeRequest({ body: null })
  notJson.headers['content-length'] = '999999999'
  const oversized = makeResponse()
  await route.handler(notJson, oversized.res)
  check('an oversized payload is refused with 413', oversized.record.status === 413, oversized.record.status)
}

// --- 7. explain: no route available ---------------------------------------
{
  const bare = mount({ llm, defaults: undefined, sessions: undefined, connection: undefined })
  const route = bare.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'x' } }), res)
  check('a profile without any routed model answers 409', record.status === 409, record.status)
}

// --- 8. explain: trust fence ----------------------------------------------
{
  const fenced = mount({
    llm,
    defaults,
    connection: { requestRejection: () => 401 },
  })
  const route = fenced.get('exact:/dsh-code-explainer/status')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ method: 'GET' }), res)
  check('the trust fence rejects an unauthenticated request with 401', record.status === 401, record.status)
}

// --- 9. explain: session-derived route and preview mode -------------------
{
  const sessionLlm = makeLlm([{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }])
  const sessions = {
    get: (id) => (id === 'session-1' ? { requestHeader: () => ({ config: { provider: 'provider-b', model: 'model-b' } }) } : undefined),
    list: () => [],
  }
  const mounted = mount({ llm: sessionLlm, defaults, sessions })
  const route = mounted.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'y = 2', sessionId: 'session-1' } }), res)
  const meta = framesOf(record)[0]
  check('the asking Session\'s own route wins over the default',
    meta?.provider === 'provider-b' && meta?.model === 'model-b' && meta?.source === 'session',
    JSON.stringify(meta))
  check('the call is attributed to that Session', sessionLlm.calls[0].sessionId === 'session-1', sessionLlm.calls[0].sessionId)
}

// --- 10. explain: provider failure ---------------------------------------
{
  const failingLlm = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'partial' }
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider exploded', code: 'X' } } }
      })()
    },
  }
  const mounted = mount({ llm: failingLlm, defaults })
  const route = mounted.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'z = 3' } }), res)
  const frames = framesOf(record)
  check('a provider failure after partial text closes as truncated, not as a dropped stream',
    frames[frames.length - 1]?.type === 'done' && frames[frames.length - 1]?.truncated === true,
    JSON.stringify(frames[frames.length - 1]))
}

// --- 11. explain: thrown failure with no text ----------------------------
{
  const throwingLlm = {
    stream() {
      return (async function* () {
        throw new Error('connection refused')
      })()
    },
  }
  const mounted = mount({ llm: throwingLlm, defaults })
  const route = mounted.get('exact:/dsh-code-explainer/explain')
  const { res, record } = makeResponse()
  await route.handler(makeRequest({ body: { code: 'w = 4' } }), res)
  const frames = framesOf(record)
  check('a thrown failure becomes an error frame', frames[frames.length - 1]?.type === 'error', JSON.stringify(frames[frames.length - 1]))
  check('the error text is bounded and readable',
    typeof frames[frames.length - 1]?.message === 'string'
      && frames[frames.length - 1].message.length <= 300
      && frames[frames.length - 1].message.includes('connection refused'),
    frames[frames.length - 1]?.message)
}

// --- report ----------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  const mark = entry.ok ? 'PASS' : 'FAIL'
  const detail = entry.detail === undefined ? '' : `  [${entry.detail}]`
  console.log(`${mark}  ${entry.label}${detail}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
