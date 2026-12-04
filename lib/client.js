// dsh-code-explainer — Client half (ModuleLoader bundle).
//
// Where code blocks appear — verified against the installed renderer:
//
// Every fence in the Harness goes through ONE shared primitive
// (`MarkdownText` / `CodeBlock`), so the same markers appear in all eight places
// a code block can be rendered: the assistant reply, reasoning content,
// compaction summaries, the Trajectory panel (messages, system prompt, tool
// payloads), Tool call details, the Plan preview, the right-sidebar document
// preview, and the preset guide dialog. Each block publishes
//   - `[data-code-block-banner]`  the header row (language + shipped actions)
//   - `[data-code-block-content]` the code viewport
//   - `[data-line-numbers]`       the block card wrapper (numbered layout)
//
// What this adds:
//
//   A PERSISTENT, ALWAYS-VISIBLE control under every code block — not a hover
//   reveal, and not injected into the host's React tree (mutating nodes React
//   owns risks removeChild crashes). The controls render inside `shell.overlay`,
//   the sanctioned floating seat, and are positioned from each block's own
//   rectangle: a pill that reads "解释" and toggles to "收起解释" while that
//   block's explanation is open. A throttled scan re-measures on scroll,
//   resize and DOM mutations, so blocks rendered later (streaming replies,
//   panel switches, virtualized rows) get a control too.
//
//   A reading panel anchored beside its block: five adjustable detail grades
//   with per-grade caching, focus chips, free-form follow-up, copy, drag and
//   resize, and durable preferences.
//
//   A right-click menu on block-level code (explain the block or the selected
//   fragment, or copy), and `Alt+E` for the block at the reading position.
//
// Model access lives in the Host half; this file only talks to
// `/dsh-code-explainer/*` with the page's own same-origin credentials.

