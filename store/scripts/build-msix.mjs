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
//   node store/scripts/build-msix.mjs --selfsign    # 自动生成自签证书并签名（仅供本地安装测试）
//   node store/scripts/build-msix.mjs --allow-placeholder
//                                                    # 允许使用占位包身份（仅供本地调试，产物不可提交）
//
// 签名环境变量（--sign 时需要）：
//   MSIX_CERT_FILE     .pfx 证书文件路径
//   MSIX_CERT_PASSWORD 证书密码（建议用带时间限制的临时密码变量）
//   MSIX_CERT_SHA1     证书 SHA1 指纹（可选，用于指定证书）
//
// 提交 Microsoft Store 时不需要自备 CA 信任证书：商店在认证通过后会用自己的证书重签；
// 但未签名的包在本机装不上，本地安装验证需用 --sign 或 --selfsign。

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'fs'
import { execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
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
const DO_SELFSIGN = argv.has('--selfsign')
/** 允许占位包身份（仅本地调试；产物不可提交商店） */
const ALLOW_PLACEHOLDER = argv.has('--allow-placeholder')

/**
 * 应用实际提供本地化的语言。
 * 清单 <Resources> 与商店 listing 的语言列表都只能取自这里 ——
 * 声明了却没本地化的语言属于「元数据与实际不符」（微软商店策略 10.1.1）。
 */
const SHIPPED_UI_LANGUAGES = ['zh-CN']

/** 微软商店策略 10.1.3：搜索词上限 7 个唯一术语 */
const MAX_KEYWORDS = 7

/** 最低系统版本下限（Chromium 156 要求 Windows 10 19045+） */
const MIN_SUPPORTED_BUILD = 19045

/** 占位发布者 GUID（全零），合作伙伴中心不会分配这种值 */
const PLACEHOLDER_PUBLISHER_GUID = '00000000-0000-0000-0000-000000000000'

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

/**
 * 定位产物目录顶层的入口可执行文件。
 *
 * electron-builder 的 --dir 产物在 win-unpacked/ 根下放一个 exe（名字取自 productName，
 * 当前是「云枢.exe」）。这里取顶层 .exe（排除子目录里的工具），并在有多个时取最大的那个
 * —— 主程序 exe 体积远大于任何辅助可执行文件。
 */
function findEntryExe(appDir) {
  const candidates = readdirSync(appDir)
    .filter((name) => name.toLowerCase().endsWith('.exe'))
    .map((name) => join(appDir, name))
    .filter((p) => statSync(p).isFile())
  if (!candidates.length) return null
  candidates.sort((a, b) => statSync(b).size - statSync(a).size)
  return candidates[0]
}

/**
 * 自签签名：生成临时自签证书并对 msix 签名，用于**本机安装验证**。
 *
 * 为什么需要：
 *   · 未签名的 MSIX 在 Windows 上装不上（系统要求包有有效签名）；
 *   · 提交 Microsoft Store 不需要自备 CA 信任证书 —— 商店认证通过后会用自己的证书重签。
 *
 * 关键约束：证书主题必须与清单 <Identity Publisher="..."> **完全一致**，
 * 否则 Windows 会判定包签名与包身份不匹配而拒绝安装。
 * 因此这里直接用 store.config.json 的 publisher 作为证书主题。
 *
 * 信任处理：把证书导入「当前用户」的受信任根（无需管理员权限）。
 * 调试完可用 `certutil -user -delstore Root <指纹>` 移除。
 */
function signSelf(sdkPath, msixPath, publisher) {
  log('▸ 生成自签证书并签名（仅供本机安装测试，产物不可提交商店）')
  const pfxPath = join(OUT_DIR, '.selfsign.pfx')
  const cerPath = join(OUT_DIR, '.selfsign.cer')
  const psPath = join(OUT_DIR, '.selfsign.ps1')
  const thumbPath = join(OUT_DIR, '.selfsign.thumb')
  const pwd = randomBytes(12).toString('hex')

  const ps = [
    '$ErrorActionPreference = "Stop"',
    '$cert = New-SelfSignedCertificate -Type Custom -Subject $env:MSIX_SELF_SIGN_SUBJECT ' +
      '-KeyUsage DigitalSignature -KeyExportPolicy Exportable ' +
      '-TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3") -CertStoreLocation Cert:\\CurrentUser\\My',
    '$sec = ConvertTo-SecureString -String $env:MSIX_SELF_SIGN_PWD -Force -AsPlainText',
    'Export-PfxCertificate -Cert $cert -FilePath $env:MSIX_SELF_SIGN_PFX -Password $sec | Out-Null',
    'Export-Certificate -Cert $cert -FilePath $env:MSIX_SELF_SIGN_CER | Out-Null',
    'Set-Content -Path $env:MSIX_SELF_SIGN_THUMB -Value $cert.Thumbprint -Encoding ascii',
    // 导出完成后移除「我的」证书库中的私钥副本，仅保留导出的 pfx 文件
    'Remove-Item -Path ("Cert:\\CurrentUser\\My\\" + $cert.Thumbprint) -Force'
  ].join('; ')

  try {
    writeFileSync(psPath, ps, 'utf8')
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          MSIX_SELF_SIGN_SUBJECT: publisher,
          MSIX_SELF_SIGN_PFX: pfxPath,
          MSIX_SELF_SIGN_CER: cerPath,
          MSIX_SELF_SIGN_PWD: pwd,
          MSIX_SELF_SIGN_THUMB: thumbPath
        }
      }
    )
    if (!existsSync(pfxPath)) fail('自签证书生成失败（未产出 pfx）')

    // 把证书加入受信任根：MSIX 侧载由 AppX 部署服务（机器上下文）校验签名链，
    // 因此必须放进「本地计算机 → 受信任的根证书颁发机构」，否则报 0x800B0109。
    // 该操作需要管理员权限；非管理员时退回到「当前用户」根，并如实提示安装限制。
    const trusted = addToTrustedRoot(cerPath)

    log('▸ 调用 signtool 签名')
    execFileSync(
      join(sdkPath, 'signtool.exe'),
      ['sign', '/fd', 'SHA256', '/td', 'SHA256', '/f', pfxPath, '/p', pwd, msixPath],
      { stdio: 'inherit' }
    )

    const thumb = existsSync(thumbPath) ? readFileSync(thumbPath, 'utf8').trim() : ''
    if (thumb) {
      log(`  ✓ 自签证书已导入「${trusted.where} → 受信任的根证书颁发机构」`)
      log(`    调试完成后可移除：certutil ${trusted.args} -delstore Root ${thumb}`)
    }
    if (trusted.where === '当前用户') {
      log('')
      log('  ⚠ 当前进程不是管理员，证书只进了「当前用户」根证书库。')
      log('    MSIX 侧载由系统部署服务校验签名链，需要证书在「本地计算机」根证书库中：')
      log('      1) 用管理员 PowerShell 执行：certutil -f -addstore Root <导出的 .cer>')
      log('      2) 或重新以管理员身份运行本脚本的 --selfsign')
      log('    （提交 Microsoft Store 不受此限制：商店会用微软自己的证书重签。）')
    }
  } catch (e) {
    fail(`自签签名失败：${e.message}`)
  } finally {
    for (const p of [psPath, pfxPath, cerPath, thumbPath]) {
      if (existsSync(p)) rmSync(p, { force: true })
    }
  }
}

