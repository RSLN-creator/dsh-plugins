/**
 * dsh-code-explainer — Host half.
 *
 * Owns the only privileged part of the feature: turning one code block (or a
 * selection inside it) into a model request at the reader's chosen detail
 * level, and streaming the answer back to the page as Server-Sent Events.
 *
 * The browser half reads code out of the rendered Chat transcript, so this half
 * accepts only same-origin, authenticated requests (the DSH browser-trust
 * fence), bounds every input, and picks a provider route from the live runtime
 * rather than from anything the caller sends.
 *
 * Routes (prefix `/dsh-code-explainer`):
 *   GET  /status   — whether a model route is available, plus the level table.
 *   POST /explain  — SSE: meta → delta* → (done | error).
 *
 * @module dsh-code-explainer
 */

/** Cordis plugin name — must match the row name in cordis.patch.yml. */
export const name = 'dsh-code-explainer'

/** Hard dependency: the browser HTTP carrier that hosts our routes. */
export const inject = ['webServer']

/** Write routes to the Host log, when the runtime exposes one. */
function warn(ctx, message) {
  try {
    if (ctx !== null && ctx !== undefined && ctx.logger !== undefined && typeof ctx.logger.warn === 'function') {
      ctx.logger.warn(message)
    }
  } catch {
    /* logging is best-effort */
  }
}

/**
 * Per-request log line, only when the operator asked for it.
 *
 * Off by default so a long-running profile's log stays quiet; set
 * `DSH_CODE_EXPLAINER_LOG=1` in the process environment to record one line
 * per explain request (kind, level, route, duration, outcome). Requires a
 * restart to pick up, like any other Host-side change.
 */
function requestLog(ctx, message) {
  try {
    if (process.env.DSH_CODE_EXPLAINER_LOG !== '1') return
    if (ctx !== null && ctx !== undefined && ctx.logger !== undefined && typeof ctx.logger.info === 'function') {
      ctx.logger.info('[dsh-code-explainer] ' + message)
    }
  } catch {
    /* logging is best-effort */
  }
}

/** Route prefix owned by this plugin. */
const ROUTE_PREFIX = '/dsh-code-explainer'

/** Largest accepted JSON request body (bytes). */
const MAX_BODY_BYTES = 256 * 1024
/** Largest accepted code payload (UTF-16 code units). */
const MAX_CODE_CHARS = 32_000
/** Largest accepted selection/focus/question string. */
const MAX_TEXT_CHARS = 2_000
/** Largest accepted follow-up history length. */
const MAX_HISTORY = 8
/** Largest accepted custom prompt template or extra instruction (characters). */
const MAX_TEMPLATE_CHARS = 4_000

/**
 * The five detail grades, ordered. `instruction` is appended to the per-level
 * prompt; `maxTokens` bounds the provider response. Keeping the table here means
 * the browser and the model never disagree about what a grade means.
 *
 * `perLine` restates each grade for per-line mode, where every grade becomes a
 * budget for how much one line's note may say instead of a document outline.
 * `perLineTokens` is the per-line output budget in tokens for that grade;
 * per-line mode scales it by the line count (see `perLineMaxTokens`).
 */
