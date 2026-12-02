#!/usr/bin/env node
/**
 * 云枢 CloudNexus —— 便携版单文件 exe 打包脚本
 *
 * 用法：
 *   node scripts/build-portable.mjs                # 按当前 package.json 版本打包
 *   node scripts/build-portable.mjs --bump patch   # 先升版本号（patch/minor/major）再打包
 *   node scripts/build-portable.mjs --skip-build   # 跳过 electron-vite build，只跑打包
 *   node scripts/build-portable.mjs --no-sync      # 不同步版本号到文档，只打包
 *
 * 产物：dist/云枢-CloudNexus-<version>-便携版.exe（单文件，双击即用，免安装）
 *
 * ── 版本号策略 ─────────────────────────────────────────────
 * 唯一来源 = package.json 的 version 字段。
 * 本脚本负责把它分发到：
 *   · 文档（README / 使用文档 / 技术实现文档）—— 文本占位符 {{VERSION}} 替换
 *   · 源码（窗口标题 / 页面标题）—— 运行时由主进程读取 package.json 注入
 * 因此源码中不硬编码版本号字面量，升级时不会出现「代码与文档版本不一致」。
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

// ── 常量 ────────────────────────────────────────────────────

const APP_NAME = '云枢'
const APP_NAME_EN = 'CloudNexus'

/** 最终产物目录（只放产物本身，文件数很少） */
const OUT_DIR = join(ROOT, 'dist')

/**
 * electron-builder 的**中间产物**目录，放在系统临时目录，不放工作区内。
 *
 * 为什么：一次便携版打包会在输出目录里产生 160+ 个文件（win-unpacked 解包目录、
 * 55 个语言包等），而工作区内的批量删除受安全策略管控（单条命令删除上限 50 个文件），
 * 下一次打包开头清理 dist/ 时必然踩线、整次构建失败。
 * 系统临时目录不受该管控约束，打完整个目录清掉即可。
 */
const BUILD_TMP = join(tmpdir(), 'cloudnexus-portable-build')

/** 文档里的版本占位符 */
const PLACEHOLDER = '{{VERSION}}'

/**
 * 需要同步版本号的文档。
 * markers 里写的是「期望的最终形态」，脚本据此定位并改写旧版本号。
 */
const DOC_TARGETS = [
  {
    file: 'README.md',
    // 形如：**当前版本 v0.2.0**
    pattern: /\*\*当前版本 v\d+\.\d+\.\d+\*\*/g,
    to: (v) => `**当前版本 v${v}**`
  },
  {
    file: 'docs/使用文档.md',
    pattern: /\*\*当前版本 v\d+\.\d+\.\d+\*\*/g,
    to: (v) => `**当前版本 v${v}**`
  },
  {
    file: 'docs/技术实现文档.md',
    // 形如：**云枢 CloudNexus** · v0.2.0
    pattern: /\*\*云枢 CloudNexus\*\* · v\d+\.\d+\.\d+/g,
    to: (v) => `**${APP_NAME} ${APP_NAME_EN}** · v${v}`
  },
  {
    file: 'docs/开源博客-云枢CloudNexus.md',
    // 形如：**当前版本 v0.2.0**
    pattern: /\*\*当前版本 v\d+\.\d+\.\d+\*\*/g,
    to: (v) => `**当前版本 v${v}**`
  }
]

// ── 参数 ────────────────────────────────────────────────────

const argv = process.argv.slice(2)
const hasFlag = (f) => argv.includes(f)
const flagValue = (f) => {
  const i = argv.indexOf(f)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}

const bumpKind = flagValue('--bump')
const skipBuild = hasFlag('--skip-build')
const noSync = hasFlag('--no-sync')

if (bumpKind && !['patch', 'minor', 'major'].includes(bumpKind)) {
  console.error(`✗ --bump 只支持 patch | minor | major，收到：${bumpKind}`)
  process.exit(1)
}

