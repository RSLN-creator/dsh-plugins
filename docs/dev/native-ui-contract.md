# 原生 UI 契约速查（代码块 / 注入点 / 令牌）

注入控件要"像原生"，依据全部来自官方 monorepo（`$H = <WORKSPACE>\dsh-webcode-bridge\reference\deepseek-harness`）。**这些规格只引用，不改写**；怀疑过期时回源码核对。

## 代码块的逐行 DOM（CodeBlock.tsx 三臂）

`$H/packages/client/ui-primitives/src/markdown/CodeBlock.tsx`（212 行）。一个代码块只有三种渲染臂，**逐行锚点三臂统一**：

| 臂 | 触发 | 结构 |
|---|---|---|
| 流式臂 | streaming 中 | `<pre class="shiki css-variables"><code>` 内逐行 `<span class="line">`，32 行一组 Fragment；行对行 DOM 一致（`renderLine`，:60-69） |
| shiki HTML 臂 | 结束 + 语法高亮就绪 | `highlightToHtml` 生成的静态 span 树经 `dangerouslySetInnerHTML`（:184）——同样含 `.line` |
| plain 臂 | 无高亮或行号模式 | `<pre class="plain"><code>` 逐行 `<span class="line">{line}</span>`（:179-181） |

**换臂风险**：流式完成后 streaming 臂 → shiki HTML 臂整体替换 DOM；虚拟滚动卸载重建。任何逐行注入必须能重扫（MutationObserver/节流扫描）并容忍锚点消失。

稳定语义钩子（:188-209）：

- `[data-code-block-content]` 内容视口（扫描根）
- `[data-code-block-banner]` 头部行（语言 + 复制按钮 + 本插件注入的 actions）
- `data-line-numbers` 卡片壳属性；`md-code-block` 类
- `--dsl-code-block-line-number-width` 行号槽宽（`Nch`，N=行数位数，最小 2）

## 行号与行高

- 行号是 **CSS counter 画的伪元素**，不是 DOM 节点：`CodeBlock.module.css:137-143` `.numbered :where(pre) code > :global(.line)::before { content: counter(source-line) }`。行号 = `.line` 在 `code` 直接子级里的序号（+1）。
- 行高 `line-height: 18px`（module.css:49）；换行规则 `--dsl-code-block-line-white-space: pre`（:114，行号模式 pre-wrap 可切）。
- `.line` 里是逐 token 的 `<span style="color:…">`（`lineSpans`，highlight.ts:326）。

## 宿主控件规格（README「入口放哪里」的原始依据）

- `._action_` 头部 actions 行按钮：24×24、`--dsw-radius-sm`（对齐「复制」「自动换行」）。
- `Tag`（neutral 胶囊，对齐「退出码 1」）：`border-radius:999px`、`padding:1px 8px`、11px/17px、`font-weight:500`、前置 4px 圆点；退出码胶囊另有 `margin-left:8px`。

## 本插件在用的 CSS 令牌（2026-10-24 清点，改动时同步 verify/theme-tokens.mjs）

`--dsw-alias-border-l`、`--dsw-alias-label-primary/secondary/tertiary/caption`、`--dsw-alias-label-primary-foreground`、`--dsw-alias-brand-primary`、`--dsw-alias-bg-layer-*`、`--dsw-alias-bg-base`、`--dsw-alias-bg-overlay`、`--dsw-alias-bg-module-platform`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-state-business-primary`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-warn-primary`、`--dsw-alias-state-success-primary`、`--dsw-alias-settings-card-stroke/fill`、`--dsw-radius-sm/md/xl`、`--dsw-elevation-panel/prominent`、`--dsw-focus-ring-color/width`、`--ds-font-family-code`。

易错：等宽字体是 `--ds-font-family-code`（`--ds-`，无 `w`）。阴影写死 rgba 在深色主题下消失；开关旋钮写死 `#fff` 同理——一律走令牌。

## 令牌正本位置

`$H/packages/client/ui-theme/src/styles/`（静态色阶、别名、排版、动效、阴影）；职责划分与组件规则全文：`$H/docs/web-styling.zh.md`。ui-primitives 组件目录是跨功能包复用控件的唯一通道，先复用再另写。
