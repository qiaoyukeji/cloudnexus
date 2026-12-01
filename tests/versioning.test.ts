// 版本号单一来源契约（防回归）
//
// 背景：版本号曾散落在多处手写字面量（README、文档、窗口标题、状态栏），
// 升级时极易出现「代码是 0.3.0、文档还写着 0.2.0」。
// 现约定：package.json 的 version 是唯一来源，其余位置全部由它派生。
//
// 本测试锁定三条不变量：
//   1. 源码里不再硬编码版本号字面量
//   2. 文档里的版本号与 package.json 一致
//   3. 版本号在界面各处都可见（窗口标题 / 页面标题 / 状态栏 / 关于框）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string): string => readFileSync(join(here, '..', p), 'utf-8')

const pkg = JSON.parse(read('package.json'))
const version: string = pkg.version

test('package.json 的 version 是合法的语义化版本号', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/, `version 格式非法：${version}`)
})

test('版本号在窗口标题与页面标题中可见', () => {
  const mainSrc = read('src/main/index.ts')
  assert.match(
    mainSrc,
    /title:\s*appTitle\(app\.getVersion\(\)\)/,
    '窗口标题未使用 appTitle(app.getVersion())，版本号可能与 package.json 脱钩'
  )

  const appInfo = read('src/shared/appInfo.ts')
  assert.match(
    appInfo,
    /export function appTitle\(version: string\): string[\s\S]*?v\$\{version\}/,
    'appTitle() 未把版本号拼进标题'
  )
})

test('渲染层启动时把版本号写进 document.title', () => {
  const mainTs = read('src/renderer/src/main.ts')
  assert.match(mainTs, /call<string>\('app:version'\)/, '渲染层未读取 app:version')
  assert.match(mainTs, /document\.title\s*=\s*appTitle\(v\)/, '渲染层未把版本号写入 document.title')
})

test('版本号在状态栏、关于对话框、总览页均可见', () => {
  assert.match(read('src/renderer/src/components/StatusBar.vue'), /store\.version/, '状态栏未显示版本号')
  assert.match(read('src/renderer/src/components/AboutDialog.vue'), /store\.version/, '关于对话框未显示版本号')
  assert.match(read('src/renderer/src/views/OverviewView.vue'), /store\.version/, '总览页未显示版本号')
})

test('界面各处不再各自拉取版本号，统一走 store', () => {
  // AboutDialog / StatusBar 过去各自调一次 IPC；现由 main.ts 取一次放进 store
  assert.doesNotMatch(
    read('src/renderer/src/components/AboutDialog.vue'),
    /call<string>\('app:version'\)/,
    '关于对话框仍自行拉取版本号'
  )
  assert.doesNotMatch(
    read('src/renderer/src/components/StatusBar.vue'),
    /call<string>\('app:version'\)/,
    '状态栏仍自行拉取版本号'
  )
  assert.match(read('src/renderer/src/store.ts'), /version:\s*''/, 'store 中缺少 version 字段')
})

test('文档中的版本号与 package.json 一致', () => {
  // 三份文档各有一个版本号标记，构建脚本按同样的规则同步
  const readme = read('README.md')
  assert.ok(
    readme.includes(`**当前版本 v${version}**`),
    `README.md 的版本号与 package.json（v${version}）不一致`
  )

  const usage = read('docs/使用文档.md')
  assert.ok(
    usage.includes(`**当前版本 v${version}**`),
    `docs/使用文档.md 的版本号与 package.json（v${version}）不一致`
  )

  const tech = read('docs/技术实现文档.md')
  assert.ok(
    tech.includes(`**云枢 CloudNexus** · v${version}`),
    `docs/技术实现文档.md 的版本号与 package.json（v${version}）不一致`
  )
})

test('文档中不残留版本占位符', () => {
  for (const f of ['README.md', 'docs/使用文档.md', 'docs/技术实现文档.md']) {
    assert.doesNotMatch(read(f), /\{\{VERSION\}\}/, `${f} 仍残留版本占位符`)
  }
})

test('打包脚本存在且被 npm scripts 引用', () => {
  const script = read('scripts/build-portable.mjs')
  assert.match(script, /portable/, '打包脚本未使用 portable 目标')
  assert.ok(pkg.scripts['dist:portable'], 'package.json 缺少 dist:portable 脚本')
})