/**
 * 把证书加入受信任根证书库。
 *
 * MSIX 侧载由 AppX 部署服务（以机器上下文运行）校验包的签名链，
 * 证书必须在「本地计算机 → 受信任的根证书颁发机构」中，否则安装报 0x800B0109。
 * 写本机证书库需要管理员权限；非管理员时退回到「当前用户」库并如实告知限制。
 *
 * certutil 的 -f 参数用于抑制「即将安装根证书」的安全确认弹窗（否则非交互脚本会卡住）。
 */
function addToTrustedRoot(cerPath) {
  const attempts = [
    { where: '本地计算机', args: [] },
    { where: '当前用户', args: ['-user'] }
  ]
  for (const a of attempts) {
    try {
      execFileSync('certutil.exe', [...a.args, '-f', '-addstore', 'Root', cerPath], { stdio: 'ignore' })
      return { where: a.where, args: a.args.join(' ') }
    } catch {
      // 权限不足或证书库不可写，换下一个尝试
    }
  }
  fail(
    '无法把自签证书加入受信任根证书库。\n' +
      '  请用管理员 PowerShell 手动执行：certutil -f -addstore Root <.cer 路径>'
  )
}

/** 定位 Windows SDK 的工具目录（含 makeappx.exe） */function findSdkPath() {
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

/**
 * 读取并强校验 store.config.json。
 *
 * 这些校验对应微软商店的硬性条款，写在这里是为了「打包前就拦下来」，
 * 而不是等合作伙伴中心驳回再返工：
 *   · 包身份必须是合作伙伴中心预留的真实值（占位值上传必被拒）
 *   · 隐私政策 URL 必填（策略 10.5.1：Win32/桌面桥接类应用始终需要）
 *   · 搜索词 ≤ 7 个（策略 10.1.3）
 *   · 声明语言必须是应用真正本地化过的语言（策略 10.1.1）
 *   · 最低系统版本不得低于 Chromium 156 的实际要求（策略 10.4.1）
 */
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

  // 发布者须为合作伙伴中心分配的 GUID 形式证书主题
  const pubMatch = /^CN=([0-9a-fA-F-]{36})$/.exec(String(cfg.publisher))
  if (!pubMatch || !/^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(pubMatch[1])) {
    fail(
      `publisher 必须是合作伙伴中心分配的证书主题，形如 CN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx：${cfg.publisher}`
    )
  }
  if (pubMatch[1].toLowerCase() === PLACEHOLDER_PUBLISHER_GUID) {
    const hint =
      '当前仍是占位发布者值。上传时合作伙伴中心会因包身份不匹配而驳回。\n' +
      '  处理方式：在合作伙伴中心预留包身份后，把「发布者」字段的 CN=<GUID> 原样填回本文件。'
    if (!ALLOW_PLACEHOLDER) fail(`${hint}\n  （仅本地调试可加 --allow-placeholder）`)
    log(`⚠ 使用占位包身份，产物不可提交商店：${hint.split('\n')[0]}`)
  }

  // 入口可执行文件名必须是 ASCII
  const exeName = cfg.executable || ''
  if (!/^[A-Za-z0-9._-]+\.exe$/.test(exeName)) {
    fail(`executable 必须是 ASCII 文件名（如 CloudNexus.exe），当前为：${exeName}`)
  }

  // 语言：只能声明真正本地化过的语言
  const languages = Array.isArray(cfg.languages) ? cfg.languages : []
  if (!languages.length) fail('languages 不能为空')
  for (const lang of languages) {
    if (!SHIPPED_UI_LANGUAGES.includes(lang)) {
      fail(
        `languages 声明了未本地化的语言「${lang}」。\n` +
          `  应用当前仅提供：${SHIPPED_UI_LANGUAGES.join('、')}。\n` +
          '  声明未本地化的语言属于「元数据与实际不符」（微软商店策略 10.1.1），审核会被驳回。'
      )
    }
  }

  // 最低系统版本
  const minMatch = /^10\.0\.(\d{5})\.\d+$/.exec(String(cfg.minVersion || ''))
  if (!minMatch) fail(`minVersion 格式应为 10.0.<build>.<revision>：${cfg.minVersion}`)
  if (Number(minMatch[1]) < MIN_SUPPORTED_BUILD) {
    fail(
      `minVersion（${cfg.minVersion}）低于 Chromium 156 的实际要求（Windows 10 19045+）。\n` +
        '  声明低于实际支持的系统版本会在不支持的设备上启动失败，违反微软商店策略 10.4.1。'
    )
  }
  const maxMatch = /^10\.0\.(\d{5})\.\d+$/.exec(String(cfg.maxVersionTested || ''))
  if (!maxMatch) fail(`maxVersionTested 格式应为 10.0.<build>.<revision>：${cfg.maxVersionTested}`)
  if (Number(maxMatch[1]) < Number(minMatch[1])) {
    fail('maxVersionTested 不得低于 minVersion')
  }

  // 商店列表字段
  const listing = cfg.storeListing || {}
  const keywords = Array.isArray(listing.keywords) ? listing.keywords : []
  if (!keywords.length) fail('storeListing.keywords 不能为空')
  if (keywords.length > MAX_KEYWORDS) {
    fail(
      `storeListing.keywords 有 ${keywords.length} 个，超出微软商店策略 10.1.3 的上限 ${MAX_KEYWORDS} 个。\n` +
        `  当前：${keywords.join('、')}`
    )
  }
  const uniq = new Set(keywords.map((k) => String(k).trim().toLowerCase()))
  if (uniq.size !== keywords.length) fail('storeListing.keywords 存在重复项')

  const privacy = String(listing.privacyPolicyUrl || '')
  if (!privacy) {
    fail(
      'storeListing.privacyPolicyUrl 不能为空。\n' +
        '  微软商店策略 10.5.1：Win32 / 桌面桥接 / 打包桌面应用**始终**需要提供可公开访问的隐私政策地址，\n' +
        '  即使应用不收集任何个人信息。请填写仓库中 PRIVACY.md 的公开访问地址。'
    )
  }
  if (!/^https:\/\//.test(privacy)) {
    fail(`storeListing.privacyPolicyUrl 必须是 https 地址：${privacy}`)
  }
  const support = String(listing.supportUrl || '')
  if (!/^https:\/\//.test(support)) {
    fail(`storeListing.supportUrl 必须是 https 地址：${support}`)
  }

  return cfg
}

