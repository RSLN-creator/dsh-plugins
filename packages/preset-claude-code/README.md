# dsh-preset-claude-code

Claude Code 模式的 DSH agent preset 声明。一个 bundle：`cordis.patch.yml` 里带一条 `@deepseek-ai/dsh-agent-preset` 插入，安装后设置页多一张「Claude Code 模式」预设卡。

## 它做什么

用 Claude Code 的真实系统提示驱动 DSH，工具、沙箱、审批、上下文注入全部沿用 DSH 自己的。唯一的区别在 `claudecode-prompt` 那一行：它在 `system-prompt/assemble` 瀑布上重写装配结果。

## 安装

```
plugin_manager install_bundle  target = 本目录
```

## 依赖

- `dsh-claudecode-prompt` —— 提供系统提示替换。`promptPath` 当前指向
  `<WORKSPACE>/dsh-claudecode-prompt/prompt/cc4-rules.md` 的**绝对路径**。
  换机器或改目录后这一行必须同步改，否则预设加载成功但提示词为空。
- 本机 DSH 版本需能解析 `@deepseek-ai/dsh-agent-preset` 与 `@deepseek-ai/dsh-tool-*` 系列行。

## 维护

改 `cordis.patch.yml` 后重装 bundle 并新开会话才生效；预设是装配期读取的，不热更新。