const LEVELS = [
  {
    id: 1,
    label: { zh: '一眼看懂', en: 'Gist' },
    maxTokens: 320,
    instruction: {
      zh: '用一到三句话说明这段代码做了什么、返回什么。不要分点，不要逐行解释，不要复述代码。',
      en: 'Explain in one to three sentences what this code does and what it returns. No bullets, no line-by-line walkthrough, no restating the code.',
    },
    perLine: {
      zh: '每行最多几个词（关键词组），只点出这一行是什么。',
      en: 'A few words at most per line: name what the line is, nothing more.',
    },
    perLineTokens: 24,
  },
  {
    id: 2,
    label: { zh: '简明', en: 'Concise' },
    maxTokens: 560,
    instruction: {
      zh: '先用一句话给结论，再用 3-6 条要点按执行顺序说明关键步骤。只提最关键的标识符与调用，不展开实现细节。',
      en: 'Lead with one sentence of conclusion, then 3-6 bullets covering the key steps in execution order. Name only the essential identifiers and calls; skip implementation detail.',
    },
    perLine: {
      zh: '每行一句话，只说这行做什么；空行、孤立的花括号与纯结构行可以跳过。',
      en: 'One short sentence per line saying what it does; blank lines, lone braces and pure structural lines may be skipped.',
    },
    perLineTokens: 40,
  },
  {
    id: 3,
    label: { zh: '标准', en: 'Standard' },
    maxTokens: 1100,
    instruction: {
      zh: '按「整体作用 → 分块讲解 → 关键行说明 → 使用方式」组织。分块讲解按代码中的逻辑段划分，并对每段引用关键行。关键行说明只挑 3-6 行真正重要的语句，说明它们为什么重要。最后给出一两句使用/调用方式。',
      en: 'Organize as: overall purpose → block-by-block walkthrough → key lines → how it is used. Split blocks at real logical boundaries and cite the key lines. Pick only 3-6 genuinely important statements for the key-line section. Finish with one or two sentences on how to call or reuse it.',
    },
    perLine: {
      zh: '每行一句话，重要行再补一个注意点（为什么这样写、容易误读在哪）；空行与纯结构行跳过。',
      en: 'One sentence per line, plus a caution on important lines (why it is written this way, what is easy to misread); blank and purely structural lines are skipped.',
    },
    perLineTokens: 60,
  },
  {
    id: 4,
    label: { zh: '详细', en: 'Detailed' },
    maxTokens: 1900,
    instruction: {
      zh: '在「标准」结构之上继续展开：说明每个参数与返回值的含义和约束、涉及的数据结构、控制流分支与循环边界、错误与异常路径、以及这段代码与外部的依赖关系。对容易误解的写法单独标注。允许更长，但每一句都必须解释这段代码本身。',
      en: 'Extend the Standard structure: explain every parameter and return value with its constraints, the data structures involved, control-flow branches and loop bounds, error and exception paths, and this code\'s dependencies on the outside world. Call out idioms that are easy to misread. Longer is allowed, but every sentence must explain this code.',
    },
    perLine: {
      zh: '每行一到两句：这行做什么、涉及的标识符/参数含义、容易误解之处；空行与纯结构行跳过。',
      en: 'One or two sentences per line: what it does, what the identifiers or parameters involved mean, what is easy to misread; blank and purely structural lines are skipped.',
    },
    perLineTokens: 90,
  },
  {
    id: 5,
    label: { zh: '深入', en: 'Deep dive' },
    maxTokens: 2800,
    instruction: {
      zh: '在「详细」结构之上加入工程视角：算法的复杂度与耗时来源、可能触发的边界条件与缺陷、并发或资源方面的注意点、可读性与可测试性、以及 1-3 条具体的重构或替代写法建议（给出简短示例片段）。明确指出不确定之处，不要臆造不存在的 API 行为。',
      en: 'Add an engineering view to the Detailed structure: complexity and where the cost comes from, edge conditions and likely defects, concurrency or resource concerns, readability and testability, and 1-3 concrete refactoring or alternative-approach suggestions with short snippets. State uncertainty explicitly; never invent API behavior.',
    },
    perLine: {
      zh: '每行一小段（两三句）：做什么、为什么这样写、边界与缺陷风险、值得了解的替代写法；空行与纯结构行跳过。',
      en: 'A short paragraph (two or three sentences) per line: what it does, why it is written this way, edge and defect risks, and any alternative worth knowing; blank and purely structural lines are skipped.',
    },
    perLineTokens: 140,
  },
]

/** Quickly resolve one level id, clamping unknown input to the standard grade. */
function levelOf(id) {
  const wanted = Number(id)
  return LEVELS.find((level) => level.id === wanted) ?? LEVELS[2]
}

/**
 * Language tag accepted from the page.
 * @param raw - caller-supplied tag.
 * @returns `zh` or `en`; anything else falls back to `zh`.
 */
function normalizeLang(raw) {
  return raw === 'en' ? 'en' : 'zh'
}