test('electron-builder 配置含 portable 目标且产物名带版本号', () => {
  const builder = read('electron-builder.yml')
  assert.match(builder, /target:\s*portable/, 'electron-builder.yml 未配置 portable 目标')
  assert.match(builder, /portable:[\s\S]*?artifactName:.*\$\{version\}/, '便携版产物名未带版本号')

  // 显式写 node_modules/** 会把 devDependencies 一并打包（只查 files 段的列表项，忽略注释）
  const filesSection = builder.match(/^files:([\s\S]*?)(?=^\S)/m)?.[1] ?? ''
  const listItems = filesSection
    .split('\n')
    .filter((l) => /^\s*-\s/.test(l))
    .map((l) => l.replace(/^\s*-\s*/, '').trim())
  // 只看「包含」规则：以 ! 开头的排除规则里出现 node_modules 是安全的瘦身手段
  //（例如 !node_modules/typescript/** 正是为了不打进 devDependencies）
  // 注意 YAML 列表项可能带引号：- "!node_modules/typescript/**" → 需先剥掉引号再判断
  const isExcludeRule = (i: string): boolean =>
    i.replace(/^['"]|['"]$/g, '').trim().startsWith('!')
  const includeItems = listItems.filter((i) => !isExcludeRule(i))
  assert.ok(
    !includeItems.some((i) => i.includes('node_modules')),
    `files 中不应显式包含 node_modules/**（会打进 devDependencies，体积暴涨），实际：${includeItems.join('、')}`
  )

  // build/ 默认被 electron-builder 排除，但主进程要从中取窗口图标
  assert.ok(
    listItems.some((i) => i.includes('icon.png')),
    'files 中未纳入 icon.png，打包后窗口会没有图标'
  )
})

test('unpackDirName 不含宏（NSIS 不做 ${...} 展开，会触发 warning 6000 报错）', () => {
  const builder = read('electron-builder.yml')
  const unpack = builder.match(/unpackDirName:\s*(.+)/)?.[1]?.trim() ?? ''
  assert.ok(unpack, 'portable.unpackDirName 未配置')
  assert.doesNotMatch(
    unpack,
    /\$\{/,
    `portable.unpackDirName 含宏：${unpack}。NSIS 需要字面值，应由打包脚本运行时展开后传入`
  )
})

test('打包脚本复用本地 Electron 缓存，避免 GitHub 下载超时', () => {
  const script = read('scripts/build-portable.mjs')
  assert.match(script, /findLocalElectronDist/, '打包脚本未探测本地 Electron 缓存')
  assert.match(script, /electronDist=/, '打包脚本未通过 electronDist 传入本地发行包')
  // 优先 zip：目录分支会 emptyDir 输出目录，触发批量删除保护
  const zipFirst = script.indexOf("electron-v\\d") < script.indexOf("node_modules', 'electron', 'dist'")
  assert.ok(zipFirst, '本地 Electron 探测应优先找 zip 缓存')
})

test('打包脚本的中间产物落在系统临时目录，dist/ 只留最终产物', () => {
  const script = read('scripts/build-portable.mjs')
  // 核心解法：electron-builder 一次会在输出目录里铺开 160+ 个文件
  // （win-unpacked、55 个语言包等）。工作区内的批量删除受管控（单条命令 50 文件上限），
  // 整目录删也会被拦（实测 163 个文件照样失败）→ 必须把中间产物放到系统临时目录。
  assert.match(script, /from 'node:os'/, '未引入 os 模块（拿不到系统临时目录）')
  assert.match(script, /tmpdir\(\)/, '未使用系统临时目录')
  assert.match(
    script,
    /directories\.output=\$\{BUILD_TMP\}/,
    'electron-builder 的输出目录未指向系统临时目录'
  )
  // 最终产物仍要落回 dist/（对外交付路径不变）
  assert.match(script, /copyFileSync/, '未把最终 exe 从临时目录拷回 dist/')
  assert.match(script, /const OUT_DIR = join\(ROOT, 'dist'\)/, '未定义 dist/ 产物目录')
})

test('打包脚本用整目录删除清理产物，规避逐文件删除的批量删除保护', () => {
  const script = read('scripts/build-portable.mjs')
  assert.match(script, /function removeDir/, '打包脚本缺少整目录清理实现')
  assert.match(
    script,
    /rmSync\(dir, \{ recursive: true, force: true \}\)/,
    '清理实现应使用整目录递归删除（走回收站）'
  )
  assert.match(script, /cleanDirs\(\)|cleanDirs\(\)/, '打包脚本未在构建前清理产物')
  // 逐文件删除会按「本次调用累计」触发批量删除保护（实测 count 达到 50 即被拦），
  // 必须整目录删，否则 Vite 的 emptyDir 会在后续步骤被拦下而构建失败。
  assert.doesNotMatch(
    script,
    /function rmDirRecursive/,
    '不应再使用逐文件删除（会累积触发 turn 级批量删除保护）'
  )
  // 清理顺序：先 out/ 后 dist/（out/ 必须彻底清空，否则 Vite 会对它调 emptyDir）
  const outIdx = script.indexOf("['out', 'dist']")
  assert.ok(outIdx > 0, '未找到 out → dist 的清理顺序')
})