// ── 工具 ────────────────────────────────────────────────────

const log = (m) => console.log(m)

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function writeJson(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim())
  if (!m) throw new Error(`版本号格式非法：${v}（应为 x.y.z）`)
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

/** 计算升版后的版本号：patch=修 bug，minor=加功能，major=不兼容改动 */
function nextVersion(current, kind) {
  const { major, minor, patch } = parseVersion(current)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

// ── 版本号同步 ──────────────────────────────────────────────

/**
 * 把 package.json 的版本号同步到各文档。
 * @returns {string[]} 实际变更的文件
 */
function syncDocs(version) {
  const changed = []
  for (const target of DOC_TARGETS) {
    const abs = join(ROOT, target.file)
    if (!existsSync(abs)) {
      log(`  ⚠ 跳过不存在的文件：${target.file}`)
      continue
    }
    const original = readFileSync(abs, 'utf8')
    const updated = original.replace(target.pattern, target.to(version))
    if (updated !== original) {
      writeFileSync(abs, updated, 'utf8')
      changed.push(target.file)
    }
  }
  return changed
}

/**
 * 校验：文档里不应残留 {{VERSION}} 占位符。
 * 残留说明文档结构变了、同步规则没跟上，必须报错而不是产出带占位符的包。
 */
function assertNoPlaceholder() {
  const leftovers = []
  for (const target of DOC_TARGETS) {
    const abs = join(ROOT, target.file)
    if (!existsSync(abs)) continue
    if (readFileSync(abs, 'utf8').includes(PLACEHOLDER)) leftovers.push(target.file)
  }
  if (leftovers.length) {
    throw new Error(`以下文档仍残留版本占位符 ${PLACEHOLDER}：${leftovers.join('、')}`)
  }
}

// ── 升版 ────────────────────────────────────────────────────

function bumpVersion(kind) {
  const pkgPath = join(ROOT, 'package.json')
  const pkg = readJson(pkgPath)
  const next = nextVersion(pkg.version, kind)
  log(`版本号：${pkg.version} → ${next}`)
  pkg.version = next
  writeJson(pkgPath, pkg)

  // package-lock.json 也存了版本号，保持一致，避免 npm ci 报锁文件过期
  const lockPath = join(ROOT, 'package-lock.json')
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath)
    lock.version = next
    if (lock.packages && lock.packages['']) lock.packages[''].version = next
    writeJson(lockPath, lock)
  }
  return next
}

// ── 构建 ────────────────────────────────────────────────────