/** 按声明语言生成 <Resource Language="..."/> 列表 */
function buildResources(languages) {
  return languages.map((lang) => `    <Resource Language="${lang}" />`).join('\n')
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

  // 入口可执行文件：产物目录里的真实文件名由 electron-builder 的 productName 决定
  // （当前为「云枢.exe」），而包内入口名必须是 ASCII（cfg.executable）。
  // 因此这里先定位产物中的真实 exe，打包时再改名写入 app/ 目录。
  const sourceExe = findEntryExe(appDir)
  if (!sourceExe) {
    fail(`产物目录中找不到入口可执行文件：${relative(ROOT, appDir)}/*.exe`)
  }
  const targetExe = cfg.executable || 'CloudNexus.exe'
  if (sourceExe !== targetExe) {
    log(`  · 入口可执行文件：${basename(sourceExe)} → ${targetExe}（包内统一用 ASCII 名）`)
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
    minVersion: cfg.minVersion || '10.0.19045.0',
    maxVersionTested: cfg.maxVersionTested || '10.0.26100.0',
    capabilities: buildCapabilities(cfg.capabilities || ['internetClient', 'runFullTrust']),
    resources: buildResources(cfg.languages || ['zh-CN']),
    executable: targetExe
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
    // 入口 exe 在包内统一用 ASCII 名（清单 Executable 指向它）
    const destRel = file === sourceExe ? targetExe : rel
    const dest = join(STAGE_DIR, 'app', destRel)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, readFileSync(file))
  }
  if (prunedLocales) log(`  · 已裁剪 ${prunedLocales} 个多余语言包（仅保留中英文）`)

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
  if (DO_SELFSIGN) {
    signSelf(sdkPath, msixPath, cfg.publisher)
  } else if (DO_SIGN) {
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
    log('▸ 未签名（提交 Store 时由微软统一签名；本地安装测试需用 --sign 或 --selfsign）')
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
      ['DisplayName', macros.displayName],
      ['Executable', `app\\${macros.executable}`],
      ['TargetDeviceFamily MinVersion', `MinVersion="${macros.minVersion}"`]
    ]
    for (const [label, expected] of checks) {
      if (!manifestXml.includes(expected)) {
        fail(`校验失败：清单中的 ${label} 与预期不符（预期包含 ${expected}）`)
      }
    }
    // 入口 exe 必须真实存在于包内（清单指向的路径不能空）
    if (!existsSync(join(verifyDir, 'app', macros.executable))) {
      fail(`校验失败：包内找不到入口可执行文件 app\\${macros.executable}`)
    }
    // 声明的语言必须与应用实际提供的语言一致
    for (const lang of cfg.languages || []) {
      if (!manifestXml.includes(`<Resource Language="${lang}" />`)) {
        fail(`校验失败：清单缺少语言资源声明 ${lang}`)
      }
    }
    const assetCount = readdirSync(join(verifyDir, 'assets')).filter((f) => f.endsWith('.png')).length
    log(`  ✓ 清单字段校验通过（${checks.length} 项）`)
    log(`  ✓ 入口可执行文件 app\\${macros.executable}`)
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
  log(`  签名：${DO_SELFSIGN ? '已签名（自签，仅供本地测试）' : DO_SIGN ? '已签名' : '未签名'}`)
  log(`  包身份：${cfg.identityName} / ${cfg.publisher}`)
  log('')
  if (cfg.publisher.toLowerCase().includes(PLACEHOLDER_PUBLISHER_GUID)) {
    log('  ⚠ 当前使用占位包身份，本产物**不可提交商店**。')
    log('    请在合作伙伴中心预留包身份后，把真实 CN=<GUID> 填回 store/store.config.json 再重新打包。')
    log('')
  }
  log('  下一步：')
  log('    1. 在合作伙伴中心预留包身份，把 identityName / publisher 填入 store/store.config.json')
  log('    2. 本地安装测试（需管理员）：node store/scripts/build-msix.mjs --selfsign（自动生成自签证书）')
  log('    3. 上传 .msix 并填写商店页面信息（见 store/listing/ 与 store/docs/）')
  log('    4. 在「认证说明 / certification notes」填入 store/listing/审核说明.md 的内容')
  log('════════════════════════════════════════')
}

main()