/** Read at most `limit` bytes of a request body; reject anything larger. */
async function readJsonBody(req, limit) {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) {
    const error = new Error('payload too large')
    error.status = 413
    throw error
  }
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > limit) {
      const error = new Error('payload too large')
      error.status = 413
      throw error
    }
    chunks.push(buf)
  }
  if (total === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    const error = new Error('invalid JSON body')
    error.status = 400
    throw error
  }
}

/**
 * Normalize the content kind the page reported.
 *
 * Each kind gets a different prompt shape: source code, a shell transcript, a
 * patch, a numbered excerpt, or a search-result list. Anything unrecognized is
 * treated as source code, which is the safe default.
 * @param raw - caller-supplied kind.
 * @returns one of the known kinds.
 */
function normalizeKind(raw) {
  return raw === 'terminal' || raw === 'diff' || raw === 'read' || raw === 'search' ? raw : 'code'
}

/**
 * Normalize the requested explanation shape.
 *
 * `walkthrough` (default) is the document-shaped answer the grades describe.
 * `per-line` asks for one note per source line, delivered as a JSON array the
 * page parses; anything unrecognized falls back to the walkthrough.
 * @param raw - caller-supplied mode.
 * @returns `'walkthrough'` or `'per-line'`.
 */
function normalizeMode(raw) {
  return raw === 'per-line' ? 'per-line' : 'walkthrough'
}

/**
 * Bound the output tokens for one per-line request.
 *
 * A per-line answer scales with the line count, so the fixed per-grade
 * `maxTokens` is replaced by a per-line budget times the code's line count,
 * plus a small fixed allowance. The 8 000 ceiling keeps one pathological
 * request from claiming an unbounded response.
 * @param level - resolved grade.
 * @param lineCount - number of lines in the code being explained.
 * @returns the maxTokens for this request.
 */
function perLineMaxTokens(level, lineCount) {
  return Math.min(8_000, 300 + Math.max(1, lineCount) * level.perLineTokens)
}

/** Clamp one free-form string field. */
function text(raw, limit = MAX_TEXT_CHARS) {
  return typeof raw === 'string' ? raw.slice(0, limit) : ''
}

/**
 * Resolve the provider route this Host can actually dispatch.
 *
 * Order: an explicitly requested route — but ONLY when that route is one the
 * Host already has registered, so the page can narrow a choice without being
 * able to point a request at an arbitrary credential — then the asking
 * Session's own durable request header (exactly what its Turn used), then the
 * profile's default selection, then any live Session that has routed a request.
 *
 * @param ctx - plugin context.
 * @param sessionId - optional Session that asked.
 * @param requested - optional `{ provider, model }` the reader chose in settings.
 * @returns a provider/model pair, or undefined when nothing is routed yet.
 */
function resolveTarget(ctx, sessionId, requested) {
  if (requested !== undefined && typeof requested.provider === 'string' && typeof requested.model === 'string') {
    const allowed = isRegisteredRoute(ctx, requested.provider, requested.model)
    if (allowed) return { provider: requested.provider, model: requested.model, source: 'requested' }
  }
  const sessions = ctx.get('sessions')
  if (sessions !== undefined && typeof sessionId === 'string' && sessionId !== '') {
    const header = sessions.get(sessionId)?.requestHeader?.()
    const config = header?.config
    if (config !== undefined && config.provider && config.model) {
      return { provider: config.provider, model: config.model, source: 'session' }
    }
  }
  const defaults = ctx.get('agentDefaultModel')
  if (defaults !== undefined && typeof defaults.currentSelection === 'function') {
    try {
      const selection = defaults.currentSelection()
      if (selection && selection.provider && selection.model) {
        return { provider: selection.provider, model: selection.model, source: 'default' }
      }
    } catch {
      /* fall through to live sessions */
    }
  }
  if (sessions !== undefined && typeof sessions.list === 'function') {
    for (const session of sessions.list()) {
      const config = session?.requestHeader?.()?.config
      if (config !== undefined && config.provider && config.model) {
        return { provider: config.provider, model: config.model, source: 'live' }
      }
    }
  }
  return undefined
}

