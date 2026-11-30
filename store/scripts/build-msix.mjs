// MSIX 打包脚本：把 Electron 产物打��成可提交 Microsoft Store 的 .msix 包。
//
// 为什么不直接用 electron-builder 的 appx 目标：
//   appx 目标需要联网下载 winCodeSign / windows-kits-bundle 工具包（GitHub，国内极慢且常失败）。
//   本脚本改为直接调用本机已安装的 Windows SDK 里的 makeappx.exe / signtool.exe，
//   全程离线可跑，工具路径可用环境变量覆盖。
//
// 前置条件：
//   1. 已执行过 electron-vite build + electron-builder（产出 dist/win-unpacked）
//      —— 或直接用本脚本的 --build 参数自动完成。
//   2. Windows SDK 已安装（含 makeappx.exe / signtool.exe）。
//      路径可用 MSIX_SDK_PATH 环境变量指定，否则自动探测常见安装位置。
//   3. store/store.config.json 已填写正确的 identityName / publisher。
//
// 用法：
//   node store/scripts/build-msix.mjs               # 用现有 dist/win-unpacked 打包
//   node store/scripts/build-msix.mjs --build       # 先构建再打包
//   node store/scripts/build-msix.mjs --sign        # 打包后签名（需配置证书环境变量）
//   node store/scripts/build-msix.mjs --publish     # 打包并签名，且发布者取自 store.config.json
//
// 签名环境变量（--sign 时需要）：
//   MSIX_CERT_FILE     .pfx 证书文件路径
//   MSIX_CERT_PASSWORD 证书密码（建议用带时间限制的临时密码变量）
//   MSIX_CERT_SHA1     证书 SHA1 指纹（可选，用于指定证书）

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'fs'
import { execFileSync } from 'child_process'
import { dirname, join, resolve, relative, basename, sep } from 'path'
import { fileURLToPath } from 'url'
import { findLocalElectronDist, findWindowsSdkPath, BUILDER_BINARIES_MIRROR } from './toolchain.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const STORE_DIR = join(ROOT, 'store')
const OUT_DIR = join(ROOT, 'dist', 'msix')
const STAGE_DIR = join(ROOT, 'dist', 'msix-stage')

const argv = new Set(process.argv.slice(2))
const DO_BUILD = argv.has('--build')
const DO_SIGN = argv.has('--sign') || argv.has('--publish')

function log(msg) {
  console.log(msg)
}
function fail(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}

/** 递归收集目录下的所有文件（返回绝对路径） */
function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    const st = statSync(abs)
    if (st.isDirectory()) out.push(...walk(abs))
    else out.push(abs)
  }
  return out
}

/** 定位 Windows SDK 的工具目录（含 makeappx.exe） */
function findSdkPath() {
  const path = findWindowsSdkPath(process.env.MSIX_SDK_PATH)
  if (!path) {
    fail(
      '未找到 Windows SDK 的 makeappx.exe。\n' +
      '  请安装「适用于 Visual Studio 的 Windows SDK」，或用 MSIX_SDK_PATH 指定 SDK 的 bin\\<版本>\\x64 目录。'
    )
  }
  return path
}

/** 把 0.3.0 形式的版本号转成 MSIX 要求的四段式 0.3.0.0 */
function toMsixVersion(v) {
  const parts = String(v).split('.').map((n) => parseInt(n, 10) || 0)
  while (parts.length < 4) parts.push(0)
  return parts.slice(0, 4).join('.')
}

/** 按能力名生成对应的 XML 声明 */
function buildCapabilities(names) {
  const lines = []
  for (const name of names) {
    if (name === 'runFullTrust') {
      lines.push('  <rescap:Capability Name="runFullTrust" />')
    } else if (name === 'broadFileSystemAccess') {
      lines.push('  <rescap:Capability Name="broadFileSystemAccess" />')
    } else if (
      ['internetClient', 'internetClientServer', 'privateNetworkClientServer'].includes(name)
    ) {
      lines.push(`  <Capability Name="${name}" />`)
    } else {
      fail(`store.config.json 中出现了未知的能力名：${name}`)
    }
  }
  return lines.join('\n')
}

function loadConfig() {
  const cfgPath = join(STORE_DIR, 'store.config.json')
  if (!existsSync(cfgPath)) fail(`缺少配置文件：${cfgPath}`)
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))

  if (!cfg.identityName || !cfg.publisher) {
    fail('store.config.json 必须填写 identityName 与 publisher')
  }
  if (!/^[A-Za-z0-9.-]{3,50}$/.test(cfg.identityName)) {
    fail(`identityName 非法（只允许字母数字、点号、连字符，3~50 位）：${cfg.identityName}`)
  }
  if (!/^CN=/.test(cfg.publisher)) {
    fail(`publisher 必须是证书主题形式，如 CN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx：${cfg.publisher}`)
  }
  return cfg
}

