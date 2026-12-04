/**
 * 验证 Claude Code 预设的自定义 promptPath 真的被装配上。
 *
 * 为什么单独写：上游 tools/verify.mjs 只验证它自己的 vendored prompt；本预设改用
 * dsh-preset-claude-code/prompt/cc4-rules.md，这条路径是否被读到没有任何现有测试覆盖。
 * 2026-12-03 删掉本地 fork 后，这是唯一还依赖绝对路径 promptPath 的地方。
 *
 * 做法照搬上游 verify.mjs：一次性 profile（bundles 声明）+ `--patch <overlay>` 传补丁行 +
 * junction 到插件源码。注意补丁必须走 `--patch` 参数——写在 profile 目录的
 * cordis.patch.yml 不会被这个调用形式加载，debug 也就不会生效，sections 行不会打印。
 * profile 名带 pid，finally 删除。
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 仓库根由本文件位置反推：tools/ 的上一级
// _plugin-src 可能在工作区根，也可能在 monorepo 的上一级；逐级上溯找到为止。
function findPluginSrc(start) {
  let dir = start
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, '_plugin-src', 'dsh-claudecode-prompt')
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.join(start, '..', '_plugin-src', 'dsh-claudecode-prompt')
}

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const PRESET_PROMPT = path.join(REPO_ROOT, 'prompt', 'cc4-rules.md')
// 插件本体来自上游克隆，位置可用环境变量覆盖
const PLUGIN_SRC = process.env.CLAUDECODE_PLUGIN_SRC?.trim()
  || findPluginSrc(REPO_ROOT)
const DSH_HOME = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
const PROFILE_NAME = `cc4-verify-${process.pid}`
const PROFILE_DIR = path.join(DSH_HOME, 'profiles', PROFILE_NAME)
const OVERLAY_DIR = path.join(os.tmpdir(), `cc4-overlay-${process.pid}`)

if (!fs.existsSync(PRESET_PROMPT)) {
  console.error(`FAIL  promptPath 不存在：${PRESET_PROMPT}`)
  process.exit(1)
}

const packageJson = {
  name: `dsh-profile-${PROFILE_NAME}`,
  private: true,
  dependencies: {},
  dsh: {
    profile: {
      bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'],
      patchReload: 'startup',
    },
  },
}

const patchYml = [
  '- insert:',
  '    - id: claudecode-prompt',
  '      name: dsh-claudecode-prompt',
  '      config:',
  `        promptPath: ${PRESET_PROMPT}`,
  '        includeIdentity: false',
  '        toolNames: dsh',
  '        debug: true',
  '        keepSections: []',
  '',
].join('\n')

fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
fs.rmSync(OVERLAY_DIR, { recursive: true, force: true })
fs.mkdirSync(path.join(PROFILE_DIR, 'node_modules'), { recursive: true })
fs.mkdirSync(OVERLAY_DIR, { recursive: true })
fs.writeFileSync(path.join(PROFILE_DIR, 'package.json'), JSON.stringify(packageJson, null, 2))
fs.writeFileSync(path.join(OVERLAY_DIR, 'cordis.patch.yml'), patchYml)
fs.symlinkSync(PLUGIN_SRC, path.join(PROFILE_DIR, 'node_modules', 'dsh-claudecode-prompt'), 'junction')

const overlayFile = path.join(OVERLAY_DIR, 'cordis.patch.yml')

let output = ''
try {
  output = await new Promise((resolve) => {
    const child = spawn('dsh', ['--profile', PROFILE_NAME, '--patch', overlayFile, 'say ok'], { shell: true })
    let buffer = ''
    const timer = setTimeout(() => { child.kill(); resolve(buffer) }, 120_000)
    child.stdout.on('data', (chunk) => { buffer += chunk })
    child.stderr.on('data', (chunk) => { buffer += chunk })
    child.on('close', () => { clearTimeout(timer); resolve(buffer) })
  })
} finally {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  fs.rmSync(OVERLAY_DIR, { recursive: true, force: true })
}

const active = output.split('\n').find((line) => line.includes('[dsh-claudecode-prompt] active'))
const sections = output.split('\n').find((line) => line.includes('] sections ') || /sections \d+ -> \d+/.test(line))

console.log(active ?? '(未出现 active 行)')
console.log(sections ?? '(未出现 sections 行)')
if (active === undefined) {
  console.log('--- 输出末尾 ---')
  console.log(output.trim().split('\n').slice(-12).join('\n'))
}

const checks = [
  ['装配读到了预设自己的 promptPath', Boolean(active && active.includes('cc4-rules.md'))],
  ['装配把原有段全部替换为 claudecode:prompt', Boolean(sections && sections.includes('claudecode:prompt') && /-> 1 \[/.test(sections))],
]

let failed = 0
for (const [label, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) failed++
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