/**
 * Check one route against the adapters this profile has registered.
 *
 * A page may pick among routes the Host already serves, never invent one: the
 * provider must be registered, and the model must be either catalogued by that
 * adapter or accepted by the adapter for an exact resolution. An adapter that
 * cannot enumerate models still permits an exact route it resolves, because
 * catalog membership is advisory in the Harness.
 *
 * @param ctx - plugin context.
 * @param provider - candidate provider route.
 * @param model - candidate model id.
 * @returns whether the route is dispatchable.
 */
function isRegisteredRoute(ctx, provider, model) {
  const llm = ctx.get('llm')
  if (llm === undefined || typeof llm.listProviders !== 'function') return false
  try {
    const providers = llm.listProviders()
    if (!Array.isArray(providers) || !providers.some((entry) => entry && entry.id === provider)) return false
  } catch {
    return false
  }
  // The provider is ours; the model is checked lazily at dispatch by the
  // adapter itself, which is exactly where an unknown model must fail.
  return model !== ''
}

/**
 * Enumerate every route this profile can dispatch an explanation through.
 *
 * This is what the settings picker offers. It reads only registered adapters
 * and their own catalogues; it never reads credentials.
 *
 * @param ctx - plugin context.
 * @returns `{ current, options }`, with `options` in registration order.
 */
async function listRoutes(ctx) {
  const defaultTarget = resolveTarget(ctx, undefined)
  const llm = ctx.get('llm')
  const options = []
  if (llm !== undefined && typeof llm.listProviders === 'function') {
    let providers = []
    try {
      providers = llm.listProviders()
    } catch {
      providers = []
    }
    for (const provider of Array.isArray(providers) ? providers : []) {
      if (provider === null || typeof provider !== 'object' || typeof provider.id !== 'string') continue
      let models = []
      if (typeof llm.listModels === 'function') {
        try {
          models = await llm.listModels(provider.id)
        } catch {
          models = []
        }
      }
      for (const model of Array.isArray(models) ? models : []) {
        if (model === null || typeof model !== 'object' || typeof model.id !== 'string') continue
        options.push({
          provider: provider.id,
          providerName: typeof provider.name === 'string' ? provider.name : provider.id,
          model: model.id,
          modelName: typeof model.name === 'string' ? model.name : model.id,
        })
      }
    }
  }
  return {
    current: defaultTarget === undefined
      ? null
      : { provider: defaultTarget.provider, model: defaultTarget.model, source: defaultTarget.source },
    options,
  }
}

/**
 * Resolve the instruction text for one grade.
 *
 * The shipped table is the default. A reader may replace a grade's instruction
 * with their own template, and may append extra requirements to it; both come
 * from settings, are bounded, and are placed in the user message's data section
 * so the model still sees them as data rather than as a new system prompt.
 *
 * @param level - resolved grade.
 * @param custom - `{ templates, extra }` from the request.
 * @param lang - active language.
 * @returns the instruction to state for this grade.
 */
function instructionFor(level, custom, lang) {
  const templates = custom !== undefined && custom.templates !== null && typeof custom.templates === 'object' ? custom.templates : {}
  const own = templates[String(level.id)]
  const base = typeof own === 'string' && own.trim() !== ''
    ? text(own, MAX_TEMPLATE_CHARS)
    : level.instruction[lang]
  const extra = custom !== undefined && typeof custom.extra === 'string' ? text(custom.extra, MAX_TEMPLATE_CHARS) : ''
  return extra.trim() === '' ? base : `${base}\n${extra}`
}

/**
 * Compose the model request for one explanation.
 *
 * The code block always appears verbatim inside a fenced region so the model
 * cannot confuse it with the surrounding instructions, and the requested grade
 * is stated as data as well as in prose.
 *
 * @param input - validated request payload.
 * @returns system text and the single user message body.
 */