function buildElectronApp() {
  log('▸ 构建 Electron 产物（electron-vite build + electron-builder --dir）')
  // 直接调用 node + 本地 CLI 入口：Windows 上 npx 是 .cmd 批处理，
  // execFileSync 无法直接 spawn（ENOENT）。
  const nodeBin = process.execPath
  execFileSync(nodeBin, [join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], {
    cwd: ROOT,
    stdio: 'inherit'
  })

  // 只产出免打包目录（--dir），不生成 NSIS / portable 安装包
  const args = [
    join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    '--win',
    '--dir',
    '--config.directories.output=dist/msix-build'
  ]

  // 复用本机已有的 Electron 二进制，避免从 GitHub 下载 151MB 超时
  const localDist = findLocalElectronDist(ROOT)
  if (localDist) {
    args.push(`-c.electronDist=${localDist}`)
    log(`  · 复用本地 Electron：${relative(ROOT, localDist)}`)
  }

  const env = {
    ...process.env,
    ELECTRON_BUILDER_BINARIES_MIRROR: BUILDER_BINARIES_MIRROR
  }
  execFileSync(nodeBin, args, { cwd: ROOT, stdio: 'inherit', env })
}

function main() {
  const cfg = loadConfig()
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

  if (DO_BUILD) buildElectronApp()

  // 产物目录：优先使用本次构建的 msix-build，其次回落到已存在的 win-unpacked
  const candidates = [
    join(ROOT, 'dist', 'msix-build', 'win-unpacked'),
    join(ROOT, 'dist', 'win-unpacked')
  ]
  const appDir = candidates.find((d) => existsSync(d) && existsSync(join(d, 'resources')))
  if (!appDir) {
    fail(
      `找不到 Electron 产物目录。已尝试：\n  ${candidates.join('\n  ')}\n` +
      '  请先执行 node store/scripts/build-msix.mjs --build'
    )
  }
  log(`▸ 应用产物目录：${relative(ROOT, appDir)}`)

  const exeName = cfg.executable || '云枢.exe'
  const exePath = join(appDir, exeName)
  if (!existsSync(exePath)) {
    fail(`产物目录中找不到入口可执行文件：${exeName}`)
  }

  const sdkPath = findSdkPath()
  log(`▸ Windows SDK 工具：${sdkPath}`)

  const assetsDir = join(STORE_DIR, 'assets')
  if (!existsSync(join(assetsDir, 'StoreLogo.png'))) {
    fail(
      `缺少商店图标资产。请先执行：node store/scripts/generate-assets.mjs\n` +
      `  （资产目录：${assetsDir}）`
    )
  }

  // ---------- 1. 生成清单 ----------
  const manifestTpl = readFileSync(join(STORE_DIR, 'manifest', 'AppxManifest.xml'), 'utf8')
  const version = toMsixVersion(pkg.version)
  const macros = {
    identityName: cfg.identityName,
    publisher: cfg.publisher,
    publisherDisplayName: cfg.publisherDisplayName || 'qiaoyukeji',
    version,
    applicationId: cfg.applicationId || cfg.identityName,
    displayName: cfg.displayName || pkg.description,
    description: cfg.description || pkg.description,
    backgroundColor: cfg.backgroundColor || '#4B6EA9',
    arch: 'x64',
    minVersion: cfg.minVersion || '10.0.17763.0',
    maxVersionTested: cfg.maxVersionTested || '10.0.19045.0',
    capabilities: buildCapabilities(cfg.capabilities || ['internetClient', 'runFullTrust'])
  }
  let manifest = manifestTpl.replace(/\$\{([a-zA-Z0-9]+)\}/g, (m, key) => {
    if (!(key in macros)) fail(`清单模板中存在未定义的宏：${m}`)
    return macros[key]
  })

  // ---------- 2. 准备打包暂存目录 ----------
  if (existsSync(STAGE_DIR)) rmSync(STAGE_DIR, { recursive: true, force: true })
  mkdirSync(join(STAGE_DIR, 'app'), { recursive: true })
  mkdirSync(join(STAGE_DIR, 'assets'), { recursive: true })

  // 应用文件全部放进 app/ 子目录（与 electron-builder appx 目标的布局一致）
  log('▸ 拷贝应用文件到暂存目录 app/')
  const keepLocales = new Set(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak'])
  let prunedLocales = 0
  for (const file of walk(appDir)) {
    const rel = relative(appDir, file)
    // Electron 自带 55 个语言包共约 49MB，商店包只需中英文，
    // 多余语言包对用户无意义却显著增大上传体积。
    if (rel.startsWith(`locales${sep}`) && !keepLocales.has(basename(rel))) {
      prunedLocales++
      continue
    }
    const dest = join(STAGE_DIR, 'app', rel)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, readFileSync(file))
  }
  if (prunedLocales) log(`  · 已裁剪 {prunedLocales} 个多余语言包（仅保留中英文）`)

  // 商店图标资产
  for (const name of readdirSync(assetsDir)) {
    if (!name.toLowerCase().endsWith('.png')) continue
    writeFileSync(join(STAGE_DIR, 'assets', name), readFileSync(join(assetsDir, name)))
  }

  writeFileSync(join(STAGE_DIR, 'AppxManifest.xml'), manifest, 'utf8')
  log('▸ 已生成 AppxManifest.xml')

  // ---------- 3. makeappx 打包 ----------
  mkdirSync(OUT_DIR, { recursive: true })
  // 文件名不含空格：makeappx 与合作伙伴中心上传对空格路径兼容性不佳
  const msixName = `${cfg.displayName || pkg.name}-${version}.msix`.replace(/[\\/:*?"<>|\s]/g, '_')
  const msixPath = join(OUT_DIR, msixName)

  log(`▸ 调用 makeappx 打包 → ${relative(ROOT, msixPath)}`)
  try {
    execFileSync(
      join(sdkPath, 'makeappx.exe'),
      ['pack', '/d', STAGE_DIR, '/p', msixPath, '/o', '/l'],
      { stdio: 'inherit' }
    )
  } catch (e) {
    fail(`makeappx 打包失败：${e.message}`)
  }

  // ---------- 4. 签名（可选） ----------
  if (DO_SIGN) {
    const certFile = process.env.MSIX_CERT_FILE
    const certPassword = process.env.MSIX_CERT_PASSWORD
    if (!certFile || !certPassword) {
      fail('--sign 需要设置 MSIX_CERT_FILE 与 MSIX_CERT_PASSWORD 环境变量')
    }
    if (!existsSync(certFile)) fail(`证书文件不存在：${certFile}`)

    const signArgs = ['sign', '/fd', 'SHA256', '/td', 'SHA256', '/f', certFile, '/p', certPassword]
    if (process.env.MSIX_CERT_SHA1) signArgs.push('/sha1', process.env.MSIX_CERT_SHA1)
    signArgs.push(msixPath)

    log('▸ 调用 signtool 签名')
    try {
      execFileSync(join(sdkPath, 'signtool.exe'), signArgs, { stdio: 'inherit' })
    } catch (e) {
      fail(`签名失败：${e.message}`)
    }
  } else {
    log('▸ 未签名（提交 Store 时由微软统一签名；本地安装测试需用 --sign）')
  }

  // ---------- 5. 校验 ----------
  // makeappx pack 默认就会做清单 schema 与文件完整性校验
  // （/nv 才是跳过校验），所以打包成功即说明包结构合法。
  // 这里再解包回来读一遍清单，确认关键字段与资产都落到位。
  log('▸ 校验包结构')
  const verifyDir = join(OUT_DIR, '.verify')
  try {
    if (existsSync(verifyDir)) rmSync(verifyDir, { recursive: true, force: true })
    mkdirSync(verifyDir, { recursive: true })
    execFileSync(join(sdkPath, 'makeappx.exe'), ['unpack', '/p', msixPath, '/d', verifyDir], {
      stdio: 'ignore'
    })
    const manifestXml = readFileSync(join(verifyDir, 'AppxManifest.xml'), 'utf8')
    const checks = [
      ['Identity Name', macros.identityName],
      ['Publisher', macros.publisher],
      ['Version', version],
      ['DisplayName', macros.displayName]
    ]
    for (const [label, expected] of checks) {
      if (!manifestXml.includes(expected)) {
        fail(`校验失败：清单中的 ${label} 与预期不符（预期包含 ${expected}）`)
      }
    }
    const assetCount = readdirSync(join(verifyDir, 'assets')).filter((f) => f.endsWith('.png')).length
    log(`  ✓ 清单字段校验通过（${checks.length} 项）`)
    log(`  ✓ 商店图标资产 ${assetCount} 个`)
    rmSync(verifyDir, { recursive: true, force: true })
  } catch (e) {
    if (existsSync(verifyDir)) rmSync(verifyDir, { recursive: true, force: true })
    fail(`包校验失败：${e.message}`)
  }

  const size = statSync(msixPath).size
  log('')
  log('════════════════════════════════════════')
  log(`✓ MSIX 打包完成：${relative(ROOT, msixPath)}`)
  log(`  版本：${version}（来自 package.json ${pkg.version}）`)
  log(`  体积：${(size / 1024 / 1024).toFixed(1)} MB`)
  log(`  签名：${DO_SIGN ? '已签名' : '未签名'}`)
  log('')
  if (!DO_SIGN) {
    log('  下一步：')
    log('    1. 在合作伙伴中心预留包身份，把 identityName / publisher 填入 store/store.config.json')
    log('    2. 本地安装测试：node store/scripts/build-msix.mjs --sign（需配置证书环境变量）')
    log('    3. 上传 .msix 并填写商店页面信息（见 store/listing/ 与 store/docs/）')
  }
  log('════════════════════════════════════════')
}

main()