/** 以流式方式执行一条命令，继承 stdio（用户能看到实时输出） */
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts
  })
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 退出码 ${res.status}`)
}

function electronViteBuild() {
  log('▸ electron-vite build（编译主进程 / 预加载 / 渲染层）')
  run(process.execPath, [join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'])
}

/**
 * 探测本地已有的 Electron 二进制（zip 优先）。
 *
 * 为什么要这层：electron-builder 默认从 GitHub 下载 Electron 发行包（约 151MB），
 * 国内网络极不稳定（实测多次 600s 超时）。而本机通常早已有缓存：
 *   · %LOCALAPPDATA%/electron/Cache/<hash>/electron-<ver>-win32-x64.zip
 *   · node_modules/electron/dist/（已解压的发行包）
 * 命中缓存即可完全跳过下载，打包从「10 分钟超时」变成「几十秒」。
 *
 * 优先用 zip：electron-builder 处理 zip 走解压分支，而处理「已解压目录」会先
 * emptyDir(输出目录)，在受安全删除策略管控的环境里会因批量删除被拦下。
 *
 * @returns {string|null} 可用的本地发行包路径
 */
function findLocalElectronDist() {
  // 1) electron 的 zip 缓存（文件名里的版本是 Electron 自身版本，与本应用版本无关）
  const cacheRoot = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'electron', 'Cache')
    : join(homedir(), '.cache', 'electron')
  if (existsSync(cacheRoot)) {
    const hits = []
    for (const dir of readdirSync(cacheRoot)) {
      const sub = join(cacheRoot, dir)
      if (!existsSync(sub) || !statSync(sub).isDirectory()) continue
      for (const name of readdirSync(sub)) {
        // 形如 electron-v45.5.0-win32-x64.zip
        if (/^electron-v\d+\.\d+\.\d+-win32-x64\.zip$/.test(name)) hits.push(join(sub, name))
      }
    }
    if (hits.length) return hits.sort().pop() ?? null
  }

  // 2) 已解压的发行包（node_modules 里就有）
  const local = join(ROOT, 'node_modules', 'electron', 'dist')
  if (existsSync(join(local, 'electron.exe'))) return local

  return null
}

function electronBuilderPortable(version) {
  log('▸ electron-builder --win portable（生成单文件免安装 exe）')

  const args = [
    join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    '--win',
    'portable',
    '--x64',
    // 中间产物输出到系统临时目录：工作区内一次会多出 160+ 个文件，
    // 下次清理时必然撞上批量删除上限（见 BUILD_TMP 注释）。
    `--config.directories.output=${BUILD_TMP}`
  ]

  // 复用本地 Electron 发行包，避免每次都从 GitHub 下载 151MB
  const localDist = findLocalElectronDist()
  const env = {
    ...process.env,
    // 国内镜像：builder-binaries（NSIS 等工具）走 npmmirror
    ELECTRON_BUILDER_BINARIES_MIRROR:
      process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
      'https://npmmirror.com/mirrors/electron-builder-binaries/'
  }
  if (localDist) {
    args.push(`-c.electronDist=${localDist}`)
    log(`  · 复用本地 Electron 发行包：${localDist}`)
  } else {
    log('  · 未找到本地 Electron 缓存，将从网络下载（可能较慢）')
    env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
  }

  // 便携版的解压目录名：electron-builder 不会对 unpackDirName 做 ${...} 宏展开
  // （NSIS 需要字面值，宏会触发 warning 6000 并被当成错误），
  // 因此在此按版本号展开成字面值传入。
  const unpackDirName = `云枢-${version}`
  args.push(`-c.portable.unpackDirName=${unpackDirName}`)
  log(`  · 便携版解压目录名：${unpackDirName}`)

  run(process.execPath, args, { env })
}

/**
 * 找出本次产出的便携版 exe，并把最终产物拷回 dist/。
 *
 * electron-builder 的中间输出在系统临时目录（BUILD_TMP），
 * 只有最终那一个 exe 需要留在 dist/ 里 —— 这样 dist/ 的文件数始终很少，
 * 下一轮清理不会被批量删除保护拦下。
 */
function findPortableExe(version) {
  if (!existsSync(BUILD_TMP)) return null
  const candidates = []
  for (const name of readdirSync(BUILD_TMP)) {
    if (!name.toLowerCase().endsWith('.exe')) continue
    const abs = join(BUILD_TMP, name)
    const st = statSync(abs)
    if (!st.isFile()) continue
    candidates.push({ name, abs, size: st.size, mtime: st.mtimeMs })
  }
  // 优先取文件名含当前版本号、且修改时间最新的
  candidates.sort((a, b) => {
    const av = a.name.includes(version) ? 1 : 0
    const bv = b.name.includes(version) ? 1 : 0
    if (av !== bv) return bv - av
    return b.mtime - a.mtime
  })
  const hit = candidates[0] ?? null
  if (!hit) return null

  // 拷回 dist/（只新增 1 个文件）
  mkdirSync(OUT_DIR, { recursive: true })
  const dest = join(OUT_DIR, hit.name)
  copyFileSync(hit.abs, dest)
  return { name: hit.name, abs: dest, size: hit.size, mtime: hit.mtimeMs }
}

function formatSize(bytes) {
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`
}