window.__ModuleLoader__.load({
  id: 'dsh-code-explainer',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    // The official primitives ship in the platform's frozen module table, so
    // explanation bodies can render with the SAME Markdown pipeline the chat
    // uses — GFM tables, links, math, highlighted code — pixel-identical to
    // the official interface. When the table lacks it (older host, test
    // doubles), the local mini renderer below stands in.
    let OfficialMarkdownText = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      if (primitives !== null && typeof primitives.MarkdownText === 'function') {
        OfficialMarkdownText = primitives.MarkdownText
      }
    } catch {
      /* not in this platform table: the local renderer renders */
    }

    /** Localized chrome for the official renderer, cached per language so the
     * memoized component does not re-render on every parent commit. */
    const markdownLabelsCache = {}
    function markdownLabelsOf(lang) {
      if (markdownLabelsCache[lang] === undefined) {
        const copy = COPY[lang]
        markdownLabelsCache[lang] = {
          code: { copyLabel: copy.copy, copiedLabel: copy.copied },
          footnotes: copy.footnoteLabel,
        }
      }
      return markdownLabelsCache[lang]
    }

    /** Route prefix served by this bundle's Host half. */
    const ROUTE = '/dsh-code-explainer'
    /** localStorage key for durable reader preferences. */
    const STORAGE_KEY = 'dsh-code-explainer:v1'
    /** localStorage key for the developer log switch ('1' = debug lines visible). */
    const DEBUG_KEY = 'dsh-code-explainer:debug'
    /** Attribute marking this plugin's own controls. */
    const OWN = 'data-dce'

    // ---- logging ----------------------------------------------------------
    //
    // warn/error always reach the console; debug/info stay silent unless the
    // developer switch is on (localStorage[DEBUG_KEY] === '1'), so a normal
    // reader's console stays clean and the switch survives reloads.

    function debugEnabled() {
      try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_KEY) === '1'
      } catch {
        return false
      }
    }

    function emit(level, scope, detail) {
      try {
        const line = '[dsh-code-explainer] ' + scope + (detail === undefined ? '' : ' — ' + detail)
        if (level === 'error' && typeof console.error === 'function') console.error(line)
        else if (level === 'warn' && typeof console.warn === 'function') console.warn(line)
        else if (level === 'info' && typeof console.info === 'function') console.info(line)
        else if (typeof console.debug === 'function') console.debug(line)
      } catch {
        /* logging is best-effort */
      }
    }

    function logDebug(scope, detail) {
      if (debugEnabled()) emit('debug', scope, detail)
    }

    function logWarn(scope, detail) {
      emit('warn', scope, detail)
    }

    function logError(scope, detail) {
      emit('error', scope, detail)
    }

    /** The five detail grades; labels mirror the Host table so the UI can paint first. */
    const LEVELS = [
      { id: 1, zh: '一眼', en: 'Gist', instruction: { zh: '用一到三句话说明这段代码做了什么、返回什么。不要分点，不要逐行解释，不要复述代码。', en: 'Explain in one to three sentences what this code does and what it returns. No bullets, no line-by-line walkthrough, no restating the code.' } },
      { id: 2, zh: '简明', en: 'Brief', instruction: { zh: '先用一句话给结论，再用 3-6 条要点按执行顺序说明关键步骤。只提最关键的标识符与调用，不展开实现细节。', en: 'Lead with one sentence of conclusion, then 3-6 bullets covering the key steps in execution order. Name only the essential identifiers and calls; skip implementation detail.' } },
      { id: 3, zh: '标准', en: 'Std', instruction: { zh: '按「整体作用 → 分块讲解 → 关键行说明 → 使用方式」组织。分块讲解按代码中的逻辑段划分，并对每段引用关键行。关键行说明只挑 3-6 行真正重要的语句，说明它们为什么重要。最后给出一两句使用/调用方式。', en: 'Organize as: overall purpose → block-by-block walkthrough → key lines → how it is used. Split blocks at real logical boundaries and cite the key lines. Pick only 3-6 genuinely important statements for the key-line section. Finish with one or two sentences on how to call or reuse it.' } },
      { id: 4, zh: '详细', en: 'Detail', instruction: { zh: '在「标准」结构之上继续展开：说明每个参数与返回值的含义和约束、涉及的数据结构、控制流分支与循环边界、错误与异常路径、以及这段代码与外部的依赖关系。对容易误解的写法单独标注。', en: 'Extend the Standard structure: explain every parameter and return value with its constraints, the data structures involved, control-flow branches and loop bounds, error and exception paths, and this code\'s dependencies on the outside world. Call out idioms that are easy to misread.' } },
      { id: 5, zh: '深入', en: 'Deep', instruction: { zh: '在「详细」结构之上加入工程视角：算法的复杂度与耗时来源、可能触发的边界条件与缺陷、并发或资源方面的注意点、可读性与可测试性、以及 1-3 条具体的重构或替代写法建议。明确指出不确定之处。', en: 'Add an engineering view to the Detailed structure: complexity and where the cost comes from, edge conditions and likely defects, concurrency or resource concerns, readability and testability, and 1-3 concrete refactoring suggestions. State uncertainty explicitly.' } },
    ]

    /** Focus chips; their labels become the request's `focus` hint. */
    const FOCUS = [
      { key: 'mechanism', zh: '实现原理', en: 'How it works' },
      { key: 'flow', zh: '执行顺序', en: 'Execution order' },
      { key: 'api', zh: '参数与返回', en: 'Inputs & outputs' },
      { key: 'edge', zh: '边界与错误', en: 'Edges & errors' },
      { key: 'perf', zh: '性能', en: 'Performance' },
      { key: 'usage', zh: '怎么调用', en: 'How to call it' },
      { key: 'rewrite', zh: '改进建议', en: 'Improvements' },
    ]

    /** UI copy for both languages. */
    const COPY = {
      zh: {
        title: '代码解释',
        level: '详细度',
        levelAria: '调整解释的详细度',
        focus: '侧重',
        focusHint: '可选，切换会重新解释',
        followup: '追问这段代码…（Enter 发送）',
        send: '追问',
        copy: '复制解释',
        copied: '已复制',
        regenerate: '重新生成',
        close: '关闭',
        streaming: '正在生成',
        empty: '选择详细度开始解释',
        failed: '解释失败',
        retry: '重试',
        selection: '解释选中片段',
        blockAction: '解释这段代码',
        copyCode: '复制代码',
        codeLabel: '代码',
        inlineLabel: '行内代码',
        lines: (n) => `${n} 行`,
        shortcutHint: 'Alt+E 解释光标所在代码块 · Esc 关闭 · 数字 1-5 切换详细度',
        resize: '拖动调整大小',
        cancel: '停止',
        asked: '追问',
        tabEmpty: '在对话里点任意代码块的「解释」，内容会出现在这里。',
        seatLabel: '展开方式',
        seatFloat: '悬浮窗（贴着代码）',
        seatSidebar: '右侧栏标签页',
        placementLabel: '悬浮窗位置',
        placementBeside: '代码右侧',
        placementCenter: '页面居中',
        placementLeft: '页面左侧',
        modelLabel: '使用模型',
        modelAuto: '跟随当前会话',
        modelNote: '只能从本 profile 已注册的路由中选择。',
        promptTitle: '提示词模板',
        promptDesc: '每一档的默认要求可以直接改；留空表示使用内置文案。',
        promptExtra: '附加要求（追加到每一档）',
        promptReset: '恢复默认',
        tabBehavior: '行为',
        tabPrompt: '提示词',
        tabCache: '缓存',
        tabReading: '阅读',
        readTitle: '阅读与悬浮窗',
        readDesc: '行距、字号与悬浮窗尺寸——按自己的阅读习惯调整，立即生效并记住。',
        readLeading: '正文行距',
        readLeadingHint: '解释正文的行距，悬浮窗里也可一键循环',
        readSize: '正文字号',
        readSizeHint: '解释正文的字号',
        readWidth: '悬浮窗宽度',
        readWidthHint: '新打开的悬浮窗按此宽度显示',
        resetHeight: '清除记住的高度',
        resetHeightHint: '恢复默认阅读尺寸（约视口 58% 高）',
        sizeSmall: '小',
        sizeStandard: '标准',
        sizeLarge: '大',
        quoteLabel: '引用',
        quoteRemove: '移除引用',
        readPreview: '效果预览',
        previewTitle: '整体作用',
        previewBody: '这是一个预览段落：调整上面的行距或字号，这里的排版会立即跟着变化，和悬浮窗里的正文完全一致。',
        previewItem1: '列表条目也按同样的行距排版',
        previewItem2: '行内代码：const answer = explain(code)',
        footnoteLabel: '脚注',
        recallCommand: '呼出最近一次代码解释',
        recallLabel: '呼出最近一次解释',
        recallHint: '在任意位置按下即可重新打开上一次解释的代码块',
        recallKeys: 'Ctrl/⌘ + Shift + E',
        filterSort: '排序',
        sortRecent: '最近使用',
        sortOldest: '最早使用',
        sortHard: '详细度 高→低',
        sortEasy: '详细度 低→高',
        sortLong: '篇幅 长→短',
        filterKind: '按类别筛选',
        filterLevel: '按详细度筛选',
        filterLanguage: '按语言筛选',
        filterAll: '全部',
        cacheSearch: '搜索已缓存的解释…',
        clearSearch: '清除搜索',
        cacheCount: '显示 {shown} / 共 {total} 条',
        cacheEmpty: '还没有缓存。解释过的代码会自动记录在这里。',
        cacheNoMatch: '没有符合条件的条目，试试清空筛选。',
        cacheReopen: '重新打开这条解释',
        cacheNoSource: '这条记录没有保留源码，无法从这里重新打开',
        pageSize: '每页条数',
        pageSizeOption: '每页 {n} 条',
        pagePrev: '上一页',
        pageNext: '下一页',
        pageOf: '第 {page} / {pages} 页',
        pageCacheClearHint: '清空后所有档位都需要重新生成',
        promptBuiltin: '留空则使用内置要求',
        promptExtraPlaceholder: '例如：用 TypeScript 改写并说明类型；面向初学者；只讲我没写过的部分…',
        promptResetHint: '清空所有自定义模板与附加要求',
        pageLayoutTitle: '展开方式与位置',
        pageLayoutDesc: '决定点「解释」后内容出现在哪里。悬浮窗贴着代码不影响布局；侧栏标签页像其它侧栏页一样可停靠、可浮动。',
        explainShort: '解释',
        terminalAction: '解释命令与输出',
        terminalLabel: '命令与输出',
        collapseShort: '收起',
        fromCache: '已缓存',
        settingsCodeControls: '代码块上的解释按钮',
        settingsTerminalControls: '命令块上的解释按钮',
        settingsCacheEnabled: '启用解释缓存',
        settingsCacheEntries: '最多缓存条数',
        settingsCacheChars: '缓存字符上限（千）',
        settingsCacheClear: '清空缓存',
        settingsRowHint: '更多选项见「设置 → 代码解释器」',
        pageModelTitle: '模型路由',
        pageModelDesc: '解释请求由宿主按当前会话的模型路由发出，页面不指定 provider 或 model。',
        pageBehaviorTitle: '入口与交互',
        pageDefaultLevelHint: '打开解释时默认使用的详细度',
        pageCodeControlsHint: '在每个 Markdown 代码块的头部行显示「解释」按钮',
        pageTerminalControlsHint: '在每条运行命令的状态胶囊旁显示「解释」按钮',
        pageCodeMenuHint: '右键代码块时提供「解释这段代码 / 解释选中片段 / 复制代码」',
        pageCacheTitle: '解释缓存',
        pageCacheDesc: '同一条代码、同一档位、同一侧重的解释只生成一次。缓存保存在浏览器本地，刷新或换会话后仍然命中。',
        pageCacheEnabledHint: '关闭后每次都重新请求模型',
        pageCacheEntriesHint: '超出后按时间先淘汰最旧的',
        pageCacheCharsHint: '控制缓存总体积，避免占满本地存储',
        pageCacheUsage: '已缓存 {entries} 条，约 {kb} KB',
        cacheUnavailable: '浏览器存储已满，解释无法缓存；每次打开都会重新请求模型。清空缓存或释放站点存储后恢复。',
        pageCacheNote: '追问的回答只用于当前阅读，不会写入缓存。每条记录会在本机保存该代码块的原文以便重新打开，清空缓存会一并删除。',
        pageShortcutTitle: '快捷方式',
        settingsTitle: '代码解释器',
        settingsDesc: '每个代码块下方常驻一个「解释」按钮，点开即在旁边展开分级解释；也可右键代码块或按 Alt+E。',
        settingsDefaultLevel: '默认详细度',
        settingsCodeMenu: '代码块右键菜单',
        settingsModelReady: '模型路由：{model}',
        modelSourceRequested: '（你选择的模型）',
        modelSourceSession: '（来自当前会话）',
        modelSourceDefault: '（profile 默认）',
        modelSourceLive: '（来自已路由的会话）',
        modelFellBack: '所选模型未生效，已回退到可用路由',
        settingsModelMissing: '还没有可用的模型路由，先发送一条消息即可启用',
        settingsChecking: '正在检查模型路由…',
        perLine: '逐行',
        perLineAction: '逐行解释这段代码',
        perLineHint: '逐行模式不支持追问。',
        perLineToWhole: '查看整段解释',
        seatError: '这一区域渲染出错，其余功能不受影响；可刷新页面重试。',
        perLinePanelMeta: '逐行',
        pagePerLineTitle: '逐行解释',
        pagePerLineDesc: '每一行代码得到一条简短说明，面板里按行列出，悬停联动高亮原行；解释以缓存保存。',
        settingsInlineNotes: '逐行注释贴在代码行旁',
        pageInlineNotesHint: '逐行面板打开时，把每条说明贴到对应代码行的行尾（不改变代码块布局）',
        settingsDebugLog: '开发者日志',
        pageDebugLogHint: '开启后浏览器控制台输出扫描、注入与请求链路的调试信息',
        truncatedNotice: '源码超出 32 000 字符上限，已截断：解释只覆盖开头部分',
        followupTitle: '继续追问',
        askExpand: '展开讲讲',
        askExample: '举个例子',
        askPitfalls: '有什么坑',
        pinTitle: '固定位置（不再跟随代码滚动）',
        unpinTitle: '取消固定，恢复跟随代码',
        leadingLabel: '行距',
        leadCompact: '紧凑',
        leadStandard: '标准',
        leadLoose: '宽松',
        errCodeRequired: '代码为空，无法解释',
        errTooLarge: '请求体过大，已超出上限',
        errBadBody: '请求格式不正确',
        errNoService: '当前 profile 没有可用的模型服务',
        errNoRoute: '还没有可用的模型路由，先在对话里发送一条消息即可启用',
        errUnauthorized: '请求未通过宿主鉴权（未登录或跨源）',
      },
      en: {
        title: 'Code explainer',
        level: 'Detail',
        levelAria: 'Change the explanation detail grade',
        focus: 'Focus',
        focusHint: 'optional; switching regenerates',
        followup: 'Ask about this code… (Enter to send)',
        send: 'Ask',
        copy: 'Copy explanation',
        copied: 'Copied',
        regenerate: 'Regenerate',
        close: 'Close',
        streaming: 'Generating',
        empty: 'Pick a detail grade to start',
        failed: 'Explanation failed',
        retry: 'Retry',
        selection: 'Explain selection',
        blockAction: 'Explain this code',
        copyCode: 'Copy code',
        codeLabel: 'Code',
        inlineLabel: 'Inline code',
        lines: (n) => `${n} lines`,
        shortcutHint: 'Alt+E explains the block at the caret · Esc close · digits switch grade',
        resize: 'Drag to resize',
        cancel: 'Stop',
        asked: 'Follow-up',
        tabEmpty: 'Press Explain on any code block; its explanation appears here.',
        seatLabel: 'Where it opens',
        seatFloat: 'Floating panel (by the code)',
        seatSidebar: 'Right sidebar tab',
        placementLabel: 'Floating panel position',
        placementBeside: 'Right of the code',
        placementCenter: 'Page centre',
        placementLeft: 'Page left',
        modelLabel: 'Model',
        modelAuto: 'Follow the session',
        modelNote: 'Only routes registered in this profile can be chosen.',
        promptTitle: 'Prompt templates',
        promptDesc: 'Each grade\'s default requirement can be edited; leave a field empty to use the built-in text.',
        promptExtra: 'Extra requirement (appended to every grade)',
        promptReset: 'Restore defaults',
        tabBehavior: 'Behaviour',
        tabPrompt: 'Prompts',
        tabCache: 'Cache',
        tabReading: 'Reading',
        readTitle: 'Reading & panel',
        readDesc: 'Spacing, text size and panel size — tune them to how you read; they apply at once and persist.',
        readLeading: 'Body spacing',
        readLeadingHint: 'Line spacing of the explanation text; also cyclable from the panel',
        readSize: 'Body text size',
        readSizeHint: 'Font size of the explanation text',
        readWidth: 'Panel width',
        readWidthHint: 'Newly opened panels start at this width',
        resetHeight: 'Clear remembered height',
        resetHeightHint: 'Back to the default reading size',
        sizeSmall: 'Small',
        sizeStandard: 'Standard',
        sizeLarge: 'Large',
        quoteLabel: 'Quote',
        quoteRemove: 'Remove quote',
        readPreview: 'Preview',
        previewTitle: 'Overall purpose',
        previewBody: 'This is a preview paragraph: change the spacing or text size above and this layout follows at once, exactly like the panel body.',
        previewItem1: 'List items use the same spacing',
        previewItem2: 'Inline code: const answer = explain(code)',
        footnoteLabel: 'Footnotes',
        recallCommand: 'Recall the last code explanation',
        recallLabel: 'Recall last explanation',
        recallHint: 'Press anywhere to reopen the block explained most recently',
        recallKeys: 'Ctrl/⌘ + Shift + E',
        filterSort: 'Sort',
        sortRecent: 'Recently used',
        sortOldest: 'Oldest first',
        sortHard: 'Grade high to low',
        sortEasy: 'Grade low to high',
        sortLong: 'Longest first',
        filterKind: 'Filter by kind',
        filterLevel: 'Filter by grade',
        filterLanguage: 'Filter by language',
        filterAll: 'All',
        cacheSearch: 'Search cached explanations…',
        clearSearch: 'Clear search',
        cacheCount: 'Showing {shown} of {total}',
        cacheEmpty: 'Nothing cached yet. Explained blocks are recorded here automatically.',
        cacheNoMatch: 'No entry matches these filters.',
        cacheReopen: 'Reopen this explanation',
        cacheNoSource: 'This entry kept no source, so it cannot be reopened here',
        pageSize: 'Page size',
        pageSizeOption: 'Show {n}',
        pagePrev: 'Previous page',
        pageNext: 'Next page',
        pageOf: 'Page {page} of {pages}',
        pageCacheClearHint: 'Every grade will have to be generated again',
        promptBuiltin: 'Empty uses the built-in requirement',
        promptExtraPlaceholder: 'e.g. rewrite in TypeScript and explain the types; assume a beginner; only cover what is not obvious…',
        promptResetHint: 'Clear every custom template and the extra requirement',
        pageLayoutTitle: 'Opening behaviour',
        pageLayoutDesc: 'Decides where an explanation appears after pressing Explain. The floating panel hugs the code and leaves layout alone; the sidebar tab docks and floats like any other sidebar page.',
        explainShort: 'Explain',
        terminalAction: 'Explain command and output',
        terminalLabel: 'Command & output',
        collapseShort: 'Hide',
        fromCache: 'cached',
        settingsCodeControls: 'Explain button on code blocks',
        settingsTerminalControls: 'Explain button on command blocks',
        settingsCacheEnabled: 'Cache explanations',
        settingsCacheEntries: 'Max cached entries',
        settingsCacheChars: 'Cache size limit (k chars)',
        settingsCacheClear: 'Clear cache',
        settingsRowHint: 'More options under Settings → Code explainer',
        pageModelTitle: 'Model route',
        pageModelDesc: 'The host dispatches explanations through the current session route; the page never names a provider or model.',
        pageBehaviorTitle: 'Entry points',
        pageDefaultLevelHint: 'Detail grade used when an explanation opens',
        pageCodeControlsHint: 'Show an Explain button in every Markdown code block header',
        pageTerminalControlsHint: 'Show an Explain capsule beside each command block status',
        pageCodeMenuHint: 'Offer explain / explain selection / copy on right-click over code',
        pageCacheTitle: 'Explanation cache',
        pageCacheDesc: 'The same code at the same grade with the same focus is generated once. The cache lives in local storage, so it survives a reload or a new session.',
        pageCacheEnabledHint: 'When off, every open re-requests the model',
        pageCacheEntriesHint: 'Oldest entries are evicted past this count',
        pageCacheCharsHint: 'Bounds the total size so local storage is not exhausted',
        pageCacheUsage: '{entries} cached, about {kb} KB',
        cacheUnavailable: 'Browser storage is full, so explanations cannot be cached; each opening re-requests the model. Clear the cache or free site storage to recover.',
        pageCacheNote: 'Follow-up answers stay local to the reading and are never cached. Each entry keeps the block\'s source on this machine so it can be reopened; clearing the cache removes that too.',
        pageShortcutTitle: 'Shortcuts',
        settingsTitle: 'Code explainer',
        settingsDesc: 'Every code block carries a persistent Explain button underneath; right-click a block or press Alt+E as well.',
        settingsDefaultLevel: 'Default detail grade',
        settingsCodeMenu: 'Code block context menu',
        settingsModelReady: 'Model route: {model}',
        modelSourceRequested: ' (your choice)',
        modelSourceSession: ' (from this session)',
        modelSourceDefault: ' (profile default)',
        modelSourceLive: ' (from a routed session)',
        modelFellBack: 'The chosen model is not in force; fell back to an available route',
        settingsModelMissing: 'No model route yet — send one message to enable it',
        settingsChecking: 'Checking the model route…',
        perLine: 'Lines',
        perLineAction: 'Explain this code line by line',
        perLineHint: 'Per-line mode has no follow-up.',
        perLineToWhole: 'Full explanation',
        seatError: 'This area failed to render; the rest still works. Reload to retry.',
        perLinePanelMeta: 'per line',
        pagePerLineTitle: 'Per-line explanation',
        pagePerLineDesc: 'Each line of code gets a short note, listed row by row in the panel with hover-linked highlighting; answers are cached.',
        settingsInlineNotes: 'Inline notes beside code lines',
        pageInlineNotesHint: 'While a per-line panel is open, pin each note beside its code line (the block layout is untouched)',
        settingsDebugLog: 'Developer log',
        pageDebugLogHint: 'Print scan, injection and request-chain debug lines to the browser console',
        truncatedNotice: 'Source exceeds the 32 000-character limit and was truncated: the explanation covers only the beginning',
        followupTitle: 'Follow up',
        askExpand: 'Expand on this',
        askExample: 'Give an example',
        askPitfalls: 'Any pitfalls?',
        pinTitle: 'Pin position (stop following the code)',
        unpinTitle: 'Unpin (follow the code again)',
        leadingLabel: 'Spacing',
        leadCompact: 'Compact',
        leadStandard: 'Standard',
        leadLoose: 'Relaxed',
        errCodeRequired: 'The code is empty; there is nothing to explain',
        errTooLarge: 'The request exceeds the size limit',
        errBadBody: 'The request body is malformed',
        errNoService: 'This profile has no model service available',
        errNoRoute: 'No model route yet — send one message in the chat to enable it',
        errUnauthorized: 'The request failed the host trust fence (not signed in, or cross-origin)',
      },
    }

    /** Optional Client locale service, captured when the locale domain activates. */
    let localeService = null
    /** Components waiting for the locale service to appear. */
    const localeReadyListeners = new Set()

    /** Publish a newly available locale service to mounted components. */
    function publishLocaleService(service) {
      localeService = service
      for (const listener of localeReadyListeners) {
        try {
          listener()
        } catch {
          /* one consumer failing must not stop the others */
        }
      }
    }

    /** Pick Chinese for a zh-* locale, English otherwise. */
    function langOf(localeId) {
      return typeof localeId === 'string' && localeId.toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en'
    }

    /** Read durable preferences, tolerating absent or corrupt storage. */
    function readPrefs() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    /** Live preference listeners, so the panel and the settings row stay in step. */
    const prefListeners = new Set()

    /** Merge one patch into durable preferences and publish the result. */
    function writePrefs(patch) {
      let next
      try {
        next = { ...readPrefs(), ...patch }
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        /* storage unavailable: preferences stay in memory */
        next = patch
      }
      for (const listener of prefListeners) {
        try {
          listener(next)
        } catch {
          /* one consumer failing must not stop the others */
        }
      }
    }

    /** Clamp a number into an inclusive range. */
    function clamp(value, min, max) {
      return value < min ? min : value > max ? max : value
    }

    /** Normalize a banner language token; blank when the banner shows prose. */
    function normalizeLanguage(raw) {
      const value = String(raw || '').trim().toLowerCase()
      if (!/^[a-z0-9+#._-]{1,20}$/.test(value)) return ''
      if (value === 'code' || value === 'text' || value === 'plaintext' || value === 'plain') return ''
      return value
    }

    /** Read the banner language of one rendered code block. */
    function languageOf(block) {
      const banner = block.querySelector('[data-code-block-banner]')
      if (banner === null) return ''
      const heading = banner.firstElementChild
      // A banner without a heading child is legal (title-only cards), and the
      // accessor yields null/undefined depending on the DOM implementation.
      const first = heading === null || heading === undefined ? null : heading.firstElementChild
      const text = (first === null ? '' : first.textContent) || ''
      return normalizeLanguage(text.split(/\s+/)[0])
    }

    /**
     * Resolve the block card that owns one code viewport.
     * @param content - a `[data-code-block-content]` element.
     * @returns the card element, or the content element when it stands alone.
     */
    function blockOf(content) {
      if (content === null || content === undefined) return null
      let candidate = content.parentElement
      for (let depth = 0; depth < 3 && candidate !== null; depth += 1) {
        if (candidate.querySelector('[data-code-block-banner]') !== null && candidate.contains(content)) return candidate
        candidate = candidate.parentElement
      }
      return content
    }

    /**
     * Extract source text from a rendered code container.
     *
     * Numbered blocks render each source line as its own element, so
     * `textContent` would concatenate them without separators. The card's
     * `data-line-numbers` attribute distinguishes the two layouts.
     * @param container - `[data-code-block-content]` element or a `pre`.
     * @returns the code text, newlines restored, trailing blanks trimmed.
     */
    function extractCodeText(container) {
      if (container === null || container === undefined) return ''
      const pre = container.tagName === 'PRE' ? container : container.querySelector('pre')
      const host = pre === null ? container : pre
      const code = host.querySelector('code')
      const source = code === null ? host : code
      const card = typeof source.closest === 'function' ? source.closest('[data-line-numbers]') : null
      let text
      if (card !== null) {
        const lines = Array.from(source.children || []).map((child) => child.textContent || '')
        text = lines.length > 0 ? lines.join('\n') : (host.textContent || '')
      } else {
        text = host.textContent || ''
      }
      return text.replace(/\s+$/, '')
    }

    /**
     * Resolve the code target that contains one DOM node.
     * @param start - element or text node.
     * @param selectionText - selected text, when explaining a fragment.
     * @returns a target descriptor, or null outside code.
     */
    function codeTargetOf(start, selectionText) {
      let node = start
      if (node !== null && node !== undefined && node.nodeType === 3) node = node.parentElement
      if (node === null || node === undefined || typeof node.closest !== 'function') return null
      const selection = typeof selectionText === 'string' ? selectionText : ''

      const content = node.closest('[data-code-block-content]')
      if (content !== null) {
        const block = blockOf(content)
        const code = extractCodeText(content)
        if (code.trim() === '') return null
        return { kind: 'block', el: block, measureEl: block, code, selection, language: languageOf(block) }
      }

      const pre = node.closest('pre')
      if (pre !== null) {
        const code = extractCodeText(pre)
        if (code.trim() === '') return null
        const block = blockOf(pre)
        return { kind: 'block', el: block, measureEl: block, code, selection, language: languageOf(block) }
      }

      const inline = node.closest('code')
      if (inline !== null) {
        const code = (inline.textContent || '').trim()
        if (code === '' || code.length > 400) return null
        return { kind: 'inline', el: inline, measureEl: inline, code, selection, language: '' }
      }
      return null
    }

    /** Whether a node belongs to this plugin's own UI. */
    function isOwnNode(node) {
      let current = node
      while (current !== null && current !== undefined) {
        if (current.nodeType === 1 && typeof current.hasAttribute === 'function' && current.hasAttribute(OWN)) return true
        current = current.parentNode
      }
      return false
    }

    /** Read the live document selection as a code target with its screen rect. */
    function selectionTarget() {
      const selection = window.getSelection()
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null
      const selected = selection.toString()
      if (selected.trim() === '') return null
      const range = selection.getRangeAt(0)
      if (isOwnNode(range.commonAncestorContainer)) return null
      const rect = range.getBoundingClientRect()
      const target = codeTargetOf(range.commonAncestorContainer, selected.trim())
      if (target === null) return null
      return { ...target, rect, selected: selected.trim() }
    }

    /**
     * Narrow one block target to the reader's live selection inside it.
     *
     * The banner button, Alt+E and the context menu must mean the same thing
     * when lines are selected: explain the fragment with the block as context.
     * A selection elsewhere (another block, this plugin's own UI) leaves the
     * target untouched, so pressing Explain without a selection still explains
     * the whole block.
     * @param target - the block target the reader acted on.
     * @returns the target to explain.
     */
    function targetWithLiveSelection(target) {
      const selected = selectionTarget()
      if (selected === null || selected.el !== target.el) return target
      return { ...target, selection: selected.selected }
    }

    /**
     * Find a still-rendered target whose source matches a recalled one.
     *
     * The recall shortcut must work even after a reload, but when the original
     * block is still on screen the panel should anchor to it rather than float
     * at a fixed position.
     * @param last - the recorded target identity.
     * @returns a live target, or null when the block is gone.
     */
    function findLiveTargetFor(last) {
      const wanted = last.code.trim()
      if (wanted === '') return null
      for (const item of collectTargets()) {
        if (item.target.code.trim() === wanted) return item.target
      }
      return null
    }

    /**
     * Find the code block nearest the reader's current viewport position.
     *
     * Used by the keyboard path when nothing is selected: a shortcut must work
     * without hunting for the pointer.
     * @returns a code target, or null when the page shows no code.
     */
    function blockAtReadingPosition() {
      const contents = Array.from(document.querySelectorAll('[data-code-block-content]'))
      if (contents.length === 0) return null
      const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
      const middle = viewportHeight / 2
      let best = null
      let bestScore = Infinity
      for (const content of contents) {
        const block = blockOf(content)
        if (block === null || block.isConnected === false) continue
        const rect = block.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        // A fully visible block wins outright; otherwise take the nearest one.
        const fullyVisible = rect.top >= 0 && rect.bottom <= viewportHeight
        const score = fullyVisible ? Math.abs(rect.top - 96) : Math.abs((rect.top + rect.bottom) / 2 - middle) + 100000
        if (score < bestScore) {
          bestScore = score
          best = { block, content }
        }
      }
      if (best === null) return null
      const code = extractCodeText(best.content)
      if (code.trim() === '') return null
      return {
        kind: 'block',
        el: best.block,
        measureEl: best.block,
        code,
        selection: '',
        language: languageOf(best.block),
      }
    }

    /** Compose the focus sentence for the Host request. */
    function focusTextOf(keys, lang) {
      const selected = FOCUS.filter((entry) => keys.has(entry.key)).map((entry) => entry[lang])
      return selected.length === 0 ? '' : selected.join(lang === 'zh' ? '、' : ', ')
    }

    /** Write text to the clipboard, preferring the async API. */
    async function copyText(value) {
      try {
        await navigator.clipboard.writeText(value)
        return true
      } catch {
        try {
          const area = document.createElement('textarea')
          area.value = value
          area.setAttribute('readonly', '')
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          const ok = document.execCommand('copy')
          area.remove()
          return ok === true
        } catch {
          return false
        }
      }
    }

    /** Stroke icon from a path list. */
    function icon(paths, size) {
      return h('svg', {
        width: size || 14,
        height: size || 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      }, paths.map((d, index) => h('path', {
        key: index,
        d,
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      })))
    }

    const ICON_SPARK = ['M8 2.2 9.2 6.3 13.3 7.5 9.2 8.7 8 12.8 6.8 8.7 2.7 7.5 6.8 6.3Z']
    const ICON_CLOSE = ['M4.2 4.2 11.8 11.8', 'M11.8 4.2 4.2 11.8']
    const ICON_COPY = ['M6 5.5V3.8A1.3 1.3 0 0 1 7.3 2.5h4.4A1.3 1.3 0 0 1 13 3.8v4.4a1.3 1.3 0 0 1-1.3 1.3H10', 'M2.5 7.3A1.3 1.3 0 0 1 3.8 6h4.4a1.3 1.3 0 0 1 1.3 1.3v4.4a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3Z']
    const ICON_REFRESH = ['M13 8a5 5 0 1 1-1.7-3.8', 'M13 2.6V5h-2.4']
    const ICON_STOP = ['M5.4 5.4h5.2v5.2H5.4Z']
    const ICON_LIST = ['M5.2 3.6h.01M5.2 8h.01M5.2 12.4h.01M7.6 3.6h3.2M7.6 8h3.2M7.6 12.4h3.2']
    const ICON_SEND = ['M13.4 2.6 7.1 8.9', 'M13.4 2.6 9.7 13.4 7.1 8.9 2.6 6.3Z']
    const ICON_LOCATE = ['M8 4.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z', 'M8 7.4a.6.6 0 1 0 0 1.2.6.6 0 0 0 0-1.2Z']
    const ICON_CHECK = ['M3.2 8.5l3 3 6.6-7.4']

    /** Reading line-heights the spacing control cycles through. */
    const LEADING_VALUE = { compact: 1.45, standard: 1.65, loose: 1.9 }

    /** Normalize a stored spacing preference. */
    function leadingPrefOf(stored) {
      return stored.leading === 'compact' || stored.leading === 'loose' ? stored.leading : 'standard'
    }

    /** Body text sizes the reading settings cycle through. */
    const BODY_FONT_VALUE = { small: 12.5, standard: 13, large: 14 }

    /** Normalize a stored body-size preference. */
    function bodySizePrefOf(stored) {
      return stored.bodySize === 'small' || stored.bodySize === 'large' ? stored.bodySize : 'standard'
    }

    /** Render inline Markdown (code, bold, italic) as React nodes. */
    function renderInline(text, keyPrefix) {
      const nodes = []
      const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        if (match[1] !== undefined) {
          nodes.push(h('code', { key: `${keyPrefix}c${index}`, className: 'dce-inline-code' }, match[1].slice(1, -1)))
        } else if (match[2] !== undefined) {
          nodes.push(h('strong', { key: `${keyPrefix}b${index}` }, match[2].slice(2, -2)))
        } else {
          nodes.push(h('em', { key: `${keyPrefix}i${index}` }, match[3].slice(1, -1)))
        }
        last = match.index + match[0].length
        index += 1
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes
    }

    /**
     * Render the Markdown an explanation streams back.
     *
     * Deliberately small — headings, paragraphs, lists, quotes, fenced code and
     * inline spans are all an explanation needs, and a local renderer keeps this
     * bundle free of another package's private exports.
     * @param source - accumulated response text.
     * @returns React children.
     */
    function renderMarkdown(source) {
      const blocks = []
      const lines = source.replace(/\r\n/g, '\n').split('\n')
      let index = 0
      let key = 0
      while (index < lines.length) {
        const line = lines[index]
        if (line.trim() === '') {
          index += 1
          continue
        }
        const fence = /^\s*```(.*)$/.exec(line)
        if (fence !== null) {
          const language = fence[1].trim()
          const body = []
          index += 1
          while (index < lines.length && !/^\s*```/.test(lines[index])) {
            body.push(lines[index])
            index += 1
          }
          index += 1
          blocks.push(h('div', { key: key++, className: 'dce-code' },
            language === '' ? null : h('div', { className: 'dce-code-lang' }, language),
            h('pre', null, h('code', null, body.join('\n')))))
          continue
        }
        const heading = /^(#{1,4})\s+(.*)$/.exec(line)
        if (heading !== null) {
          const level = clamp(heading[1].length + 2, 3, 6)
          blocks.push(h(`h${level}`, { key: key++, className: 'dce-h' }, renderInline(heading[2], `h${key}`)))
          index += 1
          continue
        }
        if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
          const ordered = /^\s*\d+\./.test(line)
          const items = []
          while (index < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[index])) {
            const item = lines[index].replace(/^\s*([-*+]|\d+\.)\s+/, '')
            items.push(h('li', { key: items.length }, renderInline(item, `li${key}-${items.length}`)))
            index += 1
          }
          blocks.push(h(ordered ? 'ol' : 'ul', { key: key++, className: 'dce-list' }, items))
          continue
        }
        if (/^\s*>\s?/.test(line)) {
          const quote = []
          while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/, ''))
            index += 1
          }
          blocks.push(h('blockquote', { key: key++, className: 'dce-quote' }, renderInline(quote.join(' '), `q${key}`)))
          continue
        }
        // A thematic break (`---`, `***`, `___`): models use it to separate
        // sections, and unrendered it glues two paragraphs into one blob.
        if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          blocks.push(h('hr', { key: key++, className: 'dce-hr' }))
          index += 1
          continue
        }
        const paragraph = []
        while (index < lines.length && lines[index].trim() !== ''
          && !/^\s*```/.test(lines[index]) && !/^(#{1,4})\s+/.test(lines[index])
          && !/^\s*([-*+]|\d+\.)\s+/.test(lines[index]) && !/^\s*>\s?/.test(lines[index])
          && !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[index])) {
          paragraph.push(lines[index])
          index += 1
        }
        blocks.push(h('p', { key: key++, className: 'dce-p' }, renderInline(paragraph.join(' '), `p${key}`)))
      }
      return blocks
    }

    /**
     * Render one explanation with the OFFICIAL chat Markdown renderer when the
     * platform provides it, so tables, links, math and highlighted code look
     * exactly like the conversation around them; otherwise fall back to the
     * local mini renderer above.
     * @param text - the accumulated answer text.
     * @param streaming - whether the answer is still arriving.
     * @param lang - active language id (for the renderer's chrome labels).
     * @returns React children for the body region.
     */
    function renderExplanationMarkdown(text, streaming, lang) {
      if (OfficialMarkdownText !== null) {
        return h(OfficialMarkdownText, {
          text,
          streaming: streaming === true,
          labels: markdownLabelsOf(lang),
        })
      }
      return renderMarkdown(text)
    }

    // ---- durable explanation cache --------------------------------------
    // Explanations are expensive. A grade the reader already asked for must not
    // be paid for twice, so settled answers persist in localStorage across
    // reloads and sessions, keyed by the exact question that produced them.
    const CACHE_KEY = 'dsh-code-explainer:cache:v1'
    /** Default cache bounds; the settings page can change them. */
    const CACHE_DEFAULT_ENTRIES = 60
    /** Largest source a cache entry retains; matches the Host's accepted payload. */
    const MAX_CACHED_CODE = 32_000
    // The bound counts the FULL serialized entry (answer + retained source +
    // metadata), because that is what localStorage actually charges for. An
    // earlier bound counted only the answer text, so entries carrying a large
    // source silently consumed two to three times the budget, the write hit
    // the storage quota, and new answers never persisted at all.
    const CACHE_DEFAULT_CHARS = 1_600_000

    /** FNV-1a over the request identity, so a cache key stays short. */
    function hashText(value) {
      let hash = 0x811c9dc5
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return hash.toString(16)
    }

    /** Read the whole cache, tolerating absent or corrupt storage. */
    function readCache() {
      try {
        const raw = window.localStorage.getItem(CACHE_KEY)
        if (raw === null) return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }

    /** Write the whole cache, silently dropping it when storage is full. */
    function writeCache(map) {
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(map))
        return true
      } catch {
        return false
      }
    }

    /** Build the cache identity for one request. */
    function cacheKeyOf(target, level, focus, template, answerLang, mode) {
      // Every input that can change the answer belongs here: the source, the
      // selected fragment (explaining 5 selected lines is a different question
      // from explaining the whole block, so sharing a key would serve the
      // previous answer to the next ask), the grade, the focus, the content
      // kind, the detected language, the custom template in force, the
      // language the answer is requested in, and the explanation shape — a
      // per-line answer is not the answer to a walkthrough request, and
      // serving one for the other reads as "the switch did nothing".
      const identity = [
        target.kind,
        String(level),
        focus || '',
        target.language || '',
        template || '',
        answerLang || '',
        mode || 'walkthrough',
        target.selection || '',
        target.code,
      ].join('\u0000')
      return `${target.kind}:${level}:${hashText(identity)}`
    }

    /**
     * Parse a settled per-line answer into `{ line, text }` entries.
     *
     * The model is asked for a bare JSON array, but may wrap it in a fence or
     * prose anyway; the parser finds the outermost bracket and tolerates both.
     * Entries with a non-finite line or empty text are dropped, duplicates
     * keep the first, and the result is sorted by line so the panel can merge
     * it with the code by index.
     *
     * With `{ partial: true }` a still-streaming array is salvaged: the last
     * few complete `}` positions are tried as the array's end, so finished
     * rows can render while the rest streams. This is a display-only grace —
     * a settled answer always goes through the strict path, where an unclosed
     * array still falls back to the Markdown view.
     * @param raw - the full answer text.
     * @param options - `{ partial }` to tolerate an unclosed array.
     * @returns sorted entries, or null when nothing parseable remains.
     */
    function parsePerLine(raw, options) {
      if (typeof raw !== 'string' || raw.trim() === '') return null
      let source = raw.trim()
      const fence = source.match(/```(?:json)?\s*([\s\S]*?)```/)
      if (fence !== null) source = fence[1].trim()
      const start = source.indexOf('[')
      const end = source.lastIndexOf(']')
      let candidates
      if (end > start) {
        candidates = [source.slice(start, end + 1)]
      } else if (options !== undefined && options.partial === true) {
        // Walking back over closing braces lets a `}` inside a note's text
        // (e.g. "返回 {a: 1}") still find the previous complete entry.
        candidates = []
        let cut = source.lastIndexOf('}')
        for (let attempt = 0; attempt < 8 && cut > start; attempt += 1) {
          candidates.push(source.slice(start, cut + 1) + ']')
          cut = source.lastIndexOf('}', cut - 1)
        }
      } else {
        return null
      }
      let entries
      for (const candidate of candidates) {
        try {
          entries = JSON.parse(candidate)
          break
        } catch {
          /* try the previous brace, or give up */
        }
      }
      if (!Array.isArray(entries)) return null
      const seen = new Set()
      const out = []
      for (const entry of entries) {
        if (entry === null || typeof entry !== 'object') continue
        const line = Number(entry.line)
        const note = typeof entry.text === 'string' ? entry.text.trim() : ''
        if (!Number.isInteger(line) || line < 1 || note === '' || seen.has(line)) continue
        seen.add(line)
        out.push({ line, text: note })
      }
      out.sort((a, b) => a.line - b.line)
      return out.length > 0 ? out : null
    }

    /** Look one settled explanation up. */
    function cacheGet(key) {
      const map = readCache()
      const hit = map[key]
      return hit !== undefined && hit !== null && typeof hit === 'object'
        && typeof hit.text === 'string' && hit.text !== '' ? hit : null
    }

    /**
     * The storage an entry really costs: its full serialized length, not just
     * the answer, so bounds match what localStorage charges.
     */
    function entryChars(entry) {
      try {
        return JSON.stringify(entry).length
      } catch {
        return String(entry && entry.text ? entry.text : '').length
      }
    }

    /** Store one settled explanation, evicting the oldest beyond the bounds. */
    function cachePut(key, value, meta) {
      const prefs = readPrefs()
      if (prefs.cacheEnabled === false) return
      const maxEntries = clamp(Number(prefs.cacheEntries) || CACHE_DEFAULT_ENTRIES, 5, 400)
      const maxChars = clamp(Number(prefs.cacheChars) || CACHE_DEFAULT_CHARS, 20_000, 4_000_000)
      const map = readCache()
      const info = meta === undefined ? {} : meta
      // The browser in settings groups by language, surface kind, grade and
      // time, so every entry records those four dimensions plus a readable
      // excerpt and its size. Search runs over the excerpt, never the answer.
      map[key] = {
        text: value,
        at: Date.now(),
        lang: typeof info.lang === 'string' ? info.lang : '',
        kind: typeof info.kind === 'string' ? info.kind : 'code',
        level: clamp(Number(info.level) || 3, 1, 5),
        language: typeof info.language === 'string' ? info.language : '',
        chars: String(value).length,
        excerpt: String(info.code || value).replace(/\s+/g, ' ').trim().slice(0, 240),
        lines: typeof info.code === 'string' ? info.code.split('\n').length : 0,
        // Retained so "reopen this explanation" can rebuild the exact cache key
        // and serve the answer without a new request. Bounded like the answer.
        code: typeof info.code === 'string' ? info.code.slice(0, MAX_CACHED_CODE) : '',
        mode: info.mode === 'per-line' ? 'per-line' : 'walkthrough',
        // Which route answered, so the cache browser can say "this was model X".
        model: typeof info.model === 'string' ? info.model.slice(0, 80) : '',
      }
      evictToFit(map, key, maxEntries, maxChars)
      // Even after eviction the write can fail (quota exhausted by something
      // else, or private-mode storage). Retry while shedding progressively
      // more — the target halves each round, down to the last entry — because
      // the storage's real quota can sit far below the configured cache
      // bound; no fixed target ever gets small enough to fit again.
      let divisor = 2
      for (;;) {
        if (writeCache(map)) {
          cacheWritable = true
          return true
        }
        if (Object.keys(map).length <= 1) break
        const before = Object.keys(map).length
        evictToFit(map, key, Math.max(5, Math.floor(maxEntries / divisor)), Math.floor(maxChars / divisor))
        if (Object.keys(map).length === before && divisor >= 64) break
        divisor *= 2
      }
      cacheWritable = false
      warnOnce('cache', new Error('the explanation cache could not be written'))
      return false
    }

    /**
     * Drop oldest entries until the map fits its bounds. The just-written key
     * is never a victim of its own insert, and at least that one entry always
     * survives, so a single huge answer still caches.
     */
    function evictToFit(map, keepKey, maxEntries, maxChars) {
      const names = Object.keys(map)
      const ordered = names
        .map((name) => ({ name, at: Number(map[name] && map[name].at) || 0 }))
        .sort((left, right) => left.at - right.at)
      let total = 0
      for (const name of names) total += entryChars(map[name])
      let index = 0
      while ((ordered.length - index > maxEntries || total > maxChars) && ordered.length - index > 1) {
        const victim = ordered[index]
        index += 1
        if (victim === undefined || victim.name === keepKey) continue
        total -= entryChars(map[victim.name])
        delete map[victim.name]
      }
    }

    /** Forget every cached explanation. */
    function cacheClear() {
      try {
        window.localStorage.removeItem(CACHE_KEY)
      } catch {
        /* nothing durable to clear */
      }
    }

    /** The most recently produced explanation, or null. */
    /**
     * Every cached explanation as a flat, filterable list, newest first.
     * @returns records for the browser UI.
     */
    function cacheList() {
      const map = readCache()
      const out = []
      for (const [key, entry] of Object.entries(map)) {
        if (entry === null || typeof entry !== 'object') continue
        const text = typeof entry.text === 'string' ? entry.text : ''
        out.push({
          key,
          at: Number(entry.at) || 0,
          lang: typeof entry.lang === 'string' ? entry.lang : '',
          kind: typeof entry.kind === 'string' ? entry.kind : 'code',
          level: clamp(Number(entry.level) || 3, 1, 5),
          language: typeof entry.language === 'string' ? entry.language : '',
          chars: Number(entry.chars) || text.length,
          lines: Number(entry.lines) || 0,
          excerpt: typeof entry.excerpt === 'string' && entry.excerpt !== ''
            ? entry.excerpt
            : text.replace(/\s+/g, ' ').trim().slice(0, 240),
          code: typeof entry.code === 'string' ? entry.code : '',
          // The settled answer itself: "reopen this explanation" hands it to
          // the panel directly. It was missing from this record once, which
          // made every reopen silently re-request instead of restoring.
          text,
          mode: entry.mode === 'per-line' ? 'per-line' : 'walkthrough',
          model: typeof entry.model === 'string' ? entry.model : '',
        })
      }
      out.sort((left, right) => right.at - left.at)
      return out
    }

    /** Whether the last insert actually landed in storage. */
    let cacheWritable = true

    /** Report whether caching is currently working, for the settings page. */
    function cacheStatus() {
      return { writable: cacheWritable }
    }

    /** Report cache occupancy for the settings page. */
    function cacheStats() {
      const map = readCache()
      const keys = Object.keys(map)
      let chars = 0
      for (const name of keys) chars += entryChars(map[name])
      return { entries: keys.length, chars }
    }

    /** Identity of the block last explained, for the recall shortcut. */
    const LAST_KEY = 'dsh-code-explainer:last:v1'

    /** Record the target that was just explained. */
    function rememberLast(target) {
      try {
        window.localStorage.setItem(LAST_KEY, JSON.stringify({
          kind: target.kind,
          code: target.code,
          language: target.language || '',
        }))
      } catch {
        /* recall is a convenience; losing it is not an error */
      }
    }

    /** Read the last explained target, if any. */
    function readLast() {
      try {
        const raw = window.localStorage.getItem(LAST_KEY)
        if (raw === null) return null
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object' || typeof parsed.code !== 'string') return null
        return {
          kind: typeof parsed.kind === 'string' ? parsed.kind : 'code',
          code: parsed.code,
          language: typeof parsed.language === 'string' ? parsed.language : '',
        }
      } catch {
        return null
      }
    }

    /** Stylesheet installed once by `apply`. */
    const CSS = `
