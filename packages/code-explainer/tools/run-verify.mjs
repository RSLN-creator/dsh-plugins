/**
 * verify 套件总入口。
 *
 * 这个文件是什么：按文件名顺序运行 `verify/*.mjs`，把三项结果分开统计——
 * 真正通过、环境前置不满足（SKIP）、以及回归（FAIL）。
 *
 * 关键数据流：子进程 stdout/stderr → 逐项判定 → 汇总行 `N/M checks passed`
 * 之外再打印 OK/SKIP/FAIL 计数。退出码只跟 FAIL 数量挂钩。
 *
 * 不可违反的约束：SKIP 不能计成 PASS。`live-deployment.mjs` 与
 * `served-bundle.mjs` 需要 `dsh web` 在跑，服务不在时它们自己以非零或
 * SKIP 文本结束；把它们计成通过等于掩盖「运行时从未验证」这件事。
 */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const verifyDir = join(here, '..', 'verify')

/** 这些套件只有在 `dsh web` 运行时才有意义，缺少服务不算回归。 */
const NEEDS_SERVER = new Set(['live-deployment.mjs', 'served-bundle.mjs'])

/** 这些套件需要本机安装 DSH（profile / 主题包）；干净 CI 环境没有，按 SKIP 记。 */
const NEEDS_LOCAL_DSH = new Set(['install-state.mjs', 'theme-tokens.mjs'])

const files = readdirSync(verifyDir).filter((name) => name.endsWith('.mjs')).sort()

const passed = []
const skipped = []
const failed = []

for (const name of files) {
  const run = spawnSync(process.execPath, [join(verifyDir, name)], {
    encoding: 'utf8',
    timeout: 120_000,
  })
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  const summary = (output.match(/(\d+)\/(\d+) checks passed/) ?? [])[0] ?? '(no summary)'
  const unreachable = /unreachable|no server answered|behind the login fence|SKIP/.test(output)
  const localDshMissing = process.env.CI === 'true' && NEEDS_LOCAL_DSH.has(name) && run.status !== 0
    && /at least one profile exists|ENOENT|no such file/i.test(output)

  if (localDshMissing) {
    skipped.push(`${name}  本机没有 DSH 安装/主题包，跳过`)
  } else if (run.status === 0 && !(NEEDS_SERVER.has(name) && unreachable && !/\d+\/\d+ checks passed/.test(output))) {
    passed.push(`${name}  ${summary}`)
  } else if (NEEDS_SERVER.has(name) && unreachable) {
    skipped.push(`${name}  服务未运行，未做运行时验证`)
  } else {
    failed.push(`${name}  ${summary}\n${output.trim().split('\n').slice(-8).join('\n')}`)
  }
}

for (const line of passed) console.log(`PASS  ${line}`)
for (const line of skipped) console.log(`SKIP  ${line}`)
for (const line of failed) console.log(`FAIL  ${line}`)

console.log(`\n套件 ${files.length} 个：通过 ${passed.length}，跳过 ${skipped.length}，失败 ${failed.length}`)
if (skipped.length > 0) {
  console.log('跳过的套件不代表通过——服务起来后需要重跑。')
}
process.exitCode = failed.length === 0 ? 0 : 1
