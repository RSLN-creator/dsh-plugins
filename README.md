# dsh-plugins

自建的 DeepSeek Harness（DSH）插件合集。这些插件原本各自一个仓库，体量都小、共用同一套工具链，
合到一个 monorepo 里可以一次装依赖、一次跑全部验证。

## 包

| 包 | 是什么 | 验证 |
|---|---|---|
| [`packages/code-explainer`](packages/code-explainer) | 为对话里的代码块提供就地分级解释；Host 半（Node，模型调用与 SSE 路由）+ Client 半（页面脚本） | `npm test`（`verify/*.mjs` 套件） |
| [`packages/preset-claude-code`](packages/preset-claude-code) | Claude Code 风格的 DSH agent preset，用 `cordis.patch.yml` 装配自己的 prompt | `node tools/verify-prompt-path.mjs` |

## 用法

```powershell
pnpm install
pnpm -r test          # 跑每个包自己的验证
```

单个包也可以独立开发：

```powershell
cd packages/code-explainer
npm test
```

## 为什么合在一起

两个插件都是十来个文件的量级，`.gitignore`、换行规范、验证方式几乎一样。
分仓时改一次基线要改两遍，合起来之后 `pnpm -r test` 一次覆盖。

## 不合进来的

- `dsh-focus-island`（惜时岛）：DSH desktop profile 用符号链接直接指向它的目录，挪位置会让插件失效。
- `dsh-closure-pet`：上游 `fengshiyangrouguan/dsh-closure-pet` 的本地修改版，`author` 与 `LICENSE`
  仍指原作者，混进公开仓会让署名关系变模糊。
- `dsh-web-bridge`（dsh-webcode-bridge）：561 个文件、140 个测试文件，还有上游提交待合流，
  放进 monorepo 会让每次 CI 都跑全套。

## 来历

`code-explainer` 与 `preset-claude-code` 各自的完整提交历史都保留在各自原仓库；
本仓通过 `git subtree` 引入，因此 `git log` 仍能看到它们在合并前的提交。