.dce-layer{position:fixed;inset:0;pointer-events:none;z-index:40;font-family:inherit}
.dce-layer *{box-sizing:border-box}
/* Settings surfaces render OUTSIDE the overlay layer, so the same
   border-box rule must cover their roots too — a content-box textarea or
   search field overflows its card once padding and border are added. */
.dce-page,.dce-row,.dce-tab,.dce-page *,.dce-row *,.dce-tab *{box-sizing:border-box}

/* Controls injected into the host's own header rows. They inherit the row's
   layout, so they read as another shipped action rather than an overlay. */
.dce-inline-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:24px;min-width:24px;padding:0 6px;margin:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:17px;font-weight:400;cursor:pointer;flex:none;vertical-align:middle}
.dce-inline-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary)}
.dce-inline-btn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dce-inline-btn[data-open]{color:var(--dsw-alias-brand-primary)}
.dce-inline-btn[data-busy] svg{animation:dce-pulse 1.2s ease-in-out infinite}
.dce-inline-caret{font-size:9px;line-height:1;opacity:.75}

/* Capsule variant for terminal cards, matched to the shipped exit-code badge:
   a neutral pill with a leading status dot. */
.dce-capsule{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;margin:0 0 0 8px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:17px;font-weight:500;cursor:pointer;flex:none;align-self:center;white-space:nowrap}
.dce-capsule:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dce-capsule:focus-visible{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dce-capsule[data-open]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dce-capsule-dot{width:4px;height:4px;border-radius:50%;background:var(--dsw-alias-label-caption);flex:none}
.dce-capsule[data-open] .dce-capsule-dot{background:var(--dsw-alias-brand-primary)}
.dce-capsule[data-busy] .dce-capsule-dot{animation:dce-pulse 1.2s ease-in-out infinite}

.dce-menu{position:fixed;pointer-events:auto;min-width:180px;padding:4px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-specific-menu,var(--dsw-alias-bg-base));box-shadow:var(--dsw-elevation-panel);display:flex;flex-direction:column;gap:2px}
.dce-menu-item{display:flex;align-items:center;gap:8px;height:30px;padding:0 9px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;text-align:start}
.dce-menu-item:hover{background:var(--dsw-alias-bg-layer-2)}
.dce-menu-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}

.dce-panel{position:fixed;pointer-events:auto;display:flex;flex-direction:column;border-radius:var(--dsw-radius-xl,12px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);overflow:hidden;font:inherit;font-size:13px;line-height:1.65}
.dce-head{display:flex;align-items:center;gap:8px;padding:8px 8px 8px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);cursor:grab;user-select:none;flex:none;touch-action:none}
.dce-title{display:flex;align-items:baseline;gap:6px;min-width:0;color:var(--dsw-alias-label-primary);font-weight:500;font-size:13px;white-space:nowrap}
.dce-title-meta{color:var(--dsw-alias-label-caption);font-weight:400;font-size:11px;overflow:hidden;text-overflow:ellipsis}
.dce-badge-cache{height:16px;padding:0 6px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;flex:none}
.dce-grow{flex:1 1 auto;min-width:0}
.dce-actions{display:flex;align-items:center;gap:2px;flex:none}
.dce-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dce-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary)}
.dce-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-icon-btn[data-active]{color:var(--dsw-alias-brand-primary)}
.dce-bar{display:flex;align-items:center;gap:4px;padding:6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex-wrap:wrap;flex:none}
.dce-bar-label{color:var(--dsw-alias-label-caption);font-size:11px;margin-inline-end:2px}
.dce-level{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.dce-level:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary)}
.dce-level[data-on]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.dce-level:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-level-num{font-variant-numeric:tabular-nums;opacity:.75}
.dce-focus{display:flex;flex-wrap:wrap;gap:5px;padding:6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-focus-label{width:100%;color:var(--dsw-alias-label-caption);font-size:11px}
.dce-focus-chip{height:22px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.dce-focus-chip[data-on]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.dce-focus-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-body{overflow:auto;overscroll-behavior:contain;padding:10px 12px 14px;min-height:64px;flex:1 1 auto;line-height:var(--dce-leading,1.65);font-size:var(--dce-body-size,13px)}
.dce-body[data-empty]{display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-caption);font-size:12px}
.dce-h{margin:12px 0 6px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dce-h:first-child{margin-top:2px}
.dce-p{margin:0 0 8px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dce-p:last-child{margin-bottom:0}
.dce-hr{border:0;border-top:.5px solid var(--dsw-alias-border-l2);margin:10px 0}
/* Measure: cap prose line length even when the panel is dragged wide —
   long lines are the number-one readability killer in floating panels. */
.dce-body .dce-p,.dce-body .dce-list,.dce-body .dce-quote{max-width:64ch}
.dce-list{margin:0 0 8px;padding-inline-start:18px;color:var(--dsw-alias-label-primary)}
.dce-list li{margin:2px 0;overflow-wrap:anywhere}
.dce-quote{margin:0 0 8px;padding:2px 0 2px 10px;border-inline-start:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dce-inline-code{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:.92em}
/* No overflow clipping on the wrapper: a clipped ancestor becomes the sticky
   context and pins the lang row to nothing. The pre carries its own radius so
   the block still reads as one rounded card. */
.dce-code{margin:0 0 10px;background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-md,8px)}
.dce-code-lang{position:sticky;top:0;z-index:1;padding:4px 10px;color:var(--dsw-alias-label-caption);font-size:11px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);border-top-left-radius:var(--dsw-radius-md,8px);border-top-right-radius:var(--dsw-radius-md,8px)}
.dce-code pre{margin:0;padding:10px;overflow:auto;max-height:260px;border-bottom-left-radius:var(--dsw-radius-md,8px);border-bottom-right-radius:var(--dsw-radius-md,8px)}
.dce-code code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-primary);white-space:pre}
.dce-foot{display:flex;align-items:flex-end;gap:6px;padding:8px 12px;border-top:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-input{flex:1 1 auto;min-height:30px;max-height:96px;resize:none;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1.5}
.dce-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.dce-send{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:none;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);cursor:pointer;flex:none}
.dce-send:disabled{opacity:.4;cursor:default}
.dce-hint{padding:0 12px 8px;color:var(--dsw-alias-label-caption);font-size:11px;flex:none}
.dce-status{display:flex;align-items:center;gap:6px;padding:4px 12px;color:var(--dsw-alias-label-caption);font-size:11px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-dot{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-brand-primary);animation:dce-pulse 1.2s ease-in-out infinite}
@keyframes dce-pulse{0%,100%{opacity:.25}50%{opacity:1}}
.dce-asked{padding:6px 12px;color:var(--dsw-alias-label-secondary);font-size:11.5px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);overflow-wrap:anywhere;flex:none}
.dce-error{padding:10px 12px;color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;flex-direction:column;gap:8px}
.dce-retry{align-self:flex-start;height:24px;padding:0 10px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dce-retry:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.dce-resize{position:absolute;top:0;bottom:0;left:0;width:6px;cursor:col-resize;background:transparent}
.dce-resize:hover{background:var(--dsw-alias-border-l1)}
/* Corner grip: width AND height in one gesture; a height is only stored
   once the reader uses it (0 = size to content). */
.dce-resize-corner{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;background:transparent;touch-action:none}
.dce-resize-corner::after{content:'';position:absolute;right:4px;bottom:4px;width:7px;height:7px;border-inline-end:1.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-bottom:1.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}
.dce-resize-corner:hover::after{border-color:var(--dsw-alias-label-caption)}

/* General-settings row (compact) */
.dce-row{border-bottom:.5px solid var(--dsw-alias-border-l2);justify-content:space-between;align-items:flex-start;gap:24px;padding:16px 0;display:flex;font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dce-row-main{min-width:0;display:flex;flex-direction:column;gap:4px;flex:1 1 auto}
.dce-row-title{font-size:14px;line-height:20px}
.dce-row-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dce-row-side{display:flex;flex-direction:column;align-items:stretch;gap:6px;flex:none;min-width:212px}
.dce-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:24px}
.dce-toggle-label{color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:18px}
.dce-select{height:28px;padding:0 26px 0 6px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l2);background-color:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;max-width:200px;appearance:none;-webkit-appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--dsw-alias-label-secondary) 50%),linear-gradient(135deg,var(--dsw-alias-label-secondary) 50%,transparent 50%);background-position:calc(100% - 13px) calc(50% + 2px),calc(100% - 9px) calc(50% + 2px);background-size:4px 4px;background-repeat:no-repeat}
.dce-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-number{width:74px;height:28px;padding:0 6px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;text-align:end}
.dce-number:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-status-line{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
.dce-status-ok{color:var(--dsw-alias-state-success-primary)}
.dce-status-warn{color:var(--dsw-alias-state-warn-primary)}
.dce-switch{position:relative;display:inline-flex;align-items:center;width:36px;height:20px;border-radius:999px;border:none;padding:0;cursor:pointer;background:var(--dsw-alias-bg-layer-2);transition:background-color .12s;flex:none}
.dce-switch[data-on]{background:var(--dsw-alias-brand-primary)}
.dce-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dce-switch-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1));transition:transform .12s}
.dce-switch[data-on] .dce-switch-knob{transform:translateX(16px)}

/* Settings surface, matched to the shipped settings cards:
   search field 36px / radius-md, cards on --dsw-alias-settings-card-*, pager row. */
.dce-tabs{display:flex;align-items:center;gap:2px;border-bottom:.5px solid var(--dsw-alias-border-l1);margin:0 0 4px}
.dce-tabnav{height:32px;padding:0 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
.dce-tabnav:hover{color:var(--dsw-alias-label-primary)}
.dce-tabnav[data-on]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-state-business-primary)}
.dce-tabnav:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dce-search{position:relative;display:flex;align-items:center;width:100%;color:var(--dsw-alias-label-tertiary)}
.dce-search > svg{position:absolute;left:12px;pointer-events:none}
.dce-search input{width:100%;height:36px;padding:0 34px 0 36px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.dce-search input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dce-search input:focus-visible{border-color:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)) 18%, transparent)}
.dce-search-clear{position:absolute;right:6px;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dce-search-clear:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dce-filters{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dce-filter{height:26px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.dce-filter:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dce-filter[data-on]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)}
.dce-filter:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dce-filter-select{height:26px;padding:0 24px 0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background-color:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;appearance:none;-webkit-appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--dsw-alias-label-secondary) 50%),linear-gradient(135deg,var(--dsw-alias-label-secondary) 50%,transparent 50%);background-position:calc(100% - 12px) calc(50% + 2px),calc(100% - 8px) calc(50% + 2px);background-size:4px 4px;background-repeat:no-repeat}
.dce-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0;padding:0;list-style:none}
@media (max-width:720px){.dce-cards{grid-template-columns:minmax(0,1fr)}}
.dce-card-item{display:flex;flex-direction:column;min-width:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);overflow:hidden}
.dce-card-item[data-open=true]{border-color:var(--dsw-alias-border-l3)}
.dce-card-btn{display:flex;flex-direction:column;align-items:stretch;gap:2px;box-sizing:border-box;width:100%;min-height:52px;flex:auto;padding:12px 14px;border:0;background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dce-card-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dce-card-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dce-card-main{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.dce-card-title2{flex:1;min-width:0;font-size:14px;font-weight:500;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-card-desc2{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-orient:vertical;text-wrap:pretty}
.dce-card-excerpt{padding:0 14px 10px;color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.5;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-orient:vertical;overflow-wrap:anywhere}
.dce-card-foot{display:flex;align-items:center;gap:8px;padding:0 14px 10px;color:var(--dsw-alias-label-tertiary);font-size:11px;flex-wrap:wrap}
.dce-tag{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.dce-pager{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0 2px;color:var(--dsw-alias-label-tertiary);font-size:12px}
.dce-pager-btns{display:flex;align-items:center;gap:4px}
.dce-pager-btn{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 7px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dce-pager-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dce-pager-btn:disabled{opacity:.4;cursor:default}
.dce-pager-btn[data-on]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.dce-empty{padding:28px 16px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12.5px}
.dce-kbd{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px}

/* Full settings page */
/* Right-sidebar tab seat */
.dce-tab{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.65}
.dce-tab-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-tab-title{font-weight:500;font-size:13px;white-space:nowrap}
.dce-tab-meta{color:var(--dsw-alias-label-caption);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-tab-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column}
.dce-tab-body > .dce-body{flex:1 1 auto}
.dce-tab-empty{display:flex;align-items:center;justify-content:center;height:100%;padding:24px;text-align:center;color:var(--dsw-alias-label-caption);font-size:12.5px}
.dce-body-empty{display:flex;align-items:center;justify-content:center;padding:30px 16px;color:var(--dsw-alias-label-caption);font-size:12px}
.dce-prompt{width:100%;min-height:64px;resize:vertical;padding:7px 9px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1.55}
.dce-prompt:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.dce-prompt-row{display:flex;flex-direction:column;gap:4px;padding:8px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.dce-prompt-row:first-of-type{border-top:none}
.dce-prompt-label{display:flex;align-items:baseline;gap:6px;font-size:12.5px;color:var(--dsw-alias-label-primary)}
.dce-prompt-hint{color:var(--dsw-alias-label-caption);font-size:11px}

/* Full settings page */
.dce-page{display:flex;flex-direction:column;gap:20px;padding:4px 2px 24px;color:var(--dsw-alias-label-primary);font-size:13px}
.dce-card{border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-xl,12px);padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-layer-1)}
.dce-card-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dce-card-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dce-field{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:30px}
.dce-field-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.dce-field-label{font-size:12.5px;line-height:18px}
.dce-field-hint{color:var(--dsw-alias-label-caption);font-size:11.5px;line-height:16px}
.dce-field-side{display:flex;align-items:center;gap:8px;flex:none}
.dce-button{height:28px;padding:0 12px;border-radius:var(--dsw-radius-sm,6px);border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer}
.dce-button:hover{background:var(--dsw-alias-bg-layer-2)}
.dce-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-button[data-danger]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dce-note-warn{color:var(--dsw-alias-state-warn-primary)}
.dce-note{color:var(--dsw-alias-label-caption);font-size:11.5px;line-height:17px}

/* Per-line rows: number, the source line, its note. Code excerpts keep the
   shipped monospace face and never wrap (ellipsis instead), so the table's
   rhythm matches the block it explains. */
.dce-perline{display:flex;flex-direction:column;gap:0;padding:6px 6px 12px}
.dce-pl-row{display:flex;align-items:baseline;gap:8px;padding:3px 6px;border-radius:var(--dsw-radius-sm,6px);cursor:pointer}
.dce-pl-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.dce-pl-row:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dce-pl-num{flex:none;min-width:2ch;color:var(--dsw-alias-label-caption);font-family:var(--ds-font-family-code);font-size:11px;text-align:end;user-select:none}
.dce-pl-code{flex:none;max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:11.5px}
.dce-pl-note{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.55}
.dce-foot-nofollow{align-items:center;justify-content:center;gap:10px}
/* The ask row must fill the foot: without flex:1 the wrapper shrinks to its
   content and the textarea piles up on the left at any panel width. */
.dce-foot-row{display:flex;align-items:flex-end;gap:6px;flex:1 1 auto;min-width:0}
/* With a quote riding along, the foot stacks: chip above, ask row below. */
.dce-foot-quote{flex-direction:column;align-items:stretch}
/* Follow-up presets sit above the ask box once an answer has settled; the
   border belongs to this row, so the foot below drops its own. */
.dce-followups{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:6px 12px 0;border-top:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-followups + .dce-foot{border-top:none}
.dce-followups-label{color:var(--dsw-alias-label-caption);font-size:11px;margin-inline-end:2px}
.dce-trunc{padding:2px 0 8px;font-size:11.5px}
/* Single-line control capsule + its anchored popover (the official Pill+Menu
   pattern): the panel top keeps one slim row; the selectors live behind it. */
.dce-pill-row{display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none}
.dce-pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;line-height:17px;cursor:pointer;flex:none}
.dce-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dce-pill:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dce-pill[data-open]{color:var(--dsw-alias-brand-primary)}
.dce-pill-dim{color:var(--dsw-alias-label-caption)}
.dce-pop{position:fixed;pointer-events:auto;display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);box-shadow:var(--dsw-elevation-panel);z-index:1}
.dce-pop-label{color:var(--dsw-alias-label-caption);font-size:11px}
.dce-pop-levels{display:flex;flex-direction:column;gap:2px}
.dce-pop-level{display:flex;align-items:center;gap:8px;height:28px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;cursor:pointer;text-align:start}
.dce-pop-level:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dce-pop-level:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dce-pop-level[data-on]{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.dce-pop-level .dce-level-num{width:12px;text-align:end}
.dce-pop-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dce-linklike{height:auto;padding:0;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11.5px;line-height:17px;cursor:pointer}
.dce-linklike:hover{text-decoration:underline;text-underline-offset:3px;text-decoration-style:dotted}
.dce-linklike:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
/* Hover and locate highlights land as attributes on the shipped line spans
   (class "line"): attributes are inert to React, and neither rule touches the
   line's height, spacing or white-space, so the block's own layout is untouched. */
[data-code-block-content] .line[data-dce-line-active]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}
[data-code-block-content] .line[data-dce-line-flash]{animation:dce-line-flash 1.2s ease-out}
@keyframes dce-line-flash{0%,35%{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.24))}100%{background:transparent}}
/* Inline per-line notes: drawn in the fixed overlay at each line's viewport
   rectangle, so the code block's own layout is never touched. */
.dce-notes-layer{position:fixed;inset:0;pointer-events:none;z-index:40}
.dce-inline-note{position:absolute;display:flex;gap:6px;align-items:baseline;max-width:340px;padding:2px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;line-height:17px;white-space:normal;overflow:hidden}
/* Official reference look: the blue the app's own quoted mentions use. */
.dce-quote-chip{display:flex;align-items:center;gap:6px;margin-bottom:6px;padding:3px 8px;border-radius:var(--dsw-radius-md,8px);border:.5px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-state-business-primary);font-size:11.5px;line-height:17px;flex:none}
.dce-quote-chip-label{flex:none;font-weight:500}
.dce-quote-chip-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-quote-chip-x{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none}
.dce-quote-chip-x:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dce-quote-chip-x:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
/* Reading-tab preview: same vars the live panel uses, so the settings page
   shows exactly what a change buys. */
