# dsh-code-explainer 项目规范

DeepSeek Harness（DSH）插件：为对话中的代码块提供就地分级解释。Host 半（Node，模型调用与 SSE 路由）+ Client 半（页面脚本，扫描注入与面板）。本文件约束在本项目工作的所有 AI 会话。

## 架构事实（动手前必读）

- 全部实现只有两个文件：`lib/index.js`（Host）与 `lib/client.js`（Client）。没有构建步骤、没有依赖；Client 是 `window.__ModuleLoader__.load` 的平台 bundle，Client 改动刷新页面生效，**Host 改动必须重启 `dsh web` 进程**（插件经 node_modules 链接加载，HMR 不覆盖）。行数以 `wc -l` 现查为准，本文件不写死。
- 装在哪个 profile 是第一事故源：桌面 GUI 跑 `~/.dsh/profiles/desktop`，`dsh web` 跑 `~/.dsh/profiles/web`。功能"全都不存在"先查 profile，再查代码。
- 承载块在 DOM 里各自有标记：Markdown 代码块是 `[data-code-block-content]`（配套 `[data-code-block-banner]`），终端卡是 `[data-terminal]`，其余分支见 `collectTargets()`。扫描入口是 `collectTargets()`，不要照抄行号。

## 红线（违反即返工）

1. **绝不把控件注入宿主 React 树**——mutating React 拥有的节点会 removeChild 崩溃。一律渲染进 `shell.overlay`（官方浮动座位），从目标块自身的矩形定位。
2. **CSS 只用主题令牌**：颜色用 `--dsw-alias-*` 语义别名，等宽字体是 `--ds-font-family-code`（`--ds-` 没有 `w`）。写死颜色值 = 明暗主题必坏一个。令牌名拼错不报错、静默回退，改动后必须跑 `verify/theme-tokens.mjs`。
3. **文案不进逻辑**：一切用户可见文字进 `locale/zh.json` 与 `en.json` 两份；`verify/copy-audit.mjs` 抓死键与缺键。
4. **不把界面文字发给模型**：提取代码文本时跳过 banner 与自身控件（历史缺陷，`verify/click-kinds.mjs` 防回归）。
5. **缓存身份必须覆盖一切影响答案的维度**：源码、档位、侧重、kind、模板、语言、mode。漏一个维度 = 改了设置却命中旧答案。

## 验证文化

- verify 套件是交付闸门，交付前跑 `npm test`（= `tools/run-verify.mjs`，逐个跑 `verify/*.mjs`）：它把通过 / 跳过 / 失败分开计，SKIP 不计成 PASS。**有任何 FAIL 不许交付；任何行为修复先在 verify 里固化断言**。套件与项数以这轮实跑输出的 `N/M checks passed` 为准，不要在本文件里写死。
- `verify/live-deployment.mjs` 需要 `dsh web` 在跑（默认探 `http://127.0.0.1:3917`）；没起服务时它报 unreachable，这是环境前置条件不满足，不是代码回归——报数时如实分开计。
- 文本断言只证明"写了这段字符串"；行为必须用真实渲染（render-smoke）、真实点击（click-to-request）、真实标记（scan-markup）证明。测试替身要先自证与浏览器语义一致（dom-contract 模式）。
- 结论与审查意见一律带 `文件:行号`；"子代理说"不算证据，用实际命令或源码验证。

## 变更纪律

- Conventional Commits；每完成一个重要变更，向 `.claude/GEP-skills/20-Events/` 追加一行式 Event：`[YYYY-MM-DD] 摘要 | 操作文件 | 影响`。只读任务不留痕。
- 新功能配新验证套件；扩展功能扩展对应套件。
- 参考资源：官方 monorepo 在 `<WORKSPACE>\dsh-webcode-bridge\reference\deepseek-harness\`（docs/cordis-tutorial、docs/cordis-api、docs/web-styling.zh.md、packages/client/ui-primitives）；同类插件源码在 `<WORKSPACE>\dsh-webcode-bridge\reference\`（47 个项目）与 `<WORKSPACE>\_plugin-src\`；本项目 API 面速查在 `docs/dev/`。
