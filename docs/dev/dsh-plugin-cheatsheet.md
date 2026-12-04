# 本项目用到的 DSH API 面速查

全部结论来自本仓库源码与官方 monorepo（`<WORKSPACE>\dsh-webcode-bridge\reference\deepseek-harness\`，下称 `$H`）。行号以 2026-10-24 的代码为准。

## Host 半（lib/index.js）

| 能力 | 用法 | 出处 |
|---|---|---|
| 插件形态 | 函数插件，命名导出 `apply(ctx)`；loader 经 `cordis.patch.yml` 挂载 | `$H/docs/cordis-tutorial/01-first-plugin.zh.md` |
| 注册 HTTP 路由 | `disposers.push(ctx.webServer.register({ method, path, handler }))`，三条：POST `/explain`、GET `/models`、GET `/status` | `lib/index.js:529,561,580` |
| 模型服务 | `ctx.get('llm')`，判 `typeof llm.stream === 'function'` 后用 `llm.stream({ provider, model, system, messages, maxTokens, signal, sessionId? })` | `lib/index.js:232,660-671` |
| 会话/请求头 | `ctx.get('sessions')` → `sessions.get(id)?.requestHeader?.()` | `lib/index.js:187-189` |
| 默认模型路由 | `ctx.get('agentDefaultModel')` | `lib/index.js:195` |
| 路由护栏 | `resolveTarget(ctx, sessionId, requested)`：只接受本 profile 已注册 provider，未知回退会话默认 | `lib/index.js:608-640` 附近 |
| 日志 | `ctx.logger.warn(...)`（本项目封装 `warnLog`） | `lib/index.js:29-31` |
| 生命周期 | `ctx.effect(() => () => {…})` 返回 disposer；reload/teardown 按序撤销 | `lib/index.js:712`；`$H/docs/cordis-primer.zh.md` |
| SSE 帧 | `meta`（level/provider/model/source）→ `delta` → `done`；`error` 帧承载失败 | `lib/index.js:655-680` |
| 输入护栏 | `text()` 截断、`MAX_CODE_CHARS=32000`、`normalizeKind`、`levelOf`、模板 4000 字符/项 | `lib/index.js` 顶部常量区 |

事件分发五种模式（emit/waterfall/parallel/serial/bail）与 waterfall 环绕语义见 `$H/docs/cordis-primer.zh.md`；本项目目前只用服务直调，未订阅 harness 事件。

## Client 半（lib/client.js）

| 能力 | 用法 | 出处 |
|---|---|---|
| bundle 装载 | `window.__ModuleLoader__.load({ id, factory(require) })`；`platform: 'web'`、`immediately: true`、`inject: ['@deepseek-ai/dsh-client-ui-conversation']` 在 package.json `dsh.client` | `lib/client.js:36`、`package.json` |
| React | `require('react')`，`h = React.createElement`（无 JSX，无构建） | `lib/client.js:39-40` |
| 代码块标记 | `[data-code-block-banner]` 头部行、`[data-code-block-content]` 内容视口、`[data-line-numbers]` 卡片壳 | `lib/client.js:11-13`；`$H/packages/client/ui-primitives/src/markdown/CodeBlock.tsx:188-209` |
| 六类扫描 | `document.querySelectorAll` 上 `data-code-block-content` / `data-terminal` / `data-diff` / `data-read` / `data-search` / 裸 `pre` | `lib/client.js:1287-1350` |
| 控件宿主 | `shell.overlay`（官方浮动座位），控件从目标块矩形定位，节流扫描随 scroll/resize/mutation 重测 | `lib/client.js:1-34` 注释 |
| 缓存身份 | FNV-1a 哈希 `cacheKeyOf(target, level, focus, template, answerLang)`；身份七维度 | `lib/client.js:715-761` |
| 请求 | `fetch(ROUTE + '/explain', { credentials: 'same-origin' })` + SSE 解析（`\n\n` 分帧、`data: ` 前缀 JSON） | `lib/client.js:1721-1819` |
| 模型列表 | `GET /models` 来自 `llm.listProviders()/listModels()` | `lib/client.js:1874` |
| 右侧栏座位 | `ctx.sidebarRight.openTab`，tab 类型注册于 `sidebar.right.pane.tab` | `lib/client.js:3535` 起注入 |
| 快捷键 | `ctx.shortcuts.register` 官方命令（设置→快捷键可见可重绑）；焦点在输入框时让位 | `lib/client.js:3497` 起注入 |
| locale | `ctx.inject(['locale'], …)`；COPY 双语表 + locale/*.json | `lib/client.js:3459` |
| 持久偏好 | `localStorage['dsh-code-explainer:v1']`（`STORAGE_KEY`） | `lib/client.js:45` |
| 分级日志 | `logDebug/logWarn/logError`（debug 由 `localStorage['dsh-code-explainer:debug']` 开关）；Host 侧 `requestLog` 受 `DSH_CODE_EXPLAINER_LOG=1` 控制 | `lib/client.js` logging 区、`lib/index.js` requestLog |

## 样式规则（详单见 native-ui-contract.md）

规范正本：`$H/docs/web-styling.zh.md`。要点：功能组件用 `--dsw-alias-*` 语义令牌；CSS Modules + `clsx`，禁组件库/Tailwind；中性边框一律 0.5px；高层级表面 `border:0` + `--dsw-elevation-panel/prominent`；正圆配 `corner-shape: round`；源码/终端/diff 行不换行（`--dsl-code-block-line-white-space`）。