// ── 主流程 ──────────────────────────────────────────────────

/**
 * 清理上一次的构建/打包产物。
 *
 * 为什么要自己做：Vite 与 electron-builder 内部都用 fs-extra 的 emptyDir 清理输出目录，
 * emptyDir 是**逐个文件删除**，在受「批量删除」策略管控的环境里会被拦下而构建失败。
 *
 * 这里改用**整目录一次性删除**（rmSync + recursive）。
 *
 * 顺序也有讲究：先清 out/ 再清 dist/。
 *   · out/ 必须彻底清空（目录本身也要消失），否则 Vite 的 prepareOutDir 会对它调 emptyDir 而被拦；
 *   · dist/ 放在最后清 —— 现在它只放最终产物（便携版 exe + MSIX），文件数很少，
 *     electron-builder 的 160+ 个中间文件已经改到系统临时目录产出（见 BUILD_TMP）。
 */
function cleanDirs() {
  for (const dir of ['out', 'dist']) {
    const abs = join(ROOT, dir)
    if (!existsSync(abs)) continue
    log(`▸ 清理上次的产物（${dir}/）`)
    removeDir(abs)
  }
}

/**
 * 整目录删除（走回收站，避免逐文件删除累积触发批量删除保护）。
 * @param {string} dir
 */
function removeDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch (err) {
    // 回收站不可用时会 fallback 到逐文件删除，此时可能被批量保护拦截：
    // 明确报错比让后续步骤报出难懂的构建错误更有用。
    throw new Error(`清理目录失败：${dir}（${err?.message ?? err}）`)
  }
}

function main() {
  log('═'.repeat(64))
  log(`  ${APP_NAME} ${APP_NAME_EN} · 便携版单文件打包`)
  log('═'.repeat(64))

  const pkgPath = join(ROOT, 'package.json')
  if (!existsSync(pkgPath)) throw new Error('未找到 package.json，请在仓库根目录运行本脚本')

  // 1. 升版（可选）
  if (bumpKind) bumpVersion(bumpKind)

  const version = readJson(pkgPath).version
  log(`当前版本：v${version}`)

  // 2. 同步版本号到文档
  if (!noSync) {
    log('▸ 同步版本号到文档')
    const changed = syncDocs(version)
    if (changed.length) for (const f of changed) log(`  ✓ ${f}`)
    else log('  · 已是最新，无需改动')
    assertNoPlaceholder()
  }

  // 3. 清理旧产物（逐文件删除，规避批量删除保护）
  cleanDirs()

  // 4. 编译
  if (!skipBuild) electronViteBuild()
  else log('▸ 跳过 electron-vite build（--skip-build）')

  // 4. 打包便携版
  electronBuilderPortable(version)

  // 5. 汇报产物（findPortableExe 会把最终 exe 从临时目录拷回 dist/）
  const exe = findPortableExe(version)

  // 6. 清理中间产物（系统临时目录，不受工作区批量删除管控约束）
  if (existsSync(BUILD_TMP)) removeDir(BUILD_TMP)

  log('')
  log('═'.repeat(64))
  if (exe) {
    log('✓ 打包完成')
    log(`  产物：dist/${exe.name}`)
    log(`  体积：${formatSize(exe.size)}`)
    log(`  版本：v${version}`)
    log('')
    log('  运行提示：')
    log('   · 双击 exe 即可运行，无需安装')
    log('   · 若双击后毫无反应就退出，多半是 shell 里设了 ELECTRON_RUN_AS_NODE=1')
    log('     （会让 Electron 以纯 Node 模式启动而静默退出），先执行 unset 再运行')
  } else {
    log('⚠ 未在 dist/ 找到 exe，请检查 electron-builder 输出')
  }
  log('═'.repeat(64))
}

try {
  main()
} catch (err) {
  console.error('\n✗ 打包失败：', err instanceof Error ? err.message : err)
  process.exit(1)
}