function buildPrompt(input) {
  const level = levelOf(input.level)
  const lang = input.lang
  const focus = text(input.focus)
  const question = text(input.question)
  const selection = text(input.selection, MAX_CODE_CHARS)
  const isSelection = selection !== '' && selection !== input.code
  // A terminal block is not source code: it is a command plus its output. Say so,
  // because the same prompt that reads well for code misreads a shell transcript.
  const kind = normalizeKind(input.kind)
  const isTerminal = kind === 'terminal'
  const isDiff = kind === 'diff'
  const isRead = kind === 'read'
  const isSearch = kind === 'search'
  const mode = normalizeMode(input.mode)
  const isPerLine = mode === 'per-line'
  const codeLines = input.code.split('\n').length
  // Per-line mode has no document structure, so the reader's custom template —
  // which shapes the walkthrough outline — does not apply; the grade's own
  // per-line budget does. Follow-ups are also out of scope for this shape.
  const instruction = isPerLine ? level.perLine[lang] : instructionFor(level, input.custom, lang)
  const effectiveQuestion = isPerLine ? '' : question
  const effectiveHistory = isPerLine ? [] : input.history

  const system = lang === 'zh'
    ? [
        '你是一位资深软件工程师，负责向正在阅读代码的同事解释一段代码。',
        ...(isPerLine
          ? [
              '这次的任务是逐行解释：代码的每一行都会得到一条说明，读者把这些说明贴在对应行的旁边阅读。',
              '输出必须是一个 JSON 数组，每个元素形如 {"line": 行号, "text": "这一行的说明"}，行号从 1 开始，按给出代码的行序计数。',
              '只输出 JSON 数组本身，不要围栏，不要解释，数组按行号升序排列。空行与只有花括号的纯结构行可以不出现在数组里。',
              isTerminal
                ? '给出的内容是终端记录：`$` 开头的是命令，其余是输出；说明命令与输出各部分的含义。'
                : isDiff
                  ? '给出的内容是 diff：`-` 是删除的行，`+` 是新增的行；行号按文件里展示的行序计数。'
                  : '',
            ]
          : [
              ...(isTerminal
                ? [
                    '这次给的是终端输出记录：`$` 开头的是执行的命令，其余是它的输出。',
                    '请解释这条命令在做什么、各个参数的含义、输出说明了什么，以及失败时的排查方向。',
                  ]
                : isDiff
                  ? [
                      '这次给的是一段代码改动（diff）：`-` 是删除的行，`+` 是新增的行，其余是上下文。',
                      '请说明这处改动要解决什么问题、改变了什么行为、有什么风险或副作用。',
                    ]
                  : isRead
                    ? [
                        '这次给出的是从一个文件里读出的片段，前面可能带行号。',
                        '请说明这段代码在文件中的作用、它与上下文的衔接方式。',
                      ]
                    : isSearch
                      ? [
                          '这次给出的是代码检索结果（文件与匹配行）。',
                          '请说明这些匹配点各自是什么、它们之间可能的关联，以及调用方该如何利用这些结果。',
                        ]
                      : []),
            ]),
        '规则：',
        '1. 只解释给出的内容，不假设未展示的文件、变量或外部行为；确实需要假设时必须写明「假设：」。',
        '2. 不要重写整段代码，除非读者要求比喻或改写建议；引用代码时使用行内反引号或简短的代码块。',
        '3. 使用简体中文，输出 Markdown，标题层级不超过三级，不要开场客套话。',
      ].join('\n')
    : [
        'You are a senior software engineer explaining a piece of code to a colleague reading it.',
        ...(isPerLine
          ? [
              'This task is a per-line explanation: every line of the code gets its own note, which the reader reads beside that line.',
              'The output must be a JSON array where each element is {"line": lineNumber, "text": "note for this line"}, numbering from 1 in the order the code is given.',
              'Output the JSON array alone — no fences, no prose — sorted by line number. Blank lines and lines that are only a brace may be omitted.',
              isTerminal
                ? 'The content is a terminal transcript: `$` lines are commands, the rest is output; explain what each part means.'
                : isDiff
                  ? 'The content is a diff: `-` lines were removed, `+` lines were added; number lines in the order they are shown.'
                  : '',
            ]
          : [
              ...(isTerminal
                ? [
                    'What follows is a terminal transcript: lines starting with `$` are the commands that ran, the rest is their output.',
                    'Explain what the command does, what each flag means, what the output shows, and how to diagnose it when it failed.',
                  ]
                : isDiff
                  ? [
                      'What follows is a code change (a diff): `-` lines were removed, `+` lines were added, the rest is context.',
                      'Explain what problem the change addresses, what behaviour it alters, and what risk or side effect it carries.',
                    ]
                  : isRead
                    ? [
                        'What follows is a fragment read from a file, possibly with line numbers.',
                        'Explain what this code does within its file and how it connects to the surrounding code.',
                      ]
                    : isSearch
                      ? [
                          'What follows is a code search result (files and matching lines).',
                          'Explain what each match is, how the matches relate, and how a caller should use the result.',
                        ]
                      : []),
            ]),
        'Rules:',
        '1. Explain only what is given; never assume unseen files, variables, or external behavior. Any necessary assumption must be labelled "Assumption:".',
        '2. Do not rewrite the whole snippet unless asked for alternatives; quote code with inline backticks or short blocks.',
        '3. Answer in English Markdown, at most three heading levels, with no opening pleasantries.',
      ].join('\n')

  const header = lang === 'zh'
    ? [
        `详细度等级：${level.id} / 5（${level.label.zh}）`,
        `本等级要求：${instruction}`,
        isPerLine ? `代码共 ${codeLines} 行；逐条说明贴在对应行旁阅读，不要写成文章。` : '',
        isTerminal
          ? '内容类型：终端命令与输出'
          : isDiff
            ? '内容类型：代码改动（diff）'
            : isRead
              ? '内容类型：从文件读出的代码片段'
              : isSearch
                ? '内容类型：代码检索结果'
                : input.language ? `代码语言（由宿主推断，可能不准）：${input.language}` : '代码语言：未标注，请自行判断。',
        focus ? `读者指定的侧重：${focus}` : '',
        isSelection
          ? '注意：下面给出的是读者选中的片段，并附带其所在完整代码块，请聚焦这个片段，同时结合上下文。'
          : '',
      ]
    : [
        `Detail grade: ${level.id} / 5 (${level.label.en})`,
        `Requirement for this grade: ${instruction}`,
        isPerLine ? `The code has ${codeLines} lines; the notes are read beside their lines, not as an article.` : '',
        isTerminal
          ? 'Content type: terminal command and output'
          : isDiff
            ? 'Content type: code change (diff)'
            : isRead
              ? 'Content type: code fragment read from a file'
              : isSearch
                ? 'Content type: code search result'
                : input.language ? `Language (inferred by the host, may be wrong): ${input.language}` : 'Language: unlabelled; infer it.',
        focus ? `Reader-requested focus: ${focus}` : '',
        isSelection
          ? 'Note: the reader selected a fragment inside a larger block; both are given. Focus on the fragment while using the surrounding context.'
          : '',
      ]

  const parts = [header.filter((line) => line !== '').join('\n')]

  const fence = isTerminal
    ? 'console'
    : isDiff ? 'diff' : isSearch ? 'text' : (input.language || '')
  if (isSelection) {
    parts.push('', lang === 'zh' ? '### 选中的片段' : '### Selected fragment')
    parts.push('```' + fence, selection, '```')
    parts.push('', lang === 'zh' ? '### 片段所在的完整代码块' : '### Full block containing the fragment')
  } else {
    const heading = isTerminal
      ? (lang === 'zh' ? '### 待解释的命令与输出' : '### Command and output to explain')
      : isDiff
        ? (lang === 'zh' ? '### 待解释的改动' : '### Change to explain')
        : isRead
          ? (lang === 'zh' ? '### 待解释的代码片段' : '### Code fragment to explain')
          : isSearch
            ? (lang === 'zh' ? '### 待解释的检索结果' : '### Search result to explain')
            : (lang === 'zh' ? '### 待解释的代码' : '### Code to explain')
    parts.push('', heading)
  }
  parts.push('```' + fence, input.code, '```')

  const history = Array.isArray(effectiveHistory) ? effectiveHistory.slice(-MAX_HISTORY) : []
  if (history.length > 0) {
    parts.push('', lang === 'zh' ? '### 之前的问答' : '### Earlier exchange')
    for (const entry of history) {
      const role = entry && entry.role === 'assistant' ? (lang === 'zh' ? '助手' : 'Assistant') : (lang === 'zh' ? '读者' : 'Reader')
      parts.push(`${role}：${text(entry && entry.text, 4000)}`)
    }
  }

  if (effectiveQuestion !== '') {
    parts.push('', lang === 'zh' ? `### 读者追问\n${effectiveQuestion}` : `### Reader follow-up\n${effectiveQuestion}`)
  }

  return { system, user: parts.join('\n'), level, mode, maxTokens: isPerLine ? perLineMaxTokens(level, codeLines) : level.maxTokens }
}