.dce-preview{border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);padding:10px 12px;line-height:var(--dce-leading,1.65);font-size:var(--dce-body-size,13px)}
@media (prefers-reduced-motion:reduce){.dce-dot,.dce-inline-btn[data-busy] svg,.dce-capsule[data-busy] .dce-capsule-dot{animation:none}.dce-level,.dce-focus-chip,.dce-switch,.dce-switch-knob,.dce-inline-btn,.dce-capsule{transition:none}[data-code-block-content] .line[data-dce-line-flash]{animation:none;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}}
`

    /** Default placement of the floating explanation panel. */
    function placementPref() {
      const stored = readPrefs()
      return stored.placement === 'center' || stored.placement === 'left' ? stored.placement : 'beside'
    }

    /**
     * The remembered drag offset for one placement mode.
     *
     * Offsets are kept per mode because "beside the code" and "page centre" are
     * different starting points: applying a centre drag to a beside panel would
     * shove it off the block it describes.
     * @param placement - "beside", "center" or "left".
     * @returns the stored offset, or a zero offset when none is remembered.
     */
    function storedOffset(placement) {
      const stored = readPrefs()
      const offsets = stored.offsets
      const entry = offsets !== null && typeof offsets === 'object' ? offsets[placement] : null
      if (entry === null || typeof entry !== 'object') return { x: 0, y: 0 }
      const x = Number(entry.x)
      const y = Number(entry.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 }
      // A stale drag from a wider window could otherwise park the panel off-screen.
      return { x: clamp(Math.round(x), -600, 600), y: clamp(Math.round(y), -600, 600) }
    }

    /**
     * Remember the current drag offset for one placement mode.
     * @param placement - "beside", "center" or "left".
     * @param offset - the panel offset to store.
     */
    function rememberOffset(placement, offset) {
      const stored = readPrefs()
      const previous = stored.offsets !== null && typeof stored.offsets === 'object' ? stored.offsets : {}
      writePrefs({ offsets: { ...previous, [placement]: { x: offset.x, y: offset.y } } })
    }

    /** Where explanations open: a floating panel over the code, or a sidebar tab. */
    function seatPref() {
      const stored = readPrefs()
      return stored.seat === 'sidebar' ? 'sidebar' : 'float'
    }

    /** The reader's active language, read cheaply from the locale service. */
    function activeLang() {
      try {
        const service = localeService
        if (service !== null && typeof service.getLocale === 'function') {
          const snapshot = service.getLocale()
          if (snapshot !== null && snapshot !== undefined && snapshot.active) return langOf(snapshot.active)
        }
      } catch {
        /* fall through to the browser language */
      }
      return langOf(typeof navigator === 'undefined' ? 'zh' : navigator.language)
    }

    /**
     * Extract the transcript of one terminal card.
     *
     * `innerText` follows layout, so each rendered line becomes a real newline —
     * which is exactly what the transcript is. `textContent` would concatenate
     * them and lose the command/output boundary.
     * @param card - a `[data-terminal]` element.
     * @returns the transcript, trailing blanks trimmed.
     */
    function extractTerminalText(card) {
      // The header carries the shipped copy button and this plugin's own control;
      // neither belongs in what the model reads.
      const body = card.children.length > 1 ? card.children[card.children.length - 1] : card
      return textOfElement(body)
    }

    /**
     * Reader-visible text of one element, excluding injected controls.
     *
     * A browser's innerText walks the rendered tree, so it picks up button
     * labels and this plugin's own injected control. Copying a clone and
     * removing our nodes is the only reliable way to exclude them.
     * @param node - element to read.
     * @returns its text with plugin chrome removed and trailing blanks trimmed.
     */
    function textOfElement(node) {
      if (node === null || node === undefined) return ''
      const parts = []
      collectText(node, parts)
      return parts.join('').replace(/[ \t]+$/gm, '').replace(/\s+$/, '')
    }

    /**
     * Gather text from a subtree while skipping interface chrome.
     *
     * The banner carries the language label and the shipped copy control, and
     * this plugin inserts its own control into it. None of that is content, so a
     * direct walk is used rather than cloning the subtree and mutating the copy.
     * @param node - current element.
     * @param parts - accumulator for text fragments.
     */
    function collectText(node, parts) {
      if (node === null || node === undefined) return
      if (node.nodeType === 3) {
        if (typeof node.textContent === 'string') parts.push(node.textContent)
        return
      }
      if (node.nodeType === 1
        && (node.hasAttribute('data-dce') || node.hasAttribute('data-code-block-banner'))) {
        return
      }
      const children = node.children || []
      if (children.length === 0) {
        // A leaf element: its text lives either in a text-node child (handled
        // above) or directly on the element. Read whichever is present.
        const own = typeof node.ownText === 'string' ? node.ownText : ''
        const raw = own !== '' ? own : (typeof node.textContent === 'string' ? node.textContent : '')
        if (raw !== '') parts.push(raw)
        return
      }
      for (const child of children) collectText(child, parts)
    }

    /**
     * The patch lines of a diff card, without its banner.
     * @param card - a [data-diff] element.
     * @returns the diff text.
     */
    function diffTextOf(card) {
      const body = card.lastElementChild
      // The shipped diff card ends with its body; a single-child card is the body.
      return textOfElement(body === null || body === undefined || body === card ? card : body)
    }

    /** Describe the exit status of a terminal card, when it failed. */
    /**
     * Resolve the code target represented by one rendered element pair.
     * @param kind - `code` for a Markdown fence, `terminal` for a command card.
     * @param element - the block/card element.
     * @param code - its extracted text.
     * @param language - banner language, blank for terminals.
     * @param selection - selected fragment, blank for whole-block requests.
     * @returns a target descriptor.
     */
    function makeTarget(kind, element, code, language, selection) {
      return {
        kind,
        el: element,
        measureEl: element,
        code,
        selection: selection || '',
        language: kind === 'terminal' ? '' : language,
        // The Host branches its prompt on this, so the kind travels verbatim.
        reportKind: kind,
      }
    }

    /**
     * Find the host header row a control should be injected into.
     *
     * Two shipped layouts exist and both keep their action area as the banner's
     * last child (the icon row) or carry their actions inline (the text-button
     * row); the terminal card keeps its actions in the header's first div.
     * @param block - the Markdown block card.
     * @returns the element to append the control to, or null.
     */
    function bannerHostOf(block) {
      const banner = block.querySelector('[data-code-block-banner]')
      if (banner === null) return null
      // The trailing child is the shipped action row in both layouts; a banner
      // without one (a title-only card) takes the control in the heading itself.
      const last = banner.lastElementChild
      if (last === null || last === undefined) return banner
      return last !== banner ? last : banner
    }

    /** Find the terminal card's header row. */
    function terminalHostOf(card) {
      const header = card.firstElementChild
      if (header === null || header === undefined) return null
      return header
    }

    /**
     * Collect every code-bearing element currently in the document.
     *
     * This is the coverage contract: Markdown fences, terminal/command cards and
     * bare `<pre>` blocks are all included, so a control appears wherever the
     * harness shows code — during streaming, in reasoning, in tool rows, in the
     * trajectory panel, in previews, and after the turn settles.
     * @returns descriptors for injection.
     */
    function collectTargets() {
      const out = []

      for (const content of Array.from(document.querySelectorAll('[data-code-block-content]'))) {
        if (content.closest('[data-dce-skip]') !== null) continue
        const block = blockOf(content)
        if (block === null || block.isConnected === false) continue
        const code = extractCodeText(content)
        if (code.trim() === '') continue
        const host = bannerHostOf(block)
        if (host === null) continue
        out.push({ target: makeTarget('code', block, code, languageOf(block), ''), host, variant: 'inline' })
      }

      for (const card of Array.from(document.querySelectorAll('[data-terminal]'))) {
        // Nested cards belong to their outer card's transcript.
        if (card.parentElement !== null && card.parentElement.closest('[data-terminal]') !== null) continue
        if (card.isConnected === false) continue
        const code = extractTerminalText(card)
        if (code.trim() === '') continue
        const host = terminalHostOf(card)
        if (host === null) continue
        out.push({ target: makeTarget('terminal', card, code, '', ''), host, variant: 'capsule' })
      }

      // Diff cards: a patch, so the prompt must talk about changes, not code.
      for (const card of Array.from(document.querySelectorAll('[data-diff]'))) {
        if (card.closest('[data-dce-skip]') !== null) continue
        if (card.isConnected === false) continue
        const code = diffTextOf(card)
        if (code.trim() === '') continue
        const host = bannerHostOf(card)
        if (host === null) continue
        out.push({ target: makeTarget('diff', card, code, '', ''), host, variant: 'inline' })
      }

      // Read cards: a numbered source excerpt with its own gutter markup.
      for (const card of Array.from(document.querySelectorAll('[data-read]'))) {
        if (card.closest('[data-dce-skip]') !== null) continue
        if (card.isConnected === false) continue
        const code = textOfElement(card)
        if (code.trim() === '') continue
        const host = bannerHostOf(card)
        if (host === null) continue
        out.push({ target: makeTarget('read', card, code, languageOf(card), ''), host, variant: 'inline' })
      }

      // Search results: a list of matches, explained as "what was found".
      for (const card of Array.from(document.querySelectorAll('[data-search]'))) {
        if (card.closest('[data-dce-skip]') !== null) continue
        if (card.isConnected === false) continue
        const code = textOfElement(card)
        if (code.trim() === '') continue
        const host = card.firstElementChild
        if (host === null || host === undefined) continue
        out.push({ target: makeTarget('search', card, code, '', ''), host, variant: 'inline' })
      }

      // A bare <pre> outside the Markdown renderer (third-party surfaces).
      for (const pre of Array.from(document.querySelectorAll('pre'))) {
        if (pre.closest('[data-code-block-content]') !== null) continue
        if (pre.closest('[data-terminal]') !== null) continue
        if (pre.closest('[data-dce-skip]') !== null) continue
        const code = extractCodeText(pre)
        if (code.trim().length < 12) continue
        out.push({ target: makeTarget('code', pre, code, '', ''), host: pre, variant: 'orphan' })
      }

      const counts = {}
      for (const entry of out) counts[entry.target.kind] = (counts[entry.target.kind] || 0) + 1
      logDebug('scan', out.length + ' target(s): '
        + Object.keys(counts).map((k) => k + '=' + counts[k]).join(' '))
      return out
    }
    // ---- header-row injection -------------------------------------------
    // The control belongs INSIDE the shipped header row, beside copy and
    // wrap, so it reads as another native action instead of a floating
    // overlay. Host rows are React-owned, which is why the injected node is
    // written once and then left alone: no React state flows into it, it
    // carries its own listeners and aria state, and it is marked `data-dce`
    // so every scan skips it and the reconciler's own nodes stay untouched.
    /** Mounted controls, keyed by the host element carrying them. */
    const mounted = new Map()

    /** Tab kind this plugin registers in the right sidebar. */
    const SIDEBAR_KIND = 'dsh-code-explainer'

    /**
     * Target the sidebar tab is describing.
     *
     * The tab body is a separate React root from the overlay panel, so it cannot
     * receive props. This tiny store is the hand-off, and it also lets an open
     * tab follow the block the reader picks next.
     */
    const sidebarDraft = {
      target: null,
      listeners: new Set(),
    }

    /**
     * Reopens the most recently explained block.
     *
     * Published by the mounted reader component, because the shortcut is
     * registered in `apply` while the panel state lives in the component. When
     * no component is mounted the shortcut is a no-op rather than an error.
     * @returns whether a recall actually opened something.
     */
    function recallLast() {
      const last = readLast()
      if (last === null) return false
      const handler = recallHandler.current
      if (handler === null) return false
      try {
        handler(last)
        return true
      } catch {
        return false
      }
    }

    /** The mounted component publishes its recall entry point here. */
    const recallHandler = { current: null }

    /** Service handles captured by `apply`; read lazily by the component. */
    const rightbarRef = { current: null }

    /** Whether the right-sidebar service is present in this profile. */
    function sidebarSeatAvailable() {
      const right = rightbarRef.current
      return right !== null && typeof right.openTab === 'function'
    }

    /**
     * Shared explanation store.
     *
     * The explanation can be shown in the floating panel or in a right-sidebar
     * tab. Both seats must show the same answer and both must drive the same
     * request, so neither owns it: the {@link CodeExplainer} component publishes
     * its state and its actions here, and every seat subscribes.
     */
    const explainHub = {
      /** Latest published panel state, or null when nothing is shown. */
      state: null,
      /** Seat that owns presentation: 'float' or 'sidebar'. */
      seat: 'float',
      /** Seats currently subscribed. */
      listeners: new Set(),
      /** Actions published by the owner component. */
      actions: {
        changeLevel: () => {},
        toggleFocus: () => {},
        submit: () => {},
        ask: () => {},
        regenerate: () => {},
        close: () => {},
        setQuestion: () => {},
        stop: () => {},
        switchMode: () => {},
      },
    }

    /** Publish one state to every seat. */
    function publishExplanation(state, seat) {
      explainHub.state = state
      if (seat !== undefined) explainHub.seat = seat
      for (const listener of explainHub.listeners) {
        try {
          listener(state)
        } catch {
          /* one seat failing must not break the others */
        }
      }
    }

    /** Live state the injector reads without re-rendering React. */
    const live = {
      /** Callbacks published by the mounted component. */
      onExplain: () => {},
      onToggle: () => {},
      sync: () => {},
      /** Current panel identity, so a control can paint its own open state. */
      panelEl: null,
      panelLevel: 3,
      panelMode: 'walkthrough',
      panelStreaming: false,
    }

    /** Build the control for the Markdown banner layout: icon + caret only. */
    function buildInlineControl(copy, target) {
      const root = document.createElement('button')
      root.type = 'button'
      root.setAttribute('data-dce', '')
      root.className = 'dce-inline-btn'
      root.setAttribute('aria-expanded', 'false')
      root.title = copy.blockAction
      root.setAttribute('aria-label', copy.blockAction)

      const iconNode = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      iconNode.setAttribute('width', '13')
      iconNode.setAttribute('height', '13')
      iconNode.setAttribute('viewBox', '0 0 16 16')
      iconNode.setAttribute('fill', 'none')
      iconNode.setAttribute('aria-hidden', 'true')
      iconNode.style.display = 'block'
      iconNode.style.flex = 'none'
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', 'M8 2.2 9.2 6.3 13.3 7.5 9.2 8.7 8 12.8 6.8 8.7 2.7 7.5 6.8 6.3Z')
      path.setAttribute('stroke', 'currentColor')
      path.setAttribute('stroke-width', '1.4')
      path.setAttribute('stroke-linejoin', 'round')
      iconNode.append(path)
      root.append(iconNode)

      const caret = document.createElement('span')
      caret.className = 'dce-inline-caret'
      caret.setAttribute('aria-hidden', 'true')
      caret.textContent = '▾'
      root.append(caret)

      root.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        live.onToggle(target)
      })
      // preventDefault on the press keeps the browser from collapsing the
      // reader's text selection, so pressing Explain with lines selected
      // still explains the fragment; stopPropagation keeps the banner's own
      // clickables out of the press. The banner sits in a clickable area in
      // some surfaces, so presses stay inert either way.
      root.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        event.stopPropagation()
      })
      root.addEventListener('dblclick', (event) => event.stopPropagation())

      return {
        root,
        paint() {
          const isOpen = live.panelEl !== null && live.panelEl === target.measureEl
          if (isOpen) {
            root.setAttribute('data-open', '')
            root.setAttribute('aria-expanded', 'true')
            caret.textContent = '▴'
          } else {
            root.removeAttribute('data-open')
            root.setAttribute('aria-expanded', 'false')
            caret.textContent = '▾'
          }
          if (isOpen && live.panelStreaming) root.setAttribute('data-busy', '')
          else root.removeAttribute('data-busy')
        },
      }
    }

    /** Build the capsule shown on terminal cards, beside the exit status. */
    function buildCapsule(copy, target) {
      const root = document.createElement('button')
      root.type = 'button'
      root.setAttribute('data-dce', '')
      root.className = 'dce-capsule'
      root.setAttribute('aria-expanded', 'false')
      root.title = copy.terminalAction
      root.setAttribute('aria-label', copy.terminalAction)

      const dot = document.createElement('span')
      dot.className = 'dce-capsule-dot'
      dot.setAttribute('aria-hidden', 'true')
      root.append(dot)

      const label = document.createElement('span')
      label.textContent = copy.explainShort
      root.append(label)

      const caret = document.createElement('span')
      caret.className = 'dce-inline-caret'
      caret.setAttribute('aria-hidden', 'true')
      caret.textContent = '▾'
      root.append(caret)

      root.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        live.onToggle(target)
      })
      // Same as the banner button: keep a live selection alive through the press.
      root.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        event.stopPropagation()
      })
      root.addEventListener('dblclick', (event) => event.stopPropagation())

      return {
        root,
        paint() {
          const isOpen = live.panelEl !== null && live.panelEl === target.measureEl
          if (isOpen) {
            root.setAttribute('data-open', '')
            root.setAttribute('aria-expanded', 'true')
            label.textContent = copy.collapseShort
            caret.textContent = '▴'
          } else {
            root.removeAttribute('data-open')
            root.setAttribute('aria-expanded', 'false')
            label.textContent = copy.explainShort
            caret.textContent = '▾'
          }
          if (isOpen && live.panelStreaming) root.setAttribute('data-busy', '')
          else root.removeAttribute('data-busy')
        },
      }
    }

    /** Whether an entry is still worth a control (its host is in the document). */
    function entryAlive(entry) {
      if (entry === null || entry === undefined) return false
      const host = entry.host
      if (host === null || host === undefined) return false
      return host.isConnected !== false
    }

    /**
     * Mount, refresh and retire controls so every code-bearing element carries
     * exactly one.
     *
     * Idempotent: an element already carrying a control is repainted, never
     * duplicated, which is what lets this run on every mutation.
     */
    function syncControls() {
      const copy = COPY[activeLang()]
      const settings = readPrefs()
      // The toggles decide which families get an entry point at all.
      const allowInline = settings.inlineControls !== false
      const allowTerminal = settings.terminalControls !== false
      let wanted
      try {
        wanted = collectTargets()
      } catch (error) {
        // A single malformed card must not take the whole scan down: that is
        // what silently killed every entry point once (a record without its
        // host element threw and aborted the loop before any control mounted).
        warnOnce('scan', error)
        return
      }
      const seen = new Set()

      for (const item of wanted) {
        const { target, host, variant } = item
        if (host === null || host === undefined) continue
        // A disabled family is not merely hidden: it gets no control, and any
        // control left from before is retired by the sweep below.
        const concealed = variant === 'capsule' ? !allowTerminal : !allowInline
        if (concealed) continue
        seen.add(host)
        try {
          const existing = mounted.get(host)
          if (existing !== undefined) {
            existing.target.code = target.code
            existing.paint()
            continue
          }
          const control = variant === 'capsule'
            ? buildCapsule(copy, target)
            : buildInlineControl(copy, target)
          // Capsules sit after the shipped status text; inline buttons lead the
          // action row, matching where the shipped icon buttons already are.
          // The banner carries exactly ONE plugin word ("解释"): per-line lives
          // inside the panel and the context menu, not as more banner text.
          if (variant === 'capsule') host.append(control.root)
          else host.insertBefore(control.root, host.firstChild)
          // The retirement pass needs the host element too, so the record keeps it.
          mounted.set(host, { ...control, target, host })
          control.paint()
        } catch (error) {
          // One surface refusing the insertion (a detached node, a locked
          // record) must not stop the remaining blocks from getting controls.
          warnOnce('inject', error)
        }
      }

      for (const [host, entry] of Array.from(mounted)) {
        const stillPresent = seen.has(host)
        if (!stillPresent || !entryAlive(entry)) {
          try {
            entry.root.remove()
          } catch {
            /* already detached */
          }
          if (entry.perLine !== null && entry.perLine !== undefined) {
            try {
              entry.perLine.root.remove()
            } catch {
              /* already detached */
            }
          }
          mounted.delete(host)
        }
      }
    }

    /** Report one repeated failure once, so a broken surface is visible in the log. */
    const reported = new Set()
    function warnOnce(scope, error) {
      if (reported.has(scope)) return
      reported.add(scope)
      logWarn(scope + ' failed', String(error && error.message ? error.message : error))
    }

    /** Repaint every mounted control without rescanning the document. */
    function paintControls() {
      for (const entry of mounted.values()) entry.paint()
    }

    /** Remove every control this client injected. */
    function teardownControls() {
      for (const entry of mounted.values()) entry.root.remove()
      mounted.clear()
    }

    // ---- request execution ----------------------------------------------

    /** Largest code payload the Host accepts; oversized sources are cut here. */
    const MAX_SEND_CODE = 32_000

    /**
     * Host error literals mapped to reader-facing copy.
     *
     * Each entry is written as `(copy) => copy.<key>` so the copy audit sees
     * the key in use. Anything not listed (dynamic provider failures, aborts)
     * passes through verbatim rather than being guessed at.
     */
    const HOST_ERRORS = {
      'code is required': (copy) => copy.errCodeRequired,
      'payload too large': (copy) => copy.errTooLarge,
      'invalid JSON body': (copy) => copy.errBadBody,
      'no model service in this profile': (copy) => copy.errNoService,
      'no model route is available yet; send one message first': (copy) => copy.errNoRoute,
      'unauthorized': (copy) => copy.errUnauthorized,
    }

    /** Localize one Host error string when it is a known literal. */
    function localizeHostError(message, copy) {
      const render = HOST_ERRORS[typeof message === 'string' ? message : '']
      return render === undefined ? String(message) : render(copy)
    }

    /**
     * Write one SSE explanation request.
     *
     * Cached answers are served without touching the network at all, which is
     * the whole point of the durable cache: re-reading a block or switching
     * back to a grade costs nothing.
     *
     * @param request - the full request payload plus its cache identity.
     * @param handlers - `{ onMeta, onDelta, onDone, onError }`.
     * @returns an abort function.
     */
    function streamExplanation(request, handlers) {
      const controller = new AbortController()
      const mode = request.mode === 'per-line' ? 'per-line' : 'walkthrough'
      const key = cacheKeyOf(
        request.target,
        request.level,
        request.focus,
        mode === 'per-line' ? '' : templateIdentityOf(request.custom, request.level),
        activeLang(),
        mode,
      )
      const isFollowup = request.question !== ''
      const started = Date.now()

      if (!isFollowup) {
        const cached = cacheGet(key)
        if (cached !== null && request.bypassCache !== true) {
          logDebug('request', 'cache hit ' + key + ' (' + request.target.kind + ' L' + request.level + (mode === 'per-line' ? ' per-line' : '') + ')')
          // The stored route answers "which model produced this" for a hit too.
          if (cached.model !== '' && typeof handlers.onMeta === 'function') handlers.onMeta({ model: cached.model })
          handlers.onDelta(cached.text)
          handlers.onDone({ cached: true })
          return () => {}
        }
      }

      logDebug('request', 'POST ' + request.target.kind + ' L' + request.level
        + (mode === 'per-line' ? ' per-line' : '')
        + (isFollowup ? ' followup' : ''))

      ;(async () => {
        try {
          const response = await window.fetch(`${ROUTE}/explain`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              code: request.target.code,
              selection: request.target.selection,
              language: request.target.language,
              kind: request.target.kind,
              level: request.level,
              route: readPrefs().route ?? null,
              custom: mode === 'per-line' ? undefined : customPromptOf(request.level),
              focus: request.focus,
              question: request.question,
              history: request.history,
              lang: activeLang(),
              ...(mode === 'per-line' ? { mode: 'per-line' } : {}),
            }),
            credentials: 'same-origin',
            signal: controller.signal,
          })
          if (!response.ok) {
            let message = `HTTP ${response.status}`
            try {
              const detail = await response.json()
              if (detail !== null && typeof detail === 'object') {
                if (typeof detail.error === 'string') message = detail.error
                else if (typeof detail.message === 'string') message = detail.message
              }
            } catch {
              /* keep the status text */
            }
            logError('request', request.target.kind + ' L' + request.level + ' failed: ' + message)
            handlers.onError(localizeHostError(message, COPY[activeLang()]))
            return
          }
          if (response.body === null || typeof response.body.getReader !== 'function') {
            handlers.onError(COPY[activeLang()].failed)
            return
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let text = ''
          // Which route the Host says it dispatched through; recorded with the
          // cached answer so a later hit can still say "answered by model X".
          let sawModel = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let cut = buffer.indexOf('\n\n')
            while (cut >= 0) {
              const raw = buffer.slice(0, cut)
              buffer = buffer.slice(cut + 2)
              const line = raw.split('\n').filter((entry) => entry.indexOf('data: ') === 0)[0]
              if (line !== undefined) {
                let event = null
                try {
                  event = JSON.parse(line.slice(6))
                } catch {
                  event = null
                }
                if (event !== null && event.type === 'meta') {
                  sawModel = typeof event.model === 'string' ? event.model : ''
                  if (typeof handlers.onMeta === 'function') handlers.onMeta(event)
                } else if (event !== null && event.type === 'delta' && typeof event.text === 'string') {
                  text += event.text
                  handlers.onDelta(text)
                } else if (event !== null && event.type === 'error') {
                  const raw2 = typeof event.message === 'string' && event.message !== '' ? event.message : COPY[activeLang()].failed
                  handlers.onError(localizeHostError(raw2, COPY[activeLang()]))
                  return
                } else if (event !== null && event.type === 'done') {
                  if (!isFollowup && text !== '') {
                    cachePut(key, text, {
                      lang: activeLang(),
                      kind: request.target.kind,
                      level: request.level,
                      language: request.target.language,
                      code: request.target.code,
                      mode,
                      model: sawModel,
                    })
                  }
                  logDebug('request', 'done in ' + (Date.now() - started) + 'ms, ' + text.length + ' chars'
                    + (mode === 'per-line' ? (parsePerLine(text) !== null ? ' per-line parsed' : ' PER-LINE UNPARSEABLE') : '')
                    + (isFollowup ? ' (followup, not cached)' : ' (cached)'))
                  handlers.onDone({ cached: false })
                  return
                }
              }
              cut = buffer.indexOf('\n\n')
            }
          }
          if (!isFollowup && text !== '') {
            cachePut(key, text, {
              lang: activeLang(),
              kind: request.target.kind,
              level: request.level,
              language: request.target.language,
              code: request.target.code,
              mode,
              model: sawModel,
            })
          }
          handlers.onDone({ cached: false })
        } catch (error) {
          if (error !== null && error !== undefined && error.name === 'AbortError') {
            logDebug('request', 'aborted after ' + (Date.now() - started) + 'ms')
            return
          }
          logError('request', String((error && error.message) || error))
          handlers.onError(String((error && error.message) || error))
        }
      })()

      return () => controller.abort()
    }

    /**
     * Built-in instruction text for one grade, mirrored from the Host table.
     *
     * The settings page shows it as placeholder text so a reader editing a
     * template can see what they are replacing. The Host stays authoritative:
     * an empty field means "use the Host's shipped text".
     * @param id - grade id.
     * @param lang - active language.
     * @returns the built-in instruction, or an empty string when unknown.
     */
    function builtinInstruction(id, lang) {
      const entry = LEVELS.find((level) => level.id === id)
      return entry === undefined ? '' : (entry.instruction === undefined ? '' : entry.instruction[lang] || '')
    }

    /**
     * The template text one request will actually send for its grade.
     *
     * This is part of the cache identity: an answer produced under a different
     * template is not an answer to the current question.
     * @param custom - `{ templates, extra }` as sent.
     * @param level - the grade being requested.
     * @returns a stable string describing the customisation in force.
     */
    function templateIdentityOf(custom, level) {
      if (custom === undefined || custom === null) return ''
      const templates = custom.templates !== null && typeof custom.templates === 'object' ? custom.templates : {}
      const own = typeof templates[String(level)] === 'string' ? templates[String(level)] : ''
      const extra = typeof custom.extra === 'string' ? custom.extra : ''
      return own + '\u0001' + extra
    }

    /**
     * Assemble the reader's custom prompt settings for one request.
     * @param level - the grade being requested.
     * @returns `{ templates, extra }`, or undefined when nothing is customised.
     */
    function customPromptOf(level) {
      const stored = readPrefs()
      const templates = stored.templates !== null && typeof stored.templates === 'object' ? stored.templates : {}
      const own = templates[String(level)]
      const extra = typeof stored.promptExtra === 'string' ? stored.promptExtra : ''
      if ((typeof own !== 'string' || own.trim() === '') && extra.trim() === '') return undefined
      // Only the grade being requested travels: the rest stay local, so a
      // request never carries text the model will not use.
      const picked = typeof own === 'string' && own.trim() !== '' ? { [String(level)]: own } : {}
      return { templates: picked, extra }
    }

    /** Download every dispatchable model route for the settings picker. */
    async function fetchRoutes() {
      try {
        const response = await window.fetch(ROUTE + '/models', { credentials: 'same-origin' })
        if (!response.ok) return []
        const payload = await response.json()
        if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.options)) return []
        return payload.options.filter((entry) => entry !== null && typeof entry === 'object'
          && typeof entry.provider === 'string' && typeof entry.model === 'string')
      } catch {
        return []
      }
    }

    /** Download the Host status: which model route an explanation would use. */
    async function fetchStatus() {
      try {
        // The chosen route rides along so the Host can answer "would THIS route
        // be in force" through the same guarded resolution a real request
        // uses; otherwise a deliberate choice always reads as ignored.
        const route = readPrefs().route
        const query = route !== null && typeof route === 'object' && typeof route.provider === 'string'
          && typeof route.model === 'string'
          ? `?provider=${encodeURIComponent(route.provider)}&model=${encodeURIComponent(route.model)}`
          : ''
        const response = await window.fetch(`${ROUTE}/status${query}`, { credentials: 'same-origin' })
        if (!response.ok) return null
        const payload = await response.json()
        return payload !== null && typeof payload === 'object' ? payload : null
      } catch {
        return null
      }
    }

    /**
     * One labelled settings row with a trailing control.
     * @param label - row title.
     * @param hint - supporting line, or '' / undefined for none.
     * @param control - the element placed at the row's trailing edge.
     * @returns the row element.
     */
    function settingsField(label, hint, control) {
      return h('div', { className: 'dce-field' },
        h('div', { className: 'dce-field-main' },
          h('div', { className: 'dce-field-label' }, label),
          hint === '' || hint === undefined ? null : h('div', { className: 'dce-field-hint' }, hint)),
        h('div', { className: 'dce-field-side' }, control))
    }

    /**
     * One on/off switch.
     * @param value - current state.
     * @param onToggle - press handler.
     * @param label - accessible name and tooltip.
     * @returns the switch element.
     */
    function settingsToggle(value, onToggle, label) {
      return h('button', {
        type: 'button',
        'data-dce': '',
        className: 'dce-switch',
        'data-on': value ? '' : undefined,
        role: 'switch',
        'aria-checked': value === true,
        'aria-label': label,
        onClick: onToggle,
      }, h('span', { className: 'dce-switch-knob' }))
    }

    /** Page size options offered by the cache browser. */
    const PAGE_SIZES = [6, 12, 24, 48]

    /** Human label for a content kind, in the active language. */
    function kindLabelOf(kind, lang) {
      const table = {
        code: { zh: '代码块', en: 'Code block' },
        terminal: { zh: '命令', en: 'Command' },
        diff: { zh: '改动', en: 'Diff' },
        read: { zh: '文件片段', en: 'File excerpt' },
        search: { zh: '检索结果', en: 'Search result' },
      }
      const entry = table[kind] === undefined ? table.code : table[kind]
      return entry[lang]
    }

    /** Format a timestamp as a short local date-time. */
    function formatWhen(at) {
      if (!Number.isFinite(at) || at <= 0) return '—'
      const date = new Date(at)
      const pad = (value) => String(value).padStart(2, '0')
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    /**
     * The full settings page.
     *
     * Four tabs keep each concern on its own surface: behaviour, reading,
     * prompt templates, and the cached-explanation browser (searchable,
     * filterable and paginated), with the model route living on the behaviour
     * tab. The visual language — search field, cards, pager — mirrors the
     * shipped settings surfaces rather than inventing a new one.
     * @returns the page contents.
     */
    function CodeExplainerPage() {
      const [state, setState] = React.useState(() => {
        const stored = readPrefs()
        return {
          level: clamp(Number(stored.level) || 3, 1, 5),
          inlineControls: stored.inlineControls !== false,
          terminalControls: stored.terminalControls !== false,
          perLineInline: stored.perLineInline === true,
          codeMenu: stored.codeMenu !== false,
          debugLog: debugEnabled(),
          cacheEnabled: stored.cacheEnabled !== false,
          cacheEntries: clamp(Number(stored.cacheEntries) || CACHE_DEFAULT_ENTRIES, 5, 400),
          cacheChars: clamp(Number(stored.cacheChars) || CACHE_DEFAULT_CHARS, 20_000, 4_000_000),
          seat: stored.seat === 'sidebar' ? 'sidebar' : 'float',
          placement: stored.placement === 'center' || stored.placement === 'left' ? stored.placement : 'beside',
          width: clamp(Number(stored.width) || 430, 320, 780),
          panelHeight: clamp(Number(stored.panelHeight) || 0, 0, 760),
          leading: leadingPrefOf(stored),
          bodySize: bodySizePrefOf(stored),
          route: stored.route !== null && typeof stored.route === 'object' && typeof stored.route.model === 'string'
            ? stored.route.provider + '::' + stored.route.model
            : '',
          templates: typeof stored.templates === 'object' && stored.templates !== null ? stored.templates : {},
          promptExtra: typeof stored.promptExtra === 'string' ? stored.promptExtra : '',
          cache: cacheStats(),
          status: 'loading',
          model: null,
          routes: [],
        }
      })
      const [tab, setTab] = React.useState('behavior')
      const [lang, setLang] = React.useState(activeLang)
      const copy = COPY[lang]

      /** Merge one /status answer into the page, keeping the picker honest. */
      const applyStatus = (payload) => setState((current) => {
        const next = {
          ...current,
          status: payload !== null && payload.ok === true ? 'ok' : 'none',
          model: payload !== null && typeof payload.model === 'string' ? payload.model : null,
          provider: payload !== null && typeof payload.provider === 'string' ? payload.provider : null,
          // The Host reports why it picked this route; keep it so the picker can
          // tell the reader whether their own choice is actually in force.
          source: payload !== null && typeof payload.source === 'string' ? payload.source : null,
        }
        // An adapter that cannot enumerate its catalogue contributes no
        // options of its own; the route actually in force must still be
        // pickable, or the dropdown offers nothing but "follow the session".
        if (payload !== null && payload.ok === true
          && typeof payload.provider === 'string' && payload.provider !== ''
          && typeof payload.model === 'string' && payload.model !== ''
          && !current.routes.some((entry) => entry.provider === payload.provider && entry.model === payload.model)) {
          next.routes = [{
            provider: payload.provider,
            providerName: payload.provider,
            model: payload.model,
            modelName: payload.model,
          }, ...current.routes]
        }
        return next
      })

      React.useEffect(() => {
        let alive = true
        fetchStatus().then((payload) => {
          if (alive) applyStatus(payload)
        })
        fetchRoutes().then((routes) => {
          if (!alive) return
          setState((current) => ({ ...current, routes }))
        })
        return () => {
          alive = false
        }
      }, [])

      React.useEffect(() => {
        const listener = () => setLang(activeLang())
        localeReadyListeners.add(listener)
        return () => localeReadyListeners.delete(listener)
      }, [])

      const update = (patch) => {
        writePrefs(patch)
        setState((current) => ({ ...current, ...patch }))
      }

      const sourceLabel = state.source === 'requested'
        ? copy.modelSourceRequested
        : state.source === 'session'
          ? copy.modelSourceSession
          : state.source === 'default'
            ? copy.modelSourceDefault
            : state.source === 'live'
              ? copy.modelSourceLive
              : ''
      // A chosen route that the Host did not accept is the one state a reader
      // must not have to guess about.
      const routeIgnored = state.route !== '' && state.source !== null && state.source !== 'requested'
      const statusText = state.status === 'loading'
        ? copy.settingsChecking
        : state.status === 'ok'
          ? copy.settingsModelReady.replace('{model}', (state.provider || '') + ' · ' + (state.model || '—')) + sourceLabel
          : copy.settingsModelMissing
      const usageText = copy.pageCacheUsage
        .replace('{entries}', String(state.cache.entries))
        .replace('{kb}', String(Math.round(state.cache.chars / 1024)))

      // Options grouped by provider, like the shipped model picker: a flat
      // "provider · model" list scans badly once two providers are installed.
      // Deduped by route value, with "follow the session" always first.
      const routeGroups = []
      {
        const byProvider = new Map()
        for (const entry of state.routes) {
          const value = entry.provider + '::' + entry.model
          if (byProvider.has(entry.provider)) {
            const group = byProvider.get(entry.provider)
            if (!group.seen.has(value)) {
              group.seen.add(value)
              group.models.push(entry)
            }
          } else {
            byProvider.set(entry.provider, { label: entry.providerName, models: [entry], seen: new Set([value]) })
          }
        }
        for (const group of byProvider.values()) routeGroups.push(group)
      }
      const routeOptions = [h('option', { key: 'auto', value: '' }, copy.modelAuto)]
      for (const group of routeGroups) {
        routeOptions.push(h('optgroup', { key: 'g-' + group.label, label: group.label },
          group.models.map((entry) => h('option', {
            key: entry.provider + '::' + entry.model,
            value: entry.provider + '::' + entry.model,
          }, entry.modelName))))
      }

      /**
       * Record one picker choice.
       *
       * The SELECT's state holds the option VALUE (a `provider::model`
       * string); the durable preference holds the parsed object. Writing the
       * object into the select's state once made the value match no option,
       * so the picker always fell back to reading "follow the session" no
       * matter what was chosen — the route itself was stored correctly, only
       * the echo lied.
       */
      const chooseRoute = (value) => {
        const cut = value.indexOf('::')
        writePrefs({ route: value === '' || cut < 0 ? null : { provider: value.slice(0, cut), model: value.slice(cut + 2) } })
        setState((current) => ({ ...current, route: value }))
        // The status line must answer for the NEW choice, not keep describing
        // the route that was in force when the page opened.
        fetchStatus().then((payload) => applyStatus(payload))
      }

      const tabButton = (id, label) => h('button', {
        key: id,
        type: 'button',
        'data-dce': '',
        className: 'dce-tabnav',
        'data-on': tab === id ? '' : undefined,
        'aria-selected': tab === id,
        role: 'tab',
        onClick: () => setTab(id),
      }, label)

      // ---- behaviour tab -------------------------------------------------
      const behaviorTab = h('div', { key: 'behavior', className: 'dce-page' },
        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pageModelTitle),
          h('div', { className: 'dce-card-desc' }, copy.pageModelDesc),
          h('div', {
            className: 'dce-status-line ' + (state.status === 'ok' ? 'dce-status-ok' : state.status === 'none' ? 'dce-status-warn' : ''),
            role: 'status',
          }, statusText),
          routeIgnored ? h('div', { className: 'dce-status-line dce-status-warn', role: 'alert' }, copy.modelFellBack) : null,
          settingsField(copy.modelLabel, copy.modelNote,
            h('select', {
              className: 'dce-select',
              value: state.route,
              'aria-label': copy.modelLabel,
              onChange: (event) => chooseRoute(event.target.value),
            }, routeOptions))),

        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pageLayoutTitle),
          h('div', { className: 'dce-card-desc' }, copy.pageLayoutDesc),
          settingsField(copy.seatLabel, '',
            h('select', {
              className: 'dce-select',
              value: state.seat,
              'aria-label': copy.seatLabel,
              onChange: (event) => update({ seat: event.target.value === 'sidebar' ? 'sidebar' : 'float' }),
            },
            h('option', { value: 'float' }, copy.seatFloat),
            h('option', { value: 'sidebar' }, copy.seatSidebar))),
          state.seat === 'sidebar' ? null : settingsField(copy.placementLabel, '',
            h('select', {
              className: 'dce-select',
              value: state.placement,
              'aria-label': copy.placementLabel,
              onChange: (event) => update({ placement: event.target.value === 'center' || event.target.value === 'left' ? event.target.value : 'beside' }),
            },
            h('option', { value: 'beside' }, copy.placementBeside),
            h('option', { value: 'center' }, copy.placementCenter),
            h('option', { value: 'left' }, copy.placementLeft))),
          settingsField(copy.recallLabel, copy.recallHint,
            h('span', { className: 'dce-kbd' }, copy.recallKeys))),

        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pageBehaviorTitle),
          settingsField(copy.settingsDefaultLevel, copy.pageDefaultLevelHint,
            h('select', {
              className: 'dce-select',
              value: String(state.level),
              'aria-label': copy.settingsDefaultLevel,
              onChange: (event) => update({ level: clamp(Number(event.target.value) || 3, 1, 5) }),
            }, LEVELS.map((entry) => h('option', { key: entry.id, value: String(entry.id) }, entry.id + ' · ' + entry[lang])))),
          settingsField(copy.settingsCodeControls, copy.pageCodeControlsHint,
            settingsToggle(state.inlineControls, () => update({ inlineControls: !state.inlineControls }), copy.settingsCodeControls)),
          settingsField(copy.settingsTerminalControls, copy.pageTerminalControlsHint,
            settingsToggle(state.terminalControls, () => update({ terminalControls: !state.terminalControls }), copy.settingsTerminalControls)),
          settingsField(copy.settingsCodeMenu, copy.pageCodeMenuHint,
            settingsToggle(state.codeMenu, () => update({ codeMenu: !state.codeMenu }), copy.settingsCodeMenu)),
          settingsField(copy.settingsDebugLog, copy.pageDebugLogHint,
            settingsToggle(state.debugLog, () => {
              const next = !state.debugLog
              try {
                if (next) localStorage.setItem(DEBUG_KEY, '1')
                else localStorage.removeItem(DEBUG_KEY)
              } catch {
                /* storage may be unavailable; the toggle still flips in the UI */
              }
              update({ debugLog: next })
            }, copy.settingsDebugLog))),

        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pagePerLineTitle),
          h('div', { className: 'dce-card-desc' }, copy.pagePerLineDesc),
          settingsField(copy.settingsInlineNotes, copy.pageInlineNotesHint,
            settingsToggle(state.perLineInline, () => update({ perLineInline: !state.perLineInline }), copy.settingsInlineNotes)),
          h('div', { className: 'dce-note' }, copy.perLineHint)),

        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pageShortcutTitle),
          h('div', { className: 'dce-note' }, copy.shortcutHint)))

      // ---- reading tab ----------------------------------------------------
      /** One mutually-exclusive chip row (the official segmented pattern). */
      const segmented = (options, value, onPick, ariaLabel) => h('div', { className: 'dce-filters', role: 'group', 'aria-label': ariaLabel },
        options.map(({ key, label }) => h('button', {
          key,
          type: 'button',
          'data-dce': '',
          className: 'dce-filter',
          'data-on': value === key ? '' : undefined,
          'aria-pressed': value === key,
          onClick: () => onPick(key),
        }, label)))

      const readingTab = h('div', { key: 'reading', className: 'dce-page' },
        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.readTitle),
          h('div', { className: 'dce-card-desc' }, copy.readDesc),
          settingsField(copy.readLeading, copy.readLeadingHint,
            segmented([
              { key: 'compact', label: copy.leadCompact },
              { key: 'standard', label: copy.leadStandard },
              { key: 'loose', label: copy.leadLoose },
            ], state.leading, (next) => update({ leading: next }), copy.readLeading)),
          settingsField(copy.readSize, copy.readSizeHint,
            segmented([
              { key: 'small', label: copy.sizeSmall },
              { key: 'standard', label: copy.sizeStandard },
              { key: 'large', label: copy.sizeLarge },
            ], state.bodySize, (next) => update({ bodySize: next }), copy.readSize)),
          settingsField(copy.readWidth, copy.readWidthHint,
            h('select', {
              className: 'dce-select',
              value: String(state.width),
              'aria-label': copy.readWidth,
              onChange: (event) => update({ width: clamp(Number(event.target.value) || 430, 320, 780) }),
            }, [360, 430, 520, 600].map((value) => h('option', { key: value, value: String(value) }, `${value}px`)))),
          settingsField(copy.resetHeight, copy.resetHeightHint,
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-button',
              onClick: () => update({ panelHeight: 0 }),
            }, copy.resetHeight)),
          // Live preview: the same CSS vars the panel body uses, so the
          // settings page shows exactly what a change buys before leaving it.
          h('div', { className: 'dce-card-title' }, copy.readPreview),
          h('div', {
            className: 'dce-preview',
            style: {
              '--dce-leading': String(LEADING_VALUE[state.leading] || 1.65),
              '--dce-body-size': `${BODY_FONT_VALUE[state.bodySize] || 13}px`,
            },
          },
          h('div', { className: 'dce-h' }, copy.previewTitle),
          h('p', { className: 'dce-p' }, copy.previewBody),
          h('ul', { className: 'dce-list' },
            h('li', null, copy.previewItem1),
            h('li', null, copy.previewItem2)))))

      // ---- prompt tab ----------------------------------------------------
      const promptTab = h('div', { key: 'prompt', className: 'dce-page' },
        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.promptTitle),
          h('div', { className: 'dce-card-desc' }, copy.promptDesc),
          LEVELS.map((entry) => h('div', { key: entry.id, className: 'dce-prompt-row' },
            h('div', { className: 'dce-prompt-label' },
              h('span', null, entry.id + ' · ' + entry[lang]),
              h('span', { className: 'dce-prompt-hint' }, copy.promptBuiltin)),
            h('textarea', {
              'data-dce': '',
              className: 'dce-prompt',
              rows: 2,
              value: typeof state.templates[String(entry.id)] === 'string' ? state.templates[String(entry.id)] : '',
              placeholder: builtinInstruction(entry.id, lang),
              'aria-label': copy.promptTitle + ' ' + entry[lang],
              onChange: (event) => {
                const templates = { ...state.templates }
                const value = event.target.value
                if (value.trim() === '') delete templates[String(entry.id)]
                else templates[String(entry.id)] = value
                update({ templates })
              },
            }))),
          h('div', { className: 'dce-prompt-row' },
            h('div', { className: 'dce-prompt-label' }, copy.promptExtra),
            h('textarea', {
              'data-dce': '',
              className: 'dce-prompt',
              rows: 2,
              value: state.promptExtra,
              placeholder: copy.promptExtraPlaceholder,
              'aria-label': copy.promptExtra,
              onChange: (event) => update({ promptExtra: event.target.value }),
            })),
          h('div', { className: 'dce-field' },
            h('div', { className: 'dce-field-main' },
              h('div', { className: 'dce-field-label' }, copy.promptReset),
              h('div', { className: 'dce-field-hint' }, copy.promptResetHint)),
            h('div', { className: 'dce-field-side' },
              h('button', {
                type: 'button',
                'data-dce': '',
                className: 'dce-button',
                'data-danger': '',
                onClick: () => update({ templates: {}, promptExtra: '' }),
              }, copy.promptReset)))))

      // ---- cache tab -----------------------------------------------------
      const cacheTab = h(CacheBrowser, {
        key: 'cache',
        copy,
        lang,
        state,
        update,
        setState,
        usageText,
      })

      const tabs = h('div', { className: 'dce-tabs', role: 'tablist' },
        tabButton('behavior', copy.tabBehavior),
        tabButton('reading', copy.tabReading),
        tabButton('prompt', copy.tabPrompt),
        tabButton('cache', copy.tabCache))

      return h('div', { className: 'dce-page', 'data-dce': '' },
        tabs,
        tab === 'behavior' ? behaviorTab : tab === 'reading' ? readingTab : tab === 'prompt' ? promptTab : cacheTab)
    }

    /**
     * Cached-explanation browser.
     *
     * Filters by content kind, grade and language, searches the stored excerpt,
     * and pages the result so a long history stays scannable. Searching never
     * has to load answer text: the excerpt is stored alongside it.
     * @param props - `{ copy, lang, state, update, setState, usageText }`.
     * @returns the tab contents.
     */
    function CacheBrowser(props) {
      const { copy, lang, state, update, setState, usageText } = props
      const [query, setQuery] = React.useState('')
      const [kind, setKind] = React.useState('all')
      const [level, setLevel] = React.useState('all')
      const [language, setLanguage] = React.useState('all')
      const [sort, setSort] = React.useState('recent')
      const [pageSize, setPageSize] = React.useState(PAGE_SIZES[0])
      const [page, setPage] = React.useState(0)
      const [entries, setEntries] = React.useState(() => cacheList())
      const [expanded, setExpanded] = React.useState(null)

      React.useEffect(() => {
        setEntries(cacheList())
      }, [state.cache.entries])

      const filtered = React.useMemo(() => {
        const needle = query.trim().toLowerCase()
        return entries.filter((entry) => {
          if (kind !== 'all' && entry.kind !== kind) return false
          if (level !== 'all' && entry.level !== Number(level)) return false
          if (language !== 'all' && (entry.language || '') !== language) return false
          if (needle === '') return true
          return entry.excerpt.toLowerCase().includes(needle)
            || entry.language.toLowerCase().includes(needle)
            || kindLabelOf(entry.kind, lang).toLowerCase().includes(needle)
        })
      }, [entries, query, kind, level, language, lang])

      // Order is applied after filtering and before slicing, so pagination walks
      // the sorted sequence rather than sorting one page of an unsorted list.
      const ordered = React.useMemo(() => {
        const arranged = filtered.slice()
        if (sort === 'oldest') arranged.sort((left, right) => left.at - right.at)
        else if (sort === 'hard') arranged.sort((left, right) => right.level - left.level || right.at - left.at)
        else if (sort === 'easy') arranged.sort((left, right) => left.level - right.level || right.at - left.at)
        else if (sort === 'long') arranged.sort((left, right) => right.chars - left.chars || right.at - left.at)
        else arranged.sort((left, right) => right.at - left.at)
        return arranged
      }, [filtered, sort])

      const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize))
      const safePage = Math.min(page, pageCount - 1)
      const slice = ordered.slice(safePage * pageSize, safePage * pageSize + pageSize)

      const languages = Array.from(new Set(entries.map((entry) => entry.language).filter((value) => value !== ''))).sort()

      const chip = (label, active, onClick, key) => h('button', {
        key,
        type: 'button',
        'data-dce': '',
        className: 'dce-filter',
        'data-on': active ? '' : undefined,
        'aria-pressed': active,
        onClick,
      }, label)

      const kindRow = h('div', { className: 'dce-filters', role: 'group', 'aria-label': copy.filterKind },
        chip(copy.filterAll, kind === 'all', () => { setKind('all'); setPage(0) }, 'k-all'),
        ['code', 'terminal', 'diff', 'read', 'search'].map((value) => chip(
          kindLabelOf(value, lang), kind === value, () => { setKind(value); setPage(0) }, 'k-' + value)))

      const levelRow = h('div', { className: 'dce-filters', role: 'group', 'aria-label': copy.filterLevel },
        chip(copy.filterAll, level === 'all', () => { setLevel('all'); setPage(0) }, 'l-all'),
        LEVELS.map((entry) => chip(entry.id + ' ' + entry[lang], level === String(entry.id), () => { setLevel(String(entry.id)); setPage(0) }, 'l-' + entry.id)))

      const languageRow = h('div', { className: 'dce-filters', role: 'group', 'aria-label': copy.filterLanguage },
        chip(copy.filterAll, language === 'all', () => { setLanguage('all'); setPage(0) }, 'g-all'),
        languages.map((value) => chip(value, language === value, () => { setLanguage(value); setPage(0) }, 'g-' + value)))

      const sortRow = h('div', { className: 'dce-filters', role: 'group', 'aria-label': copy.filterSort },
        chip(copy.sortRecent, sort === 'recent', () => { setSort('recent'); setPage(0) }, 's-recent'),
        chip(copy.sortOldest, sort === 'oldest', () => { setSort('oldest'); setPage(0) }, 's-oldest'),
        chip(copy.sortHard, sort === 'hard', () => { setSort('hard'); setPage(0) }, 's-hard'),
        chip(copy.sortEasy, sort === 'easy', () => { setSort('easy'); setPage(0) }, 's-easy'),
        chip(copy.sortLong, sort === 'long', () => { setSort('long'); setPage(0) }, 's-long'))

      const search = h('div', { className: 'dce-search' },
        h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('circle', { cx: 7, cy: 7, r: 4.4, stroke: 'currentColor', strokeWidth: 1.4 }),
          h('path', { d: 'M10.4 10.4 13.6 13.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' })),
        h('input', {
          type: 'search',
          'data-dce': '',
          value: query,
          placeholder: copy.cacheSearch,
          'aria-label': copy.cacheSearch,
          onChange: (event) => { setQuery(event.target.value); setPage(0) },
        }),
        query === '' ? null : h('button', {
          type: 'button',
          'data-dce': '',
          className: 'dce-search-clear',
          title: copy.clearSearch,
          'aria-label': copy.clearSearch,
          onClick: () => { setQuery(''); setPage(0) },
        }, h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M4 4 12 12 M12 4 4 12', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))))

      const cards = slice.length === 0
        ? h('div', { className: 'dce-empty' }, entries.length === 0 ? copy.cacheEmpty : copy.cacheNoMatch)
        : h('ul', { className: 'dce-cards' }, slice.map((entry) => {
          const isOpen = expanded === entry.key
          const levelInfo = LEVELS.find((item) => item.id === entry.level) || LEVELS[2]
          return h('li', { key: entry.key, className: 'dce-card-item', 'data-open': isOpen ? 'true' : undefined },
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-card-btn',
              'aria-expanded': isOpen,
              onClick: () => setExpanded(isOpen ? null : entry.key),
            },
            h('div', { className: 'dce-card-main' },
              h('span', { className: 'dce-card-title2' }, entry.excerpt === '' ? kindLabelOf(entry.kind, lang) : entry.excerpt),
              h('span', { className: 'dce-tag' }, entry.level + ' · ' + levelInfo[lang])),
            h('div', { className: 'dce-card-desc2' }, kindLabelOf(entry.kind, lang) + ' · ' + copy.lines(entry.lines))),
            h('div', { className: 'dce-card-excerpt' }, entry.excerpt),
            h('div', { className: 'dce-card-foot' },
              entry.language === '' ? null : h('span', { className: 'dce-tag' }, entry.language),
              entry.mode === 'per-line' ? h('span', { className: 'dce-tag' }, copy.perLinePanelMeta) : null,
              entry.model === '' ? null : h('span', { className: 'dce-tag' }, entry.model),
              h('span', { className: 'dce-tag' }, entry.lang === 'en' ? 'EN' : '中文'),
              h('span', null, formatWhen(entry.at)),
              h('span', null, (Math.round(entry.chars / 102.4) / 10) + ' KB')),
            isOpen ? h('div', { className: 'dce-card-foot' },
              entry.code === '' ? h('span', { className: 'dce-field-hint' }, copy.cacheNoSource) : h('button', {
                type: 'button',
                'data-dce': '',
                className: 'dce-button',
                onClick: () => {
                  if (typeof recallHandler.current !== 'function' || entry.code === '') return
                  // Show the stored answer as-is; no request, no cache key lookup.
                  // The mode rides along so a per-line entry reopens as the row
                  // table, not as its raw JSON rendered as Markdown.
                  recallHandler.current(
                    { kind: entry.kind, code: entry.code, language: entry.language },
                    {
                      restore: { text: entry.text, level: entry.level },
                      mode: entry.mode === 'per-line' ? 'per-line' : 'walkthrough',
                    },
                  )
                },
              }, copy.cacheReopen)) : null)
        }))

      const pager = h('div', { className: 'dce-pager' },
        h('span', null, copy.cacheCount.replace('{shown}', String(slice.length)).replace('{total}', String(filtered.length))),
        h('div', { className: 'dce-pager-btns' },
          h('select', {
            className: 'dce-filter-select',
            value: String(pageSize),
            'aria-label': copy.pageSize,
            onChange: (event) => { setPageSize(Number(event.target.value) || PAGE_SIZES[0]); setPage(0) },
          }, PAGE_SIZES.map((size) => h('option', { key: size, value: String(size) }, copy.pageSizeOption.replace('{n}', String(size))))),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-pager-btn',
            'aria-label': copy.pagePrev,
            disabled: safePage === 0,
            onClick: () => setPage(Math.max(0, safePage - 1)),
          }, '‹'),
          h('span', null, copy.pageOf.replace('{page}', String(safePage + 1)).replace('{pages}', String(pageCount))),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-pager-btn',
            'aria-label': copy.pageNext,
            disabled: safePage >= pageCount - 1,
            onClick: () => setPage(Math.min(pageCount - 1, safePage + 1)),
          }, '›')))

      // Order: browse first (search, filters, cards, pager), manage last.
      // The records ARE the page's content; the three config rows are a
      // one-time setup concern and sit below the list they control.
      return h('div', { className: 'dce-page' },
        h('div', { className: 'dce-card' },
          search,
          kindRow,
          levelRow,
          languages.length > 1 ? languageRow : null,
          sortRow),

        cards,
        filtered.length === 0 ? null : pager,

        h('div', { className: 'dce-card' },
          h('div', { className: 'dce-card-title' }, copy.pageCacheTitle),
          h('div', { className: 'dce-card-desc' }, copy.pageCacheDesc),
          h('div', {
            className: 'dce-status-line ' + (state.cache.entries > 0 ? 'dce-status-ok' : ''),
            role: 'status',
          }, usageText),
          settingsField(copy.settingsCacheEnabled, copy.pageCacheEnabledHint,
            settingsToggle(state.cacheEnabled, () => update({ cacheEnabled: !state.cacheEnabled }), copy.settingsCacheEnabled)),
          settingsField(copy.settingsCacheEntries, copy.pageCacheEntriesHint,
            h('input', {
              type: 'number',
              'data-dce': '',
              className: 'dce-number',
              min: 5,
              max: 400,
              value: String(state.cacheEntries),
              'aria-label': copy.settingsCacheEntries,
              onChange: (event) => update({ cacheEntries: clamp(Number(event.target.value) || CACHE_DEFAULT_ENTRIES, 5, 400) }),
            })),
          settingsField(copy.settingsCacheChars, copy.pageCacheCharsHint,
            h('input', {
              type: 'number',
              'data-dce': '',
              className: 'dce-number',
              min: 20,
              max: 4000,
              step: 10,
              value: String(Math.round(state.cacheChars / 1000)),
              'aria-label': copy.settingsCacheChars,
              onChange: (event) => update({ cacheChars: clamp((Number(event.target.value) || 1600) * 1000, 20_000, 4_000_000) }),
            })),
          settingsField(copy.settingsCacheClear, copy.pageCacheClearHint,
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-button',
              'data-danger': '',
              onClick: () => {
                cacheClear()
                setEntries([])
                setExpanded(null)
                setState((current) => ({ ...current, cache: cacheStats() }))
              },
            }, copy.settingsCacheClear)),
          cacheStatus().writable
            ? null
            : h('div', { className: 'dce-note dce-note-warn', role: 'alert' }, copy.cacheUnavailable),
          h('div', { className: 'dce-note', role: 'note' }, copy.pageCacheNote)))
    }

    /**
     * General Settings row: a compact summary that links into the page.
     *
     * A row is the discoverable seat — it shows the live model route and the
     * default grade without a page visit — while the page owns the rest.
     * @returns one settings row.
     */
    function CodeExplainerSettings() {
      const [state, setState] = React.useState(() => {
        const stored = readPrefs()
        return {
          level: clamp(Number(stored.level) || 3, 1, 5),
          status: 'loading',
          model: null,
        }
      })
      const [lang, setLang] = React.useState(activeLang)
      const copy = COPY[lang]

      React.useEffect(() => {
        let alive = true
        fetchStatus().then((payload) => {
          if (!alive) return
          setState((current) => ({
            ...current,
            status: payload !== null && payload.ok === true ? 'ok' : 'none',
            model: payload !== null && typeof payload.model === 'string' ? payload.model : null,
          }))
        })
        return () => {
          alive = false
        }
      }, [])

      React.useEffect(() => {
        const listener = () => setLang(activeLang())
        localeReadyListeners.add(listener)
        return () => localeReadyListeners.delete(listener)
      }, [])

      const statusText = state.status === 'loading'
        ? copy.settingsChecking
        : state.status === 'ok'
          ? copy.settingsModelReady.replace('{model}', state.model || '—')
          : copy.settingsModelMissing

      return h('div', { className: 'dce-row', 'data-dce': '' },
        h('div', { className: 'dce-row-main' },
          h('div', { className: 'dce-row-title' }, copy.settingsTitle),
          h('div', { className: 'dce-row-desc' }, copy.settingsDesc),
          h('div', {
            className: `dce-status-line ${state.status === 'ok' ? 'dce-status-ok' : state.status === 'none' ? 'dce-status-warn' : ''}`,
            role: 'status',
          }, statusText)),
        h('div', { className: 'dce-row-side' },
          h('div', { className: 'dce-toggle-row' },
            h('span', { className: 'dce-toggle-label' }, copy.settingsDefaultLevel),
            h('select', {
              className: 'dce-select',
              value: String(state.level),
              'aria-label': copy.settingsDefaultLevel,
              onChange: (event) => {
                const level = clamp(Number(event.target.value) || 3, 1, 5)
                writePrefs({ level })
                setState((current) => ({ ...current, level }))
              },
            }, LEVELS.map((entry) => h('option', { key: entry.id, value: String(entry.id) }, `${entry.id} · ${entry[lang]}`)))),
          h('div', { className: 'dce-note' }, copy.settingsRowHint)))
    }

    // ---- per-line view ----------------------------------------------------
    // The per-line answer is a list of notes, one per source line. The panel
    // shows them as rows (number, source line, note) that talk back to the
    // code block: hovering a row highlights its line, clicking scrolls to it.
    // The highlight is an attribute on the shipped `.line` span — attributes
    // are inert to React, unlike inserted nodes, so the host's reconciler can
    // never trip over them; a re-render that rebuilds the code DOM just drops
    // the highlight until the next hover.

    /** Find the content viewport of a target, tolerating absent blocks. */
    function contentElOf(target) {
      if (target === null || target === undefined) return null
      const el = target.el
      if (el === null || el === undefined || typeof el.querySelector !== 'function') return null
      return el.querySelector('[data-code-block-content]')
    }

    /** Find the `.line` element for a 1-based source line, or null. */
    function lineElOf(contentEl, line) {
      if (contentEl === null) return null
      const all = contentEl.querySelectorAll('.line')
      return all.length >= line ? all[line - 1] : null
    }

    /** Toggle the hover highlight on one code line. */
    function setActiveLine(contentEl, line, on) {
      const el = lineElOf(contentEl, line)
      if (el === null) return
      try {
        if (on) el.setAttribute('data-dce-line-active', '')
        else el.removeAttribute('data-dce-line-active')
      } catch {
        /* the block may have unmounted mid-gesture */
      }
    }

    /** Scroll one code line into view and flash it briefly. */
    function locateLine(contentEl, line) {
      const el = lineElOf(contentEl, line)
      if (el === null) return
      try {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el.setAttribute('data-dce-line-flash', '')
        window.setTimeout(() => el.removeAttribute('data-dce-line-flash'), 1200)
      } catch {
        /* the block may have unmounted mid-gesture */
      }
    }

    /** Clear every highlight this view set on a block. */
    function clearActiveLines(contentEl) {
      if (contentEl === null) return
      for (const el of Array.from(contentEl.querySelectorAll('[data-dce-line-active]'))) {
        try {
          el.removeAttribute('data-dce-line-active')
        } catch {
          /* best-effort */
        }
      }
    }

    /**
     * Render the per-line rows: number, the source line itself, the note.
     * @param state - a per-line explanation state.
     * @param options - `{ partial }` to salvage rows from a still-open JSON array.
     * @returns the row list, or null when the answer has not settled yet.
     */
    function renderPerLineRows(state, options) {
      const settings = options === undefined ? {} : options
      const parsed = parsePerLine(state.text, settings.partial === true ? { partial: true } : undefined)
      if (parsed === null) return null
      const sourceLines = state.target.code.split('\n')
      const contentEl = contentElOf(state.target)
      return parsed.map(({ line, text }) => {
        const source = sourceLines[line - 1]
        return h('div', {
          key: line,
          className: 'dce-pl-row',
          onMouseEnter: () => setActiveLine(contentEl, line, true),
          onMouseLeave: () => setActiveLine(contentEl, line, false),
          onClick: () => locateLine(contentEl, line),
        },
        h('span', { className: 'dce-pl-num' }, String(line)),
        h('span', { className: 'dce-pl-code' }, source === undefined ? '' : source),
        h('span', { className: 'dce-pl-note' }, text))
      })
    }

    /**
     * The reader-facing text a per-line explanation copies as.
     *
     * Copying the raw JSON array puts markup on the clipboard, not reading
     * material; the copyable form is one `L<n> · note` line per entry.
     * @param state - a per-line explanation state.
     * @returns readable text, or null when the answer has no parsed rows.
     */
    function perLineTextOf(state) {
      const parsed = parsePerLine(state.text)
      return parsed === null ? null : parsed.map(({ line, text }) => `L${line} · ${text}`).join('\n')
    }

    /** The text the copy action should put on the clipboard for one panel. */
    function copyableTextOf(state) {
      if (state !== null && state.mode === 'per-line') {
        const formatted = perLineTextOf(state)
        if (formatted !== null) return formatted
      }
      return state === null ? '' : state.text
    }

    /**
     * Render one explanation body as Markdown or as its status.
     *
     * Shared by both seats so the floating panel and the sidebar tab can never
     * drift apart in how they present the same answer. Per-line states render
     * as the row table instead; while the JSON is still incomplete the rows
     * that have already closed are shown (partial parsing), and an answer that
     * never parses falls back to the Markdown view rather than to a blank
     * panel. A source that was cut at the size limit says so at the top — a
     * silent truncation reads as "the model ignored half my code".
     * @param state - the published explanation state.
     * @param copy - active-language copy table.
     * @param lang - active language id.
     * @param options - `{ onRetry, streamingRef }`.
     * @returns React children for the body region.
     */
    function renderExplanationBody(state, copy, lang, options) {
      const settings = options === undefined ? {} : options
      const truncNote = state.truncated === true
        ? h('div', { key: 'truncated', className: 'dce-trunc dce-note-warn', role: 'note' }, copy.truncatedNotice)
        : null
      if (state.status === 'error') {
        return h('div', { className: 'dce-error', role: 'alert' },
          truncNote,
          h('div', null, `${copy.failed}：${state.error || ''}`),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-retry',
            onClick: () => {
              if (typeof settings.onRetry === 'function') settings.onRetry()
            },
          }, copy.retry))
      }
      if (state.mode === 'per-line') {
        if (state.text === '') {
          return h('div', { className: 'dce-body dce-body-empty' },
            truncNote,
            h('span', null, state.streaming ? `${copy.streaming}…` : copy.empty))
        }
        // Partial parsing is display-only grace while streaming; a settled
        // answer goes through the strict parser and falls back to Markdown.
        const rows = renderPerLineRows(state, { partial: state.streaming === true })
        if (rows !== null) {
          return h('div', { className: 'dce-body dce-perline' }, truncNote, rows)
        }
        return h('div', { className: 'dce-body' }, truncNote, renderExplanationMarkdown(state.text, state.streaming === true, lang))
      }
      if (state.text === '') {
        return h('div', { className: 'dce-body dce-body-empty' },
          truncNote,
          h('span', null, state.streaming ? `${copy.streaming}…` : copy.empty))
      }
      return h('div', { className: 'dce-body' }, truncNote, renderExplanationMarkdown(state.text, state.streaming === true, lang))
    }

    /**
     * Draw one note beside its code line, in the fixed overlay layer.
     *
     * This is the inline half of the per-line seat: the notes stay out of the
     * code block's own layout (the block is the host's React tree, which this
     * plugin must never mutate), so each note floats at the line's current
     * viewport rectangle and is recomputed on the same scroll/resize bump that
     * repositions the panel. A line the block no longer renders — scrolled out
     * of a virtualized list, or the block unmounted — simply gets no note.
     * @param panel - a settled per-line explanation state.
     * @returns the note layer element, or null when nothing can be anchored.
     */
    function renderInlineNotes(panel) {
      const parsed = parsePerLine(panel.text)
      const contentEl = contentElOf(panel.target)
      if (parsed === null || contentEl === null || typeof contentEl.getBoundingClientRect !== 'function') return null
      const allLines = contentEl.querySelectorAll('.line')
      if (allLines.length === 0) return null
      const notes = []
      for (const { line, text } of parsed) {
        if (line > allLines.length) continue
        const rect = typeof allLines[line - 1].getBoundingClientRect === 'function'
          ? allLines[line - 1].getBoundingClientRect()
          : null
        if (rect === null || rect.height === 0) continue
        notes.push(h('div', {
          key: line,
          className: 'dce-inline-note',
          style: { top: `${Math.round(rect.top)}px`, left: `${Math.round(rect.right + 8)}px` },
        }, h('span', { className: 'dce-pl-num' }, String(line)), text))
      }
      if (notes.length === 0) return null
      return h('div', { key: 'inline-notes', 'data-dce': '', className: 'dce-notes-layer' }, notes)
    }

    /**
     * Catch a rendering crash inside one seat (overlay or sidebar tab).
     *
     * A throw inside a seat used to take the whole overlay down — every entry
     * point went dead at once, which reads as "the plugin stopped working".
     * The boundary keeps the failure local, names the seat in the developer
     * log, and leaves one honest line on the surface. Test React doubles
     * without class support skip the boundary and render the component bare.
     */
    const SeatBoundary = typeof React.Component === 'function'
      ? class extends React.Component {
        constructor(props) {
          super(props)
          this.state = { error: null }
        }

        static getDerivedStateFromError(error) {
          return { error }
        }

        componentDidCatch(error) {
          logError('seat', (this.props.name || 'seat') + ' render failed: '
            + String(error && error.message ? error.message : error))
        }

        render() {
          if (this.state.error !== null) {
            return h('div', { 'data-dce': '', className: 'dce-note dce-seat-error' }, COPY[activeLang()].seatError)
          }
          return this.props.children
        }
      }
      : null

    /** Wrap one seat component so a crash stays inside its boundary. */
    function withSeatBoundary(name, Component) {
      if (SeatBoundary === null) return Component
      return (props) => h(SeatBoundary, { name }, h(Component, props))
    }

    /**
     * One-click follow-up presets, shown above the ask box once an answer
     * settles. Typing a question stays possible; these cover the three asks
     * readers make most (deeper, concrete, risky). Both seats render the same
     * row so the floating panel and the sidebar tab stay in step.
     * @param state - the published explanation state, or null.
     * @param copy - active-language copy table.
     * @param onAsk - called with the preset's question text.
     * @returns the preset row, or null while streaming / empty / per-line.
     */
    function renderFollowupPresets(state, copy, onAsk) {
      if (state === null || state.mode === 'per-line' || state.streaming === true) return null
      if (state.status === 'error' || state.text === '') return null
      const presets = [
        { key: 'expand', label: copy.askExpand },
        { key: 'example', label: copy.askExample },
        { key: 'pitfalls', label: copy.askPitfalls },
      ]
      return h('div', { key: 'followups', className: 'dce-followups', role: 'group', 'aria-label': copy.followupTitle },
        h('span', { className: 'dce-followups-label' }, copy.followupTitle),
        presets.map(({ key, label }) => h('button', {
          key,
          type: 'button',
          'data-dce': '',
          className: 'dce-focus-chip',
          onClick: () => onAsk(label),
        }, label)))
    }

    /**
     * Right-sidebar seat: the same explanation, docked as a native sidebar tab.
     *
     * It subscribes to the shared hub, so the answer is generated once by the
     * overlay engine and merely presented here. Tab geometry belongs to the
     * Harness's own sidebar, which is the point of having this seat at all.
     * @returns the tab contents.
     */
    function CodeExplainerTab() {
      const [target, setTarget] = React.useState(() => sidebarDraft.target)
      const [state, setState] = React.useState(() => explainHub.state)
      const [lang, setLang] = React.useState(activeLang)
      const copy = COPY[lang]

      React.useEffect(() => {
        const onDraft = (next) => setTarget(next)
        const onState = (next) => setState(next)
        const onLocale = () => setLang(activeLang())
        sidebarDraft.listeners.add(onDraft)
        explainHub.listeners.add(onState)
        localeReadyListeners.add(onLocale)
        return () => {
          sidebarDraft.listeners.delete(onDraft)
          explainHub.listeners.delete(onState)
          localeReadyListeners.delete(onLocale)
        }
      }, [])

      if (target === null) {
        return h('div', { className: 'dce-tab-empty' }, copy.tabEmpty)
      }

      const meta = target.kind === 'terminal'
        ? copy.terminalLabel
        : target.kind === 'inline'
          ? copy.inlineLabel
          : `${target.language || copy.codeLabel} · ${copy.lines(target.code.split('\n').length)}`
      const level = state === null ? 3 : state.level
      const levelInfo = LEVELS.find((entry) => entry.id === level) || LEVELS[2]

      return h('div', { className: 'dce-tab' },
        h('div', { className: 'dce-tab-head' },
          h('span', { className: 'dce-tab-title' }, copy.title),
          h('span', { className: 'dce-tab-meta' }, levelInfo[lang], ' · ', meta),
          h('div', { className: 'dce-grow' }),
          h('div', { className: 'dce-actions' },
            state === null || state.text === '' ? null : h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-icon-btn',
              title: copy.copy,
              'aria-label': copy.copy,
              onClick: () => {
                void copyText(copyableTextOf(state))
              },
            }, icon(ICON_COPY, 14)),
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-icon-btn',
              title: copy.regenerate,
              'aria-label': copy.regenerate,
              onClick: () => explainHub.actions.regenerate(),
            }, icon(ICON_REFRESH, 14)))),
        h('div', { className: 'dce-bar', role: 'group', 'aria-label': copy.levelAria },
          h('span', { className: 'dce-bar-label' }, copy.level),
          LEVELS.map((entry) => h('button', {
            key: entry.id,
            type: 'button',
            'data-dce': '',
            className: 'dce-level',
            'data-on': level === entry.id ? '' : undefined,
            'aria-pressed': level === entry.id,
            onClick: () => explainHub.actions.changeLevel(entry.id),
          }, h('span', { className: 'dce-level-num' }, String(entry.id)), h('span', null, entry[lang]))),
          h('span', { className: 'dce-grow' }),
          state !== null && state.mode === 'per-line'
            ? h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-level',
              'data-on': '',
              'aria-pressed': true,
              title: copy.perLineToWhole,
              onClick: () => explainHub.actions.switchMode('walkthrough'),
            }, copy.perLine)
            : h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-level',
              title: copy.perLineAction,
              onClick: () => explainHub.actions.switchMode('per-line'),
            }, copy.perLine)),
        state === null
          ? h('div', { className: 'dce-tab-body' }, h('div', { className: 'dce-body dce-body-empty' }, copy.empty))
          : h('div', { className: 'dce-tab-body' }, renderExplanationBody(state, copy, lang, {
              onRetry: () => explainHub.actions.regenerate(),
            })),
        state !== null && state.mode === 'per-line'
          ? h('div', { className: 'dce-foot dce-foot-nofollow' },
            h('span', { className: 'dce-note' }, copy.perLineHint),
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-linklike',
              onClick: () => explainHub.actions.switchMode('walkthrough'),
            }, copy.perLineToWhole))
          : h('div', { key: 'footwrap' },
            renderFollowupPresets(state, copy, (label) => explainHub.actions.ask(label)),
            h('div', { className: 'dce-foot' },
            h('textarea', {
              'data-dce': '',
              className: 'dce-input',
              rows: 1,
              placeholder: copy.followup,
              value: state === null ? '' : state.question,
              'aria-label': copy.followup,
              onChange: (event) => explainHub.actions.setQuestion(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  explainHub.actions.submit()
                }
              },
            }),
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-send',
              title: state !== null && state.streaming ? copy.cancel : copy.send,
              'aria-label': state !== null && state.streaming ? copy.cancel : copy.send,
              onClick: () => {
                if (state !== null && state.streaming) explainHub.actions.stop()
                else explainHub.actions.submit()
              },
            }, icon(state !== null && state.streaming ? ICON_STOP : ICON_SEND, 14)))))
    }

    /**
     * The reader surface: it owns the panel and keeps the injected controls in
     * step with it. It renders no per-block buttons of its own — those live in
     * the host header rows.
     * @returns the floating layer contents.
     */
    function CodeExplainer() {
      const [prefs, setPrefs] = React.useState(() => {
        const stored = readPrefs()
        return {
          level: clamp(Number(stored.level) || 3, 1, 5),
          width: clamp(Number(stored.width) || 430, 320, 780),
          inlineControls: stored.inlineControls !== false,
          terminalControls: stored.terminalControls !== false,
          perLineInline: stored.perLineInline === true,
          codeMenu: stored.codeMenu !== false,
          leading: leadingPrefOf(stored),
          bodySize: bodySizePrefOf(stored),
        }
      })
      const [menu, setMenu] = React.useState(null)
      const [panel, setPanel] = React.useState(null)
      const [copied, setCopied] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const [lang, setLang] = React.useState(activeLang)
      // Text currently selected inside the panel or its block, offered to the
      // follow-up box as a quoted fragment ("quote & ask").
      const [quoted, setQuoted] = React.useState('')
      // Whether the panel's controls popover (grades, focus, shape, spacing)
      // is open behind the single-line capsule.
      const [controlsOpen, setControlsOpen] = React.useState(false)
      const copy = COPY[lang]

      const panelRef = React.useRef(null)
      /** The panel's own DOM node, for pointer-tracking drags and pinning. */
      const panelDomRef = React.useRef(null)
      /** The control capsule and its popover, for anchored placement + dismiss. */
      const capsuleDomRef = React.useRef(null)
      const popDomRef = React.useRef(null)

      /** Publish panel state to React and to the injector's mirror. */
      const commit = React.useCallback((next) => {
        panelRef.current = next
        live.panelEl = next === null || next.target === undefined ? null : next.target.measureEl
        live.panelLevel = next === null ? 3 : next.level
        live.panelMode = next === null ? 'walkthrough' : (next.mode === 'per-line' ? 'per-line' : 'walkthrough')
        live.panelStreaming = next === null ? false : next.streaming === true
        setPanel(next)
        // The sidebar tab is a second presentation of the same answer, so it
        // receives every state instead of requesting one of its own.
        publishExplanation(next)
        paintControls()
      }, [])

      /** Abort handle for the one in-flight request. */
      const abortRef = React.useRef(null)
      const rafRef = React.useRef(0)
      const bufferedRef = React.useRef('')

      // The settings page can change the same preferences.
      React.useEffect(() => {
        const listener = () => {
          const stored = readPrefs()
          setPrefs((current) => ({
            ...current,
            level: clamp(Number(stored.level) || current.level, 1, 5),
            width: clamp(Number(stored.width) || current.width, 320, 780),
            inlineControls: stored.inlineControls !== false,
            terminalControls: stored.terminalControls !== false,
            perLineInline: stored.perLineInline === true,
            codeMenu: stored.codeMenu !== false,
            leading: leadingPrefOf(stored),
            bodySize: bodySizePrefOf(stored),
          }))
        }
        prefListeners.add(listener)
        return () => prefListeners.delete(listener)
      }, [])

      React.useEffect(() => {
        const listener = () => setLang(activeLang())
        localeReadyListeners.add(listener)
        return () => localeReadyListeners.delete(listener)
      }, [])

      /**
       * Ask the shipped right sidebar to show the explanation tab.
       *
       * This is the Harness's own tab mechanism, not a panel this plugin paints:
       * the tab type is registered under `sidebar.right.pane.tab` and opened via
       * `ctx.sidebarRight.openTab`, so it docks, floats, splits and persists like
       * every other sidebar tab.
       * @param target - the code target the tab should describe.
       * @returns whether the sidebar accepted the request.
       */
      const openSidebarSeat = (target, mode) => {
        const right = rightbarRef.current
        if (right === null || typeof right.openTab !== 'function') {
          logWarn('seat', 'sidebar seat unavailable (no sidebarRight service); falling back to the floating panel')
          return false
        }
        // Publish the target first so the tab body has something to render even
        // if the sidebar refuses the open request below.
        sidebarDraft.target = target
        for (const listener of sidebarDraft.listeners) {
          try {
            listener(target)
          } catch {
            /* one seat failing must not break the others */
          }
        }
        try {
          right.openTab(SIDEBAR_KIND)
        } catch (error) {
          logWarn('seat', 'openTab(' + SIDEBAR_KIND + ') threw; falling back to the floating panel: '
            + String(error && error.message ? error.message : error))
          return false
        }
        // Opening the tab is not explaining: drive the shared engine so the tab
        // body receives deltas instead of sitting on its empty state.
        logDebug('seat', 'sidebar tab opened' + (mode === 'per-line' ? ' (per-line)' : ''))
        openPanel(target, prefs.level, { seat: 'sidebar', mode: mode === 'per-line' ? 'per-line' : undefined })
        return true
      }

      // A control's click is published through `live`, which the injector reads.
      live.onToggle = (target) => {
        // A selection inside this block narrows the ask, matching Alt+E and
        // the context menu; the banner button used to explain the whole block
        // instead, which read as "it ignored what I selected".
        const withSelection = targetWithLiveSelection(target)
        if (seatPref() === 'sidebar' && sidebarSeatAvailable() && openSidebarSeat(withSelection)) {
          // The tab shows the answer; a floating panel would duplicate it.
          return
        }
        const current = panelRef.current
        if (current !== null && current.target.measureEl === withSelection.measureEl) {
          abortRef.current = null
          if (typeof window !== 'undefined') bufferedRef.current = ''
          commit(null)
          return
        }
        openPanel(withSelection, prefs.level)
      }

      // The per-line button behaves like the explain toggle, but opens in
      // per-line mode; pressing it again closes the panel it opened.
      /**
       * Open the panel for one target and start (or restore) its explanation.
       * @param target - the code or terminal target.
       * @param level - detail grade to request.
       * @param options - `{ bypassCache, question, history, focus, mode }`.
       */
      const openPanel = React.useCallback((target, level, options) => {
        const settings = options === undefined ? {} : options
        // A reopened cache entry already HAS its answer; showing it must never
        // cost a model request or depend on the current template matching.
        const restore = settings.restore === undefined ? null : settings.restore

        const selection = window.getSelection()
        if (selection !== null && typeof selection.removeAllRanges === 'function') selection.removeAllRanges()
        setMenu(null)
        // A new explanation is a new context; a captured quote does not carry.
        setQuoted('')
        setControlsOpen(false)

        // The Host cuts oversized sources at its own limit. Cutting here first
        // keeps what is sent, cached, displayed and recalled the same thing,
        // and lets the panel say the source was truncated instead of leaving
        // the reader wondering why the tail went unexplained.
        const truncated = target.code.length > MAX_SEND_CODE
        if (truncated) {
          target = {
            ...target,
            code: target.code.slice(0, MAX_SEND_CODE),
            selection: (target.selection || '').slice(0, MAX_SEND_CODE),
          }
        }

        const stored = readPrefs()
        const focusKeys = typeof stored.focus === 'string' ? stored.focus.split(',').filter((key) => key !== '') : []
        const focus = settings.focus === undefined ? focusTextOf(new Set(focusKeys), activeLang()) : settings.focus
        const question = settings.question === undefined ? '' : settings.question
        const history = settings.history === undefined ? [] : settings.history

        const initialPlacement = settings.placement === undefined ? placementPref() : settings.placement
        const state = {
          target,
          level,
          mode: settings.mode === 'per-line' ? 'per-line' : 'walkthrough',
          width: clamp(Number(stored.width) || 430, 320, 780),
          // A reading panel defaults to a portrait reading proportion —
          // roughly 58% of the viewport clamped to a hand-friendly band, the
          // shape chat side-panels converge on; the corner grip overrides it.
          height: clamp(Number(stored.panelHeight)
            || Math.round(clamp((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.58, 380, 580)),
            240, 760),
          pinned: false,
          pinPos: null,
          // A drag is remembered per placement mode, so each mode keeps its own
          // adjustment instead of all sharing one.
          offset: storedOffset(initialPlacement),
          placement: initialPlacement,
          seat: settings.seat === undefined ? seatPref() : settings.seat,
          status: 'streaming',
          text: '',
          error: null,
          streaming: true,
          fromCache: false,
          // Which route answered (from the Host's meta frame); a cache hit
          // restores it from the stored entry.
          model: '',
          truncated,
          focus: new Set(focusKeys),
          focusText: focus,
          question: '',
          history,
          lastQuestion: question,
          followup: question !== '',
          seq: 0,
        }
        commit(state)

        const seq = Math.random()
        state.seq = seq
        commit({ ...state })

        // A restored answer is already settled: publish it and stop. This is the
        // path the cache browser's "reopen" takes, and it must stay free of both
        // a model request and a cache-key lookup.
        if (restore !== null && restore !== undefined && typeof restore.text === 'string') {
          commit({
            ...state,
            seq,
            level: clamp(Number(restore.level) || level, 1, 5),
            text: restore.text,
            status: 'done',
            streaming: false,
            fromCache: true,
          })
          return
        }

        // The recall shortcut re-opens whatever was explained most recently,
        // including after a reload, so the identity is durable.
        rememberLast(target)
        if (abortRef.current !== null) abortRef.current()
        abortRef.current = streamExplanation({
          target,
          level,
          mode: state.mode,
          focus,
          question,
          history,
          bypassCache: settings.bypassCache === true,
        }, {
          onMeta: (meta) => {
            const current = panelRef.current
            if (current === null || current.seq !== seq) return
            if (meta !== null && typeof meta === 'object' && typeof meta.model === 'string' && meta.model !== '') {
              commit({ ...current, model: meta.model })
            }
          },
          onDelta: (text) => {
            const current = panelRef.current
            if (current === null || current.seq !== seq) return
            bufferedRef.current = text
            if (rafRef.current !== 0) return
            rafRef.current = window.requestAnimationFrame(() => {
              rafRef.current = 0
              const latest = panelRef.current
              if (latest === null || latest.seq !== seq) return
              commit({ ...latest, text: bufferedRef.current })
            })
          },
          onDone: (result) => {
            const latest = panelRef.current
            if (latest === null || latest.seq !== seq) return
            abortRef.current = null
            commit({
              ...latest,
              text: bufferedRef.current,
              status: 'done',
              streaming: false,
              fromCache: result.cached === true,
            })
          },
          onError: (message) => {
            const latest = panelRef.current
            if (latest === null || latest.seq !== seq) return
            abortRef.current = null
            commit({ ...latest, status: 'error', error: message, streaming: false })
          },
        })
      }, [commit])

      /** Switch grade: a cached grade is served instantly, without a request. */
      const changeLevel = React.useCallback((level) => {
        writePrefs({ level })
        setPrefs((current) => ({ ...current, level }))
        const current = panelRef.current
        if (current === null) return
        openPanel(current.target, level, {
          mode: current.mode,
          focus: current.focusText,
          question: '',
          history: [],
        })
      }, [openPanel])

      /** Toggle one focus chip; a change means a different question. */
      const toggleFocus = React.useCallback((key) => {
        const current = panelRef.current
        if (current === null) return
        const focus = new Set(current.focus)
        if (focus.has(key)) focus.delete(key)
        else focus.add(key)
        const focusText = focusTextOf(focus, lang)
        writePrefs({ focus: Array.from(focus).join(',') })
        openPanel(current.target, current.level, { mode: current.mode, focus: focusText, question: '', history: [] })
      }, [lang, openPanel])

      /** Send one follow-up (typed or preset) with the settled answer as context. */
      const askFollowup = React.useCallback((question) => {
        const current = panelRef.current
        if (current === null) return
        const trimmed = question.trim()
        if (trimmed === '') return
        // A captured quote rides along, the way a composer reference does.
        const quote = quoted.trim()
        const full = quote === '' ? trimmed : `「${quote}」\n${trimmed}`
        setQuoted('')
        const history = current.status === 'done' && current.text !== ''
          ? [{ role: 'assistant', text: current.text.slice(0, 8000) }]
          : current.history
        openPanel(current.target, current.level, { mode: current.mode, question: full, history, focus: current.focusText })
      }, [openPanel, quoted])

      /** Ask the follow-up currently typed into the panel. */
      const submitQuestion = React.useCallback(() => {
        const current = panelRef.current
        if (current === null) return
        askFollowup(current.question)
      }, [askFollowup])

      /** Re-request this grade, ignoring the cache. */
      const regenerate = React.useCallback(() => {
        const current = panelRef.current
        if (current === null) return
        openPanel(current.target, current.level, {
          mode: current.mode,
          bypassCache: true,
          focus: current.focusText,
          question: '',
          history: [],
        })
      }, [openPanel])

      /** Stop the stream but keep what arrived. */
      const stopStream = React.useCallback(() => {
        if (abortRef.current !== null) {
          abortRef.current()
          abortRef.current = null
        }
        const current = panelRef.current
        if (current === null) return
        commit({ ...current, streaming: false, status: current.text === '' ? 'idle' : 'done' })
      }, [commit])

      const copyExplanation = React.useCallback(async () => {
        const current = panelRef.current
        if (current === null || current.text === '') return
        // Per-line panels copy readable rows, not the raw JSON the model sent.
        const ok = await copyText(copyableTextOf(current))
        setCopied(ok)
        if (ok) window.setTimeout(() => setCopied(false), 1200)
      }, [])

      // ---- panel anchoring ------------------------------------------------
      React.useEffect(() => {
        if (panel === null) return undefined
        let frame = 0
        const bump = () => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(() => {
            frame = 0
            setTick((value) => value + 1)
          })
        }
        window.addEventListener('scroll', bump, { capture: true, passive: true })
        window.addEventListener('resize', bump, { passive: true })
        return () => {
          window.removeEventListener('scroll', bump, { capture: true })
          window.removeEventListener('resize', bump)
          if (frame !== 0) window.cancelAnimationFrame(frame)
        }
      }, [panel])

      React.useEffect(() => {
        const current = panelRef.current
        if (current === null) return
        // A target without an element is intentionally pinned, not orphaned —
        // and a panel the reader PINNED stays open even when its block is
        // unmounted by the transcript: that is what pinning is for.
        const anchor = current.target.measureEl
        if (anchor !== null && anchor !== undefined && anchor.isConnected === false && current.pinned !== true) commit(null)
      }, [commit, tick])

      // Quote-and-ask: a selection inside the panel itself or inside the
      // block it explains becomes a durable quoted chip above the ask box,
      // like the composer's reference chips. It is only removed by its × ,
      // by sending the follow-up, or by opening a new explanation — typing in
      // the box or clicking away must NOT discard what the reader captured.
      React.useEffect(() => {
        const onSelection = () => {
          const selection = window.getSelection()
          if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
            // A collapsed selection is typing or a click; the chip stays.
            return
          }
          const text = selection.toString().trim()
          const panel = panelRef.current
          const node = selection.getRangeAt(0).commonAncestorContainer
          if (text === '' || text.length > 400 || panel === null || node === null || node === undefined) {
            return
          }
          const own = panelDomRef.current
          const anchor = panel.target.measureEl
          const inPanel = own !== null && own !== undefined && typeof own.contains === 'function' && own.contains(node)
          const inBlock = anchor !== null && anchor !== undefined && typeof anchor.contains === 'function' && anchor.contains(node)
          if (inPanel || inBlock) setQuoted(text)
        }
        document.addEventListener('selectionchange', onSelection)
        return () => document.removeEventListener('selectionchange', onSelection)
      }, [])

      // The controls popover closes on an outside press, like every shipped
      // menu; presses inside the popover or on the capsule itself are left
      // alone so the reader can adjust several things in one visit.
      React.useEffect(() => {
        if (controlsOpen !== true) return undefined
        const dismiss = (event) => {
          const node = event.target
          const inPop = popDomRef.current !== null && popDomRef.current !== undefined
            && typeof popDomRef.current.contains === 'function' && popDomRef.current.contains(node)
          const inCap = capsuleDomRef.current !== null && capsuleDomRef.current !== undefined
            && typeof capsuleDomRef.current.contains === 'function' && capsuleDomRef.current.contains(node)
          if (!inPop && !inCap) setControlsOpen(false)
        }
        document.addEventListener('pointerdown', dismiss, true)
        return () => document.removeEventListener('pointerdown', dismiss, true)
      }, [controlsOpen])

      // The shortcut registry is created in `apply`, outside React, so the
      // component hands it the one function it needs.
      React.useEffect(() => {
        recallHandler.current = (last, options) => {
          const target = {
            kind: last.kind,
            el: null,
            measureEl: null,
            code: last.code,
            selection: '',
            language: last.language,
          }
          // A recalled block is no longer in the DOM after a reload, so the
          // panel falls back to a fixed anchor instead of a vanished element.
          const live = target.kind === 'code' || target.kind === 'terminal'
            ? findLiveTargetFor(last)
            : null
          openPanel(
            live === null ? target : live,
            options !== null && options !== undefined && options.restore !== undefined
              ? options.restore.level
              : prefs.level,
            options,
          )
        }
        return () => {
          recallHandler.current = null
        }
      }, [openPanel, prefs.level])

      // The tab seat cannot call into this component, so the actions it needs
      // are published on the shared hub.
      explainHub.actions = {
        changeLevel: (level) => changeLevel(level),
        toggleFocus: (key) => toggleFocus(key),
        submit: () => submitQuestion(),
        ask: (text) => askFollowup(text),
        regenerate: () => regenerate(),
        stop: () => stopStream(),
        close: () => commit(null),
        switchMode: (mode) => {
          const current = panelRef.current
          if (current === null) return
          openPanel(current.target, current.level, {
            mode,
            focus: current.focusText,
            question: '',
            history: [],
          })
        },
        setQuestion: (value) => {
          const current = panelRef.current
          if (current !== null) commit({ ...current, question: value })
        },
      }

      // ---- control lifecycle: scan, observe, retire ------------------------
      React.useEffect(() => {
        let frame = 0
        const schedule = () => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(() => {
            frame = 0
            syncControls()
          })
        }
        schedule()

        const observer = new MutationObserver((records) => {
          for (const record of records) {
            if (isOwnNode(record.target)) continue
            if (record.type === 'childList') {
              for (const node of Array.from(record.addedNodes)) {
                if (node.nodeType !== 1 || isOwnNode(node)) continue
                schedule()
                return
              }
              for (const node of Array.from(record.removedNodes)) {
                if (node.nodeType !== 1 || isOwnNode(node)) continue
                schedule()
                return
              }
            } else {
              schedule()
              return
            }
          }
        })
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })

        // Streaming replies re-render their rows constantly; a light interval
        // keeps controls attached without depending on every mutation record.
        const timer = window.setInterval(() => {
          if (panelRef.current === null) schedule()
        }, 1200)

        return () => {
          observer.disconnect()
          window.clearInterval(timer)
          if (frame !== 0) window.cancelAnimationFrame(frame)
          teardownControls()
        }
      }, [])

      // Preferences change which controls exist; re-sync at once so flipping a
      // switch takes effect without waiting for the next DOM mutation.
      React.useEffect(() => {
        syncControls()
      }, [prefs.inlineControls, prefs.terminalControls, lang])

      // ---- right-click menu (block-level code only) ----------------------
      const codeMenuRef = React.useRef(true)
      codeMenuRef.current = prefs.codeMenu !== false
      React.useEffect(() => {
        const onContextMenu = (event) => {
          if (!codeMenuRef.current) return
          if (isOwnNode(event.target)) return
          const target = codeTargetOf(event.target, '')
          if (target === null || target.kind !== 'block') return
          event.preventDefault()
          const selected = selectionTarget()
          const usable = selected !== null && selected.el === target.el ? selected : null
          setMenu({
            x: clamp(event.clientX, 8, window.innerWidth - 200),
            y: clamp(event.clientY, 8, window.innerHeight - 120),
            target: usable === null ? target : usable,
          })
        }
        const dismiss = (event) => {
          if (isOwnNode(event.target)) return
          setMenu(null)
        }
        document.addEventListener('contextmenu', onContextMenu)
        document.addEventListener('pointerdown', dismiss, true)
        return () => {
          document.removeEventListener('contextmenu', onContextMenu)
          document.removeEventListener('pointerdown', dismiss, true)
        }
      }, [])

      // ---- keyboard -------------------------------------------------------
      React.useEffect(() => {
        const onKey = (event) => {
          const target = event.target
          const tag = target !== null && target !== undefined && target.tagName ? String(target.tagName) : ''
          const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (target !== null && target !== undefined && target.isContentEditable === true)

          if (event.key === 'Escape') {
            if (menu !== null) {
              setMenu(null)
              return
            }
            if (controlsOpen) {
              setControlsOpen(false)
              return
            }
            if (panelRef.current !== null) {
              if (typing) {
                target.blur()
                return
              }
              commit(null)
            }
            return
          }
          // Alt+E acts on the page, so it must not fire while the reader is
          // typing: pressing it in the composer used to hijack the keystroke.
          if (!typing && event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'e' || event.key === 'E')) {
            const selected = selectionTarget()
            const codeTarget = selected !== null ? selected : blockAtReadingPosition()
            if (codeTarget !== null) {
              event.preventDefault()
              openPanel(codeTarget, prefs.level)
            }
            return
          }
          if (!typing && panelRef.current !== null && /^[1-5]$/.test(event.key)) {
            changeLevel(Number(event.key))
          }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [changeLevel, commit, controlsOpen, menu, openPanel, prefs.level])

      // ---- drag and resize ------------------------------------------------
      const startDrag = React.useCallback((event) => {
        if (event.button !== 0) return
        if (event.target !== null && typeof event.target.closest === 'function' && event.target.closest('[data-dce-no-drag]') !== null) return
        const current = panelRef.current
        if (current === null) return
        event.preventDefault()
        const view = { w: window.innerWidth, h: window.innerHeight }
        const dom = panelDomRef.current
        // Layout fields can be missing in non-browser environments; fall back
        // to numbers so the drag arithmetic never produces NaN.
        const rawLeft = dom !== null && dom !== undefined ? dom.offsetLeft : 0
        const rawTop = dom !== null && dom !== undefined ? dom.offsetTop : 0
        const startLeft = Number.isFinite(rawLeft) ? rawLeft : 0
        const startTop = Number.isFinite(rawTop) ? rawTop : 0
        const origin = { x: event.clientX, y: event.clientY }
        // A PINNED panel drags its pinned point. Otherwise a centre/left
        // placement re-anchors beside the block on the first drag.
        const pinned = current.pinned === true
        let baseOffset = { x: 0, y: 0 }
        if (!pinned && current.placement === 'beside') baseOffset = current.offset
        else if (!pinned) commit({ ...current, placement: 'beside', offset: baseOffset })
        let latest = { x: startLeft, y: startTop }
        let moved = false
        const move = (moveEvent) => {
          moved = true
          latest = {
            x: clamp(startLeft + (moveEvent.clientX - origin.x), 12, Math.max(12, view.w - 40)),
            y: clamp(startTop + (moveEvent.clientY - origin.y), 12, Math.max(12, view.h - 40)),
          }
          // Move the panel directly: routing every pointermove through React
          // re-rendered the whole overlay each frame and the drag visibly
          // trailed the pointer. State catches up once, on release.
          if (dom !== null && dom !== undefined) {
            dom.style.left = `${Math.round(latest.x)}px`
            dom.style.top = `${Math.round(latest.y)}px`
          }
        }
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          const settled = panelRef.current
          if (!moved || settled === null) return
          // Released near a viewport edge: PIN the panel flush to that edge.
          // "Shove it aside and keep it there" is one gesture, not two.
          const width = settled.width || 430
          let edgePin = null
          if (latest.x < 26) edgePin = { x: 12, y: latest.y }
          else if (latest.x + width > view.w - 26) edgePin = { x: Math.max(12, view.w - width - 12), y: latest.y }
          else if (latest.y < 26) edgePin = { x: latest.x, y: 12 }
          if (edgePin !== null) {
            const pin = { x: Math.round(clamp(edgePin.x, 12, Math.max(12, view.w - 40))), y: Math.round(clamp(edgePin.y, 12, Math.max(12, view.h - 40))) }
            writePrefs({ pinPos: pin })
            commit({ ...settled, pinned: true, pinPos: pin })
            return
          }
          const delta = { x: latest.x - startLeft, y: latest.y - startTop }
          if (pinned) {
            const pin = { x: Math.round(latest.x), y: Math.round(latest.y) }
            writePrefs({ pinPos: pin })
            commit({ ...settled, pinPos: pin })
            return
          }
          // Remember where the reader put it, or the drag dies with this panel.
          const next = { x: clamp(baseOffset.x + delta.x, -600, 600), y: clamp(baseOffset.y + delta.y, -600, 600) }
          rememberOffset('beside', next)
          commit({ ...settled, placement: 'beside', offset: next })
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }, [commit])

      const startResize = React.useCallback((event) => {
        if (event.button !== 0) return
        const current = panelRef.current
        if (current === null) return
        event.preventDefault()
        event.stopPropagation()
        const dom = panelDomRef.current
        const startX = event.clientX
        const startWidth = current.width
        let width = startWidth
        const move = (moveEvent) => {
          width = clamp(startWidth + (startX - moveEvent.clientX), 320, Math.min(780, window.innerWidth - 40))
          // Same direct-DOM discipline as the drag: resize must track the
          // pointer, not wait for a React commit per frame.
          if (dom !== null && dom !== undefined) dom.style.width = `${Math.round(width)}px`
        }
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          const latest = panelRef.current
          if (latest === null) return
          commit({ ...latest, width })
          writePrefs({ width })
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }, [commit])

      /** Resize width AND height from the bottom-right corner. */
      const startCornerResize = React.useCallback((event) => {
        if (event.button !== 0) return
        const current = panelRef.current
        if (current === null) return
        event.preventDefault()
        event.stopPropagation()
        const dom = panelDomRef.current
        const startX = event.clientX
        const startY = event.clientY
        const startWidth = current.width
        // A height of 0 means "size to content"; the first corner drag starts
        // from whatever height the panel actually has.
        const startHeight = current.height > 0
          ? current.height
          : (dom !== null && dom !== undefined && dom.offsetHeight > 0 ? dom.offsetHeight : 420)
        let width = startWidth
        let height = startHeight
        const view = { w: window.innerWidth, h: window.innerHeight }
        const move = (moveEvent) => {
          // Right/bottom edges grow rightward and downward: the deltas ADD.
          // (The left-edge width handle is the mirror case and subtracts.)
          width = clamp(startWidth + (moveEvent.clientX - startX), 320, Math.min(780, view.w - 40))
          height = clamp(startHeight + (moveEvent.clientY - startY), 240, Math.min(760, view.h - 24))
          if (dom !== null && dom !== undefined) {
            dom.style.width = `${Math.round(width)}px`
            dom.style.height = `${Math.round(height)}px`
          }
        }
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          const latest = panelRef.current
          if (latest === null) return
          commit({ ...latest, width, height })
          writePrefs({ width, panelHeight: height })
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }, [commit])

      /** Pin the panel to its current screen position (stops following the code). */
      const togglePin = React.useCallback(() => {
        const current = panelRef.current
        if (current === null) return
        if (current.pinned === true) {
          commit({ ...current, pinned: false })
          return
        }
        const dom = panelDomRef.current
        const rawX = dom !== null && dom !== undefined ? dom.offsetLeft : 60
        const rawY = dom !== null && dom !== undefined ? dom.offsetTop : 60
        const pin = {
          x: Number.isFinite(rawX) ? rawX : 60,
          y: Number.isFinite(rawY) ? rawY : 60,
        }
        writePrefs({ pinPos: pin })
        commit({ ...current, pinned: true, pinPos: pin })
      }, [commit])

      /** Cycle the reading line-height: compact → standard → relaxed. */
      const cycleLeading = React.useCallback(() => {
        const order = ['compact', 'standard', 'loose']
        const now = leadingPrefOf(readPrefs())
        const next = order[(order.indexOf(now) + 1) % order.length]
        writePrefs({ leading: next })
        setPrefs((state) => ({ ...state, leading: next }))
      }, [])

      // ---- geometry -------------------------------------------------------
      const viewportWidth = typeof window === 'undefined' ? 1440 : window.innerWidth
      const viewportHeight = typeof window === 'undefined' ? 900 : window.innerHeight

      const menuNode = menu === null ? null : h('div', {
        key: 'menu',
        'data-dce': '',
        className: 'dce-menu',
        role: 'menu',
        style: { left: `${menu.x}px`, top: `${menu.y}px` },
        onPointerDown: (event) => event.stopPropagation(),
      },
      h('button', {
        type: 'button',
        'data-dce': '',
        className: 'dce-menu-item',
        role: 'menuitem',
        onClick: () => openPanel(menu.target, prefs.level),
      }, icon(ICON_SPARK, 13), menu.target.selection !== '' ? copy.selection : copy.blockAction),
      h('button', {
        type: 'button',
        'data-dce': '',
        className: 'dce-menu-item',
        role: 'menuitem',
        onClick: () => openPanel(menu.target, prefs.level, { mode: 'per-line' }),
      }, icon(ICON_LIST, 13), copy.perLineAction),
      h('button', {
        type: 'button',
        'data-dce': '',
        className: 'dce-menu-item',
        role: 'menuitem',
        onClick: async () => {
          const value = menu.target.selection !== '' ? menu.target.selection : menu.target.code
          const ok = await copyText(value)
          setMenu(null)
          if (ok) {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1200)
          }
        },
      }, icon(ICON_COPY, 13), copy.copyCode))

      let panelNode = null
      // The panel's settled screen position, for anchoring the controls
      // popover when the capsule's own rect is unavailable.
      let panelAnchorLeft = 12
      let panelAnchorTop = 12
      // The sidebar seat renders the same state in its own tab; painting the
      // floating panel at the same time would show the answer twice.
      const floatSeat = panel === null || panel.seat !== 'sidebar' || !sidebarSeatAvailable()
      if (panel !== null && floatSeat) {
        const anchorEl = panel.target.measureEl
        // A target restored from the durable recall record has no element: the
        // block may have scrolled out of a virtualized transcript or the page
        // may have reloaded. Fall back to a fixed rectangle instead of assuming
        // an element exists.
        const connected = anchorEl !== null && anchorEl !== undefined && anchorEl.isConnected !== false
        const rect = connected
          ? anchorEl.getBoundingClientRect()
          : { top: 96, left: 140, right: 440, bottom: 340, width: 300, height: 244 }
        // The floor must never exceed what the viewport can show, otherwise the
        // panel's right-hand controls fall outside the screen.
        const widthCeiling = Math.max(240, viewportWidth - 24)
        const width = clamp(panel.width, Math.min(320, widthCeiling), widthCeiling)
        const heightCeiling = Math.max(180, Math.round(viewportHeight * 0.72))
        const maxHeight = clamp(heightCeiling, Math.min(260, heightCeiling), 720)
        // Placement is a durable preference: beside the code, page centre, or
        // page left. "Beside" prefers the right of the block and falls back to
        // its left, then to centre, so a wide block never pushes the panel off.
        const placement = panel.placement || 'beside'
        let left
        if (placement === 'center') {
          left = (viewportWidth - width) / 2
        } else if (placement === 'left') {
          left = 16
        } else {
          left = rect.right + 14
          if (left + width > viewportWidth - 12) left = rect.left - width - 14
          if (left < 12 || left + width > viewportWidth - 12) {
            left = clamp(rect.left + rect.width / 2 - width / 2, 12, Math.max(12, viewportWidth - width - 12))
          }
        }
        // Reserve the panel's own height so its footer stays on screen. A fixed
        // constant here clipped the grade row whenever the block sat low.
        const lowestTop = Math.max(12, viewportHeight - Math.min(maxHeight, viewportHeight - 24) - 12)
        // A pinned panel holds the screen position it was pinned at: reading
        // continues while the code scrolls away, and the block may even
        // unmount without the panel closing.
        const pinnedAt = panel.pinned === true && panel.pinPos !== null && panel.pinPos !== undefined
          ? panel.pinPos
          : null
        const top = pinnedAt !== null
          ? clamp(pinnedAt.y, 12, lowestTop)
          : placement === 'beside'
            ? clamp(rect.top - 6 + panel.offset.y, 12, lowestTop)
            : clamp(72, 12, lowestTop)
        left = pinnedAt !== null
          ? clamp(pinnedAt.x, 12, Math.max(12, viewportWidth - width - 12))
          : clamp(left + (placement === 'beside' ? panel.offset.x : 0), 12, Math.max(12, viewportWidth - width - 12))
        panelAnchorLeft = Math.round(left)
        panelAnchorTop = Math.round(top)

        const levelInfo = LEVELS.find((entry) => entry.id === panel.level) || LEVELS[2]
        const meta = panel.target.kind === 'terminal'
          ? copy.terminalLabel
          : panel.target.kind === 'inline'
            ? copy.inlineLabel
            : `${panel.target.language || copy.codeLabel} · ${copy.lines(panel.target.code.split('\n').length)}`
        // Per-line answers say so right in the header, so a reader who forgot
        // which button they pressed can still tell the two apart.
        const modeMeta = panel.mode === 'per-line' ? ` · ${copy.perLinePanelMeta}` : ''

        const header = h('div', {
          key: 'head',
          className: 'dce-head',
          onPointerDown: startDrag,
        },
        icon(ICON_SPARK, 14),
        h('div', { className: 'dce-title' },
          h('span', null, copy.title),
          h('span', { className: 'dce-title-meta' }, ' ', levelInfo[lang], modeMeta, ' · ', meta,
            panel.model === '' ? null : ` · ${panel.model}`),
          panel.fromCache ? h('span', { className: 'dce-badge-cache' }, copy.fromCache) : null),
        h('div', { className: 'dce-grow' }),
        h('div', { key: 'actions', className: 'dce-actions', 'data-dce-no-drag': '' },
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-icon-btn',
            title: panel.pinned === true ? copy.unpinTitle : copy.pinTitle,
            'aria-label': panel.pinned === true ? copy.unpinTitle : copy.pinTitle,
            'aria-pressed': panel.pinned === true,
            'data-active': panel.pinned === true ? '' : undefined,
            onClick: togglePin,
          }, icon(ICON_LOCATE, 14)),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-icon-btn',
            title: copied ? copy.copied : copy.copy,
            'aria-label': copy.copy,
            onClick: copyExplanation,
            'data-active': copied ? '' : undefined,
          }, icon(copied ? ICON_CHECK : ICON_COPY, 14)),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-icon-btn',
            title: copy.regenerate,
            'aria-label': copy.regenerate,
            onClick: regenerate,
          }, icon(ICON_REFRESH, 14)),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-icon-btn',
            title: copy.close,
            'aria-label': copy.close,
            onClick: () => commit(null),
          }, icon(ICON_CLOSE, 14))))

        // The panel's controls live behind ONE capsule, the official Pill+Menu
        // pattern: the top of the panel stays a single slim row, and the
        // selectors (grades, focus, shape, spacing) open in an anchored
        // popover instead of occupying two permanent bars.
        const focusCount = panel.focus.size
        const capsuleRow = h('div', { key: 'controls', className: 'dce-pill-row' },
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-pill',
            'data-open': controlsOpen ? '' : undefined,
            'aria-expanded': controlsOpen === true,
            'aria-label': copy.levelAria,
            title: copy.levelAria,
            ref: (node) => {
              capsuleDomRef.current = node
            },
            onClick: () => setControlsOpen(controlsOpen !== true),
          },
          icon(ICON_SPARK, 12),
          h('span', null, `${panel.level}·${levelInfo[lang]}`),
          focusCount > 0 ? h('span', { className: 'dce-pill-dim' }, ` · ${copy.focus}×${focusCount}`) : null,
          panel.mode === 'per-line' ? h('span', { className: 'dce-pill-dim' }, ` · ${copy.perLinePanelMeta}`) : null,
          h('span', { className: 'dce-inline-caret' }, controlsOpen ? '▴' : '▾')))

        let body
        // A cut source says so inside the body it was cut from — silence here
        // reads as "the model ignored half my code".
        const truncNote = panel.truncated === true
          ? h('div', { key: 'truncated', className: 'dce-trunc dce-note-warn', role: 'note' }, copy.truncatedNotice)
          : null
        if (panel.status === 'error') {
          body = h('div', { key: 'body', className: 'dce-error', role: 'alert' },
            truncNote,
            h('div', null, `${copy.failed}：${panel.error || ''}`),
            h('button', { type: 'button', 'data-dce': '', className: 'dce-retry', onClick: regenerate }, copy.retry))
        } else if (panel.text === '') {
          body = h('div', { key: 'body', className: 'dce-body', 'data-empty': '' },
            truncNote,
            h('span', null, panel.streaming ? `${copy.streaming}…` : copy.empty))
        } else if (panel.mode === 'per-line') {
          // Partial parsing keeps finished rows visible while the rest of the
          // JSON streams; the strict parser still gates the settled view.
          const rows = renderPerLineRows(panel, { partial: panel.streaming === true })
          body = rows !== null
            ? h('div', { key: 'body', className: 'dce-body dce-perline' }, truncNote, rows)
            : h('div', {
              key: 'body',
              className: 'dce-body',
              ref: (node) => {
                if (node === null || panel.streaming === false) return
                if (node.scrollHeight - node.scrollTop - node.clientHeight < 56) node.scrollTop = node.scrollHeight
              },
            }, truncNote, renderExplanationMarkdown(panel.text, panel.streaming === true, lang))
        } else {
          body = h('div', {
            key: 'body',
            className: 'dce-body',
            ref: (node) => {
              if (node === null || panel.streaming === false) return
              if (node.scrollHeight - node.scrollTop - node.clientHeight < 56) node.scrollTop = node.scrollHeight
            },
          }, truncNote, renderExplanationMarkdown(panel.text, panel.streaming === true, lang))
        }

        const asked = panel.lastQuestion === ''
          ? null
          : h('div', { key: 'asked', className: 'dce-asked' }, `${copy.asked}：${panel.lastQuestion}`)

        const status = panel.streaming
          ? h('div', { key: 'status', className: 'dce-status', role: 'status' },
            h('span', { className: 'dce-dot' }), `${copy.streaming} · ${levelInfo[lang]}`)
          : null

        // Per-line mode has no follow-up: the answer is a note table, not a
        // conversation, and the Host ignores questions in this shape. The
        // whole-block switch stays one click away instead of a trip back to
        // the code block's banner.
        const foot = panel.mode === 'per-line'
          ? h('div', { key: 'foot', className: 'dce-foot dce-foot-nofollow' },
            h('span', { className: 'dce-note' }, copy.perLineHint),
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-linklike',
              onClick: () => {
                openPanel(panel.target, panel.level, {
                  mode: 'walkthrough',
                  focus: panel.focusText,
                  question: '',
                  history: [],
                })
              },
            }, copy.perLineToWhole))
          : h('div', {
            key: 'foot',
            className: quoted === '' ? 'dce-foot' : 'dce-foot dce-foot-quote',
          },
          quoted === ''
            ? null
            : h('div', { className: 'dce-quote-chip' },
              h('span', { className: 'dce-quote-chip-label' }, copy.quoteLabel),
              h('span', { className: 'dce-quote-chip-text' }, quoted),
              h('button', {
                type: 'button',
                'data-dce': '',
                className: 'dce-quote-chip-x',
                title: copy.quoteRemove,
                'aria-label': copy.quoteRemove,
                onClick: () => setQuoted(''),
              }, icon(ICON_CLOSE, 10))),
          h('div', { className: 'dce-foot-row' },
          h('textarea', {
            'data-dce': '',
            className: 'dce-input',
            rows: 1,
            placeholder: copy.followup,
            value: panel.question,
            'aria-label': copy.followup,
            onChange: (event) => {
              const current = panelRef.current
              if (current !== null) commit({ ...current, question: event.target.value })
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submitQuestion()
              }
            },
          }),
          h('button', {
            type: 'button',
            'data-dce': '',
            className: 'dce-send',
            title: panel.streaming ? copy.cancel : copy.send,
            'aria-label': panel.streaming ? copy.cancel : copy.send,
            onClick: () => {
              if (panel.streaming) stopStream()
              else submitQuestion()
            },
          }, icon(panel.streaming ? ICON_STOP : ICON_SEND, 14))))

        // Presets appear only on a settled walkthrough answer; the shortcut
        // hint yields its row to them, so the panel grows no permanent chrome.
        const presets = renderFollowupPresets(panel, copy, (label) => askFollowup(label))
        const settled = panel.text !== '' && panel.streaming !== true && panel.status !== 'error'
        const hintNode = settled ? null : h('div', { key: 'hint', className: 'dce-hint' }, copy.shortcutHint)

        panelNode = h('div', {
          key: 'panel',
          'data-dce': '',
          className: 'dce-panel',
          role: 'dialog',
          'aria-label': copy.title,
          ref: (node) => {
            panelDomRef.current = node
          },
          style: {
            left: `${Math.round(left)}px`,
            top: `${Math.round(top)}px`,
            width: `${Math.round(width)}px`,
            // A stored height only exists after the corner grip is used.
            ...(panel.height > 0 ? { height: `${Math.min(panel.height, maxHeight)}px` } : {}),
            maxHeight: `${maxHeight}px`,
            '--dce-leading': String(LEADING_VALUE[prefs.leading] || 1.65),
            '--dce-body-size': `${BODY_FONT_VALUE[prefs.bodySize] || 13}px`,
          },
        },
        h('div', { key: 'resize', className: 'dce-resize', 'data-dce': '', title: copy.resize, onPointerDown: startResize }),
        h('div', { key: 'resize-corner', className: 'dce-resize-corner', 'data-dce': '', title: copy.resize, onPointerDown: startCornerResize }),
        header,
        capsuleRow,
        asked,
        status,
        body,
        presets,
        foot,
        hintNode)
      }

      // The controls popover, anchored under the capsule and rendered as a
      // sibling of the panel (the panel clips its own overflow, so an absolute
      // child would be cut off). Re-renders on the same scroll/resize tick the
      // panel uses, so the popover follows its capsule.
      let controlsPop = null
      if (controlsOpen === true && panel !== null && floatSeat) {
        const capEl = capsuleDomRef.current
        const capRect = capEl !== null && capEl !== undefined && typeof capEl.getBoundingClientRect === 'function'
          ? capEl.getBoundingClientRect()
          : null
        // Anchor to the capsule when its rect is known; otherwise fall back
        // to the panel's own geometry (the capsule sits near its top-left).
        const anchored = capRect !== null && capRect !== undefined && capRect.width > 0
        const popWidth = 252
        const popLeft = clamp(anchored ? capRect.left : panelAnchorLeft + 12, 12, Math.max(12, viewportWidth - popWidth - 12))
        const popTop = clamp(anchored ? capRect.bottom + 6 : panelAnchorTop + 46, 12, Math.max(12, viewportHeight - 400))
        const levelInfo2 = LEVELS.find((entry) => entry.id === panel.level) || LEVELS[2]
        controlsPop = h('div', {
            key: 'controls-pop',
            'data-dce': '',
            className: 'dce-pop',
            role: 'group',
            'aria-label': copy.levelAria,
            ref: (node) => {
              popDomRef.current = node
            },
            style: { left: `${Math.round(popLeft)}px`, top: `${Math.round(popTop)}px`, width: `${popWidth}px` },
          },
          h('div', { className: 'dce-pop-label' }, copy.level),
          h('div', { className: 'dce-pop-levels' },
            LEVELS.map((entry) => h('button', {
              key: entry.id,
              type: 'button',
              'data-dce': '',
              className: 'dce-pop-level',
              'data-on': entry.id === panel.level ? '' : undefined,
              'aria-pressed': entry.id === panel.level,
              onClick: () => changeLevel(entry.id),
            }, h('span', { className: 'dce-level-num' }, String(entry.id)), h('span', null, entry[lang])))),
          h('div', { className: 'dce-pop-label' }, `${copy.focus} · ${copy.focusHint}`),
          h('div', { className: 'dce-pop-row' },
            FOCUS.map((entry) => h('button', {
              key: entry.key,
              type: 'button',
              'data-dce': '',
              className: 'dce-focus-chip',
              'data-on': panel.focus.has(entry.key) ? '' : undefined,
              'aria-pressed': panel.focus.has(entry.key),
              onClick: () => toggleFocus(entry.key),
            }, entry[lang]))),
          h('div', { className: 'dce-pop-row' },
            panel.mode === 'per-line'
              ? h('button', {
                type: 'button',
                'data-dce': '',
                className: 'dce-level',
                'data-on': '',
                'aria-pressed': true,
                title: copy.perLineToWhole,
                onClick: () => {
                  openPanel(panel.target, panel.level, {
                    mode: 'walkthrough',
                    focus: panel.focusText,
                    question: '',
                    history: [],
                  })
                },
              }, copy.perLine)
              : h('button', {
                type: 'button',
                'data-dce': '',
                className: 'dce-level',
                title: copy.perLineAction,
                onClick: () => {
                  openPanel(panel.target, panel.level, {
                    mode: 'per-line',
                    focus: panel.focusText,
                    question: '',
                    history: [],
                  })
                },
              }, copy.perLine),
            h('span', { className: 'dce-grow' }),
            h('button', {
              type: 'button',
              'data-dce': '',
              className: 'dce-level',
              'data-on': prefs.leading === 'standard' ? undefined : '',
              title: copy.leadingLabel,
              onClick: () => cycleLeading(),
            }, `${copy.leadingLabel}·${prefs.leading === 'compact' ? copy.leadCompact : prefs.leading === 'loose' ? copy.leadLoose : copy.leadStandard}`)),
          h('div', { className: 'dce-pop-label' }, `${levelInfo2[lang]}`))
      }

      // The per-line note layer: when a per-line answer is settled and the
      // reader asked for inline notes, each note is drawn beside its own code
      // line, in this fixed layer — never inside the host's React tree. The
      // scroll/resize bump that repositions the panel repositions these too.
      const inlineNotes = panel !== null && panel.mode === 'per-line'
        && prefs.perLineInline === true && panel.streaming !== true && panel.status !== 'error'
        ? renderInlineNotes(panel)
        : null

      return h('div', { className: 'dce-layer' }, menuNode, panelNode, controlsPop, inlineNotes)
    }

    /**
     * Install the locale handle, stylesheet, slot entries and control injector.
     * @param ctx - Client plugin context.
     */
    function apply(ctx) {
      try {
        const ready = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
        if (ready !== undefined && ready !== null) localeService = ready
      } catch {
        localeService = null
      }
      if (localeService === null && typeof ctx.inject === 'function') {
        // The locale domain may activate after this plugin; adopt it then.
        ctx.inject(['locale'], (child) => {
          publishLocaleService(child.locale)
        })
      }

      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-code-explainer'
      tag.textContent = CSS
      document.head.appendChild(tag)
      ctx.effect(() => () => tag.remove())

      // The injector must exist before the component mounts, so controls are
      // present on the very first paint of a transcript.
      ctx.effect(() => {
        let frame = 0
        const schedule = () => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(() => {
            frame = 0
            syncControls()
          })
        }
        schedule()
        return () => {
          if (frame !== 0) window.cancelAnimationFrame(frame)
          teardownControls()
        }
      })

      // One overlay entry owns the panel and the code menu.
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'code-explainer',
        order: 40,
      }, withSeatBoundary('overlay', CodeExplainer)))

      // Recall the most recent explanation from a real, rebindable command.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['shortcuts'], (child) => {
          const shortcuts = child.shortcuts
          if (shortcuts === undefined || typeof shortcuts.register !== 'function') return
          const dispose = shortcuts.register({
            id: 'code-explainer.recall',
            label: () => COPY[activeLang()].recallCommand,
            aliases: ['explain again', 'recall explanation', '最近解释'],
            defaults: {
              'desktop:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'desktop:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'desktop:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
            },
            // Recall works while reading and while typing, but never over a
            // modal, where the command would fight the dialog's own keys.
            regions: ['page', 'editable', 'terminal'],
            modals: [],
            resolve: () => ({
              status: 'handled',
              run: () => recallLast(),
            }),
          })
          ctx.effect(() => dispose)
        })
      }

      // The right-sidebar seat: a native tab type, opened through the shipped
      // service. Its body renders the same explanation the overlay owns.
      if (typeof ctx.get === 'function') {
        try {
          rightbarRef.current = ctx.get('sidebarRight') ?? null
        } catch {
          rightbarRef.current = null
        }
      }
      if (rightbarRef.current === null && typeof ctx.inject === 'function') {
        ctx.inject(['sidebarRight'], (child) => {
          // Some runtimes hand the service itself to the callback and others
          // nest it under `sidebarRight`; accept both, and say which one was
          // found so a seat that never opens leaves a trail instead of silence.
          const service = child.sidebarRight ?? (child !== null && typeof child.openTab === 'function' ? child : null)
          rightbarRef.current = service
          if (service === null) logWarn('seat', 'sidebarRight inject reached us without the service: keys=' + (child && typeof child === 'object' ? Object.keys(child).join(',') : typeof child))
          else logDebug('seat', 'sidebarRight service attached')
        })
      }

      // The tab TYPE itself must be registered with the sidebar's own tab
      // registry (`sidebarRightTabs`). The body/title slots alone contribute
      // the CONTENT, but without a registered type the page never appears in
      // the right sidebar and openTab() is a silent no-op — which is exactly
      // what "the sidebar seat does nothing" looked like.
      const registerTabType = (tabs) => {
        if (tabs === undefined || tabs === null || typeof tabs.register !== 'function') return false
        try {
          const dispose = tabs.register({
            // A page type: opened by kind, claims no resource address. The id
            // is the key the body and title seats below register under.
            id: SIDEBAR_KIND,
            kind: SIDEBAR_KIND,
            title: () => COPY[activeLang()].title,
          })
          if (typeof dispose === 'function') ctx.effect(() => dispose)
          logDebug('seat', 'sidebar tab type registered: ' + SIDEBAR_KIND)
          return true
        } catch (error) {
          logWarn('seat', 'sidebarRightTabs.register threw: ' + String(error && error.message ? error.message : error))
          return false
        }
      }
      let tabTypeRegistered = false
      try {
        const tabsService = typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : undefined
        tabTypeRegistered = registerTabType(tabsService)
      } catch {
        tabTypeRegistered = false
      }
      if (tabTypeRegistered !== true && typeof ctx.inject === 'function') {
        ctx.inject(['sidebarRightTabs'], (child) => {
          const tabs = child.sidebarRightTabs ?? (child !== null && typeof child.register === 'function' ? child : null)
          if (tabs === null) {
            logWarn('seat', 'sidebarRightTabs inject reached us without the registry: keys=' + (child && typeof child === 'object' ? Object.keys(child).join(',') : typeof child))
            return
          }
          registerTabType(tabs)
        })
      }
      if (typeof ctx.slots.inject === 'function') {
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: SIDEBAR_KIND,
        }, withSeatBoundary('sidebar', CodeExplainerTab)))
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: SIDEBAR_KIND,
        }, () => COPY[activeLang()].title))
      }

      // The General row is the discoverable shortcut; the page holds the rest.
      ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'code-explainer',
        order: 31,
      }, CodeExplainerSettings))

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'code-explainer',
        order: 120,
        label: () => COPY[activeLang()].settingsTitle,
      }, CodeExplainerPage))
    }

    return { inject: ['slots'], apply }
  },
})
