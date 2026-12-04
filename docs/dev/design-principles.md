# 设计原则速查（Apple HIG × DSH web-styling）

来源：Apple Human Interface Guidelines（clarity / deference / depth 三原则）对照 `$H/docs/web-styling.zh.md` 的令牌规范，落成本项目的 UI 约束。改样式前先读这里；与 web-styling 冲突时**以 web-styling 为准**。

## 三原则在本项目的落地

| HIG 原则 | 本项目含义 | 反例（禁止） |
|---|---|---|
| Clarity（清晰） | 文字可读优先于装饰；排版层级只有四档 | 10px 小字、用色彩区分本可用字重区分的信息 |
| Deference（内容优先） | chrome 服务于代码内容；附着物（行内注释）是注释不是卡片 | 给注释条加边框+阴影做成弹窗感；面板头部堆满徽章 |
| Depth（层次） | 层次靠 elevation 令牌表达，动效只用于解释（生成中脉冲、定位闪烁），均带 reduced-motion 回退 | 无功能装饰动画；写死 rgba 阴影 |

## 硬约束（本项目的"四统一"）

1. **圆角三档**：控件 `--dsw-radius-sm`（6px，按钮/chip/菜单项/输入类小件）；容器 `--dsw-radius-md`（8px，菜单/输入框/发送键/代码块）；面板与设置卡 `--dsw-radius-xl`（12px）。胶囊 `999px` 必须配 `corner-shape:round`。不出现 4/7/10px 等游离值（行内代码 4px 除外，它是文本内嵌物不是控件）。`verify/client-smoke` 用断言守着这条。
2. **字号四档**：11 caption（meta/hint/行号/标签）、12 控件文字、12.5 正文、13 标题。等宽字体一律 `--ds-font-family-code`。
3. **交互两态一个令牌**：hover 一律 `--dsw-alias-interactive-bg-hover`；选中态（data-on）用 `--dsw-alias-bg-layer-2` + brand 描边。focus-visible 一律 2px 描边。
4. **水平节奏 12px**：面板各横条（bar/focus/body/foot/status/hint）左右 padding 统一 12px（body 顶 10 底 14）。
5. **盒模型两条规则**：覆盖层内 `.dce-layer *` 与设置面 `.dce-page/.dce-row/.dce-tab` 及其后代一律 `box-sizing:border-box`——设置面渲染在覆盖层之外，漏掉这条输入框就会撑破卡片。开关用官方 Switch 的 36×20 脚印（旋钮 16px、行程 16px）。

## 附着物形态（deference 的具体判例）

行内逐行注释是**内容的延伸**：无 border、无 elevation、`bg-layer-2` 静默底、secondary 文字色。任何"看起来像弹窗/卡片"的附着物都是过度设计——弹窗形态只属于真正需要遮挡内容的浮层（菜单、面板本体）。