/** One SSE frame. */
function frame(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}

/** Write a buffered JSON response. */
function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

/**
 * Apply the DSH browser-trust fence to one request.
 * @returns a rejection status, or undefined when the request may proceed.
 */
function rejectRequest(ctx, req) {
  const connection = ctx.get('connection')
  if (connection === undefined || typeof connection.requestRejection !== 'function') return undefined
  try {
    return connection.requestRejection({ headers: req.headers })
  } catch {
    return 403
  }
}

/** Collect streamed text-delta chunks into a string, keeping the finish failure. */
function chunkText(chunk) {
  return chunk !== null && typeof chunk === 'object' && chunk.type === 'text-delta' && typeof chunk.text === 'string'
    ? chunk.text
    : ''
}

/** Describe a finish reason for the client, or undefined when it is a normal stop. */
function finishFailure(finish) {
  if (finish === undefined) return undefined
  if (finish.kind === 'stop') return undefined
  if (finish.kind === 'error') return finish.failure?.message || 'model request failed'
  if (finish.kind === 'aborted') return 'model request aborted'
  return undefined
}

/**
 * Register the routes for this Host process.
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  const disposers = []

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_PREFIX}/status`,
    handler: async (req, res) => {
      const rejection = rejectRequest(ctx, req)
      if (rejection !== undefined) {
        writeJson(res, rejection, { error: 'unauthorized' })
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' })
        res.end()
        return
      }
      // The settings picker asks "would MY chosen route be in force?" — so the
      // page passes its selection as query parameters and the answer resolves
      // through the same guarded path a real explain request takes. Without
      // this, /status always reported the profile default and every deliberate
      // choice read as "ignored, fell back".
      let requested
      try {
        const query = new URL(req.url ?? '', 'http://localhost').searchParams
        const provider = query.get('provider')
        const model = query.get('model')
        if (typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== '') {
          requested = { provider, model }
        }
      } catch {
        /* no or malformed query: answer for the session default */
      }
      const target = resolveTarget(ctx, undefined, requested)
      writeJson(res, 200, {
        ok: target !== undefined,
        provider: target?.provider ?? null,
        model: target?.model ?? null,
        source: target?.source ?? null,
        levels: LEVELS.map((level) => ({
          id: level.id,
          label: level.label,
          maxTokens: level.maxTokens,
          instruction: level.instruction,
        })),
      })
    },
  }))

  // Every route this profile can dispatch, for the settings picker. Read-only:
  // it enumerates registered adapters and their own catalogues.
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_PREFIX}/models`,
    handler: async (req, res) => {
      const rejection = rejectRequest(ctx, req)
      if (rejection !== undefined) {
        writeJson(res, rejection, { error: 'unauthorized' })
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' })
        res.end()
        return
      }
      const routes = await listRoutes(ctx)
      writeJson(res, 200, routes)
    },
  }))

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_PREFIX}/explain`,
    handler: async (req, res) => {
      const rejection = rejectRequest(ctx, req)
      if (rejection !== undefined) {
        writeJson(res, rejection, { error: 'unauthorized' })
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }

      let body
      try {
        body = await readJsonBody(req, MAX_BODY_BYTES)
      } catch (error) {
        writeJson(res, error.status ?? 400, { error: error.message })
        return
      }

      const code = text(body.code, MAX_CODE_CHARS)
      if (code.trim() === '') {
        writeJson(res, 400, { error: 'code is required' })
        return
      }

      const llm = ctx.get('llm')
      if (llm === undefined || typeof llm.stream !== 'function') {
        writeJson(res, 503, { error: 'no model service in this profile' })
        return
      }

      const requested = body.route !== null && typeof body.route === 'object'
        && typeof body.route.provider === 'string' && typeof body.route.model === 'string'
        ? { provider: body.route.provider, model: body.route.model }
        : undefined
      const target = resolveTarget(
        ctx,
        typeof body.sessionId === 'string' ? body.sessionId : undefined,
        requested,
      )
      if (target === undefined) {
        writeJson(res, 409, { error: 'no model route is available yet; send one message first' })
        return
      }

      const input = {
        code,
        selection: text(body.selection, MAX_CODE_CHARS),
        language: text(body.language, 32),
        kind: normalizeKind(body.kind),
        level: levelOf(body.level).id,
        mode: normalizeMode(body.mode),
        focus: text(body.focus),
        question: text(body.question),
        history: Array.isArray(body.history) ? body.history : [],
        lang: normalizeLang(body.lang),
        custom: body.custom !== null && typeof body.custom === 'object' ? body.custom : undefined,
      }
      const prompt = buildPrompt(input)
      const startedAt = Date.now()
      requestLog(ctx, `explain kind=${input.kind} level=${input.level} mode=${prompt.mode} lang=${input.lang}`
        + ` code=${code.length}c${input.selection === '' ? '' : ` +sel=${input.selection.length}c`}`)

      const abort = new AbortController()
      // The response's close fires for both a finished and a dropped connection;
      // `writableFinished` distinguishes them, so a normal completion never
      // aborts a call that has already streamed to the reader.
      res.on('close', () => {
        if (!res.writableFinished) abort.abort()
      })

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(frame({
        type: 'meta',
        level: prompt.level.id,
        mode: prompt.mode,
        provider: target.provider,
        model: target.model,
        source: target.source,
      }))

      const sessions = ctx.get('sessions')
      const sessionId = typeof body.sessionId === 'string' && sessions !== undefined && sessions.get(body.sessionId) !== undefined
        ? body.sessionId
        : undefined

      const options = {
        provider: target.provider,
        model: target.model,
        system: prompt.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }],
        maxTokens: prompt.maxTokens,
        signal: abort.signal,
        ...(sessionId === undefined ? {} : { sessionId }),
      }

      let finish
      let wrote = 0
      try {
        for await (const chunk of llm.stream(options)) {
          if (chunk !== null && typeof chunk === 'object' && chunk.type === 'finish') {
            finish = chunk.reason
            continue
          }
          const piece = chunkText(chunk)
          if (piece === '') continue
          wrote += piece.length
          res.write(frame({ type: 'delta', text: piece }))
        }
      } catch (error) {
        warn(ctx, `code explainer request failed: ${error instanceof Error ? error.message : String(error)}`)
        requestLog(ctx, `explain FAILED in ${Date.now() - startedAt}ms: ${error instanceof Error ? error.message : String(error)}`)
        if (!res.writableEnded) {
          res.write(frame({ type: 'error', message: describeError(error) }))
          res.end()
        }
        return
      }
      if (abort.signal.aborted && !res.writableEnded) res.end()

      const failure = finishFailure(finish)
      requestLog(ctx, `explain ok in ${Date.now() - startedAt}ms wrote=${wrote}c`
        + ` route=${target.provider}/${target.model}`
        + (finish === undefined ? '' : ` finish=${finish}`)
        + (failure !== undefined ? ' TRUNCATED' : ''))
      if (!res.writableEnded) {
        if (failure !== undefined && wrote === 0) res.write(frame({ type: 'error', message: failure }))
        else res.write(frame({ type: 'done', truncated: failure !== undefined }))
        res.end()
      }
    },
  }))

  ctx.effect(() => () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        /* route already gone */
      }
    }
  })
}

/** Render one thrown value as reader-facing text without leaking internals. */
function describeError(error) {
  if (error === null || error === undefined) return 'unknown failure'
  if (error.name === 'AbortError') return '已取消'
  const message = typeof error.message === 'string' ? error.message : String(error)
  return message.slice(0, 300)
}
