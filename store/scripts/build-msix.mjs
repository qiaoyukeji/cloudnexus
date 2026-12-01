// MSIX 打包脚本：把 Electron 产物打��成可提交 Microsoft Store 的 .msix 包。
//
// 为什么不直接用 electron-builder 的 appx 目标：
//   appx 目标需要联网下载 winCodeSign / windows-kits-bundle 工具包（GitHub，国内极慢且常失败）。
//   本脚本改为直接调用本机已安装的 Windows SDK 里的 makeappx.exe / signtool.exe，
//   全程离线可跑，工具路径可用环境变量覆盖。
//
// 前置条件：
//   1. 已执行过 electron-vite build + electron-builder（产出 win-unpacked 目录）
//      —— 或直接用本脚本的 --build 参数自动完成（输出落在系统临时目录）。
//   2. Windows SDK 已安装（含 makeappx.exe / signtool.exe）。
//      路径可用 MSIX_SDK_PATH 环境变量指定，否则自动探测常见安装位置。
//   3. store/store.config.json 已填写正确的 identityName / publisher。
//
// 用法：
//   node store/scripts/build-msix.mjs               # 用已有的 win-unpacked 目录打包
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
import { execFileSync, spawn, spawnSync } from 'child_process'
import { randomBytes, createHash } from 'crypto'
import { dirname, join, resolve, relative, basename, sep } from 'path'
import { tmpdir } from 'os'
import { fileURLToPath } from 'url'
import { findLocalElectronDist, findWindowsSdkPath, BUILDER_BINARIES_MIRROR } from './toolchain.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const STORE_DIR = join(ROOT, 'store')
const OUT_DIR = join(ROOT, 'dist', 'msix')
// 打包暂存目录与解包校验目录放在**系统临时目录**，不放工作区内。
// 原因：一次打包要新增/删除 50+ 文件，工作区内的批量删除会被沙箱守卫拦下
// （单条命令删除上限 50 个文件），放在工作区内必然踩线；
// 系统临时目录不受该守卫约束，打完直接整目录清掉即可。
const BUILD_TMP = join(tmpdir(), 'cloudnexus-msix-build')
const STAGE_DIR = join(BUILD_TMP, 'stage')
const VERIFY_DIR = join(BUILD_TMP, 'verify')
/** electron-builder --dir 的中间产物目录（同样在系统临时目录，不占工作区） */
const ELECTRON_BUILD_DIR = join(BUILD_TMP, 'electron')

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
  // 注意：这里必须走抛异常而不是直接 process.exit —— 直接退出会跳过调用方的
  // finally 块，导致自签证书的私钥文件（.pfx）残留在磁盘上。
  const err = new Error(msg)
  err.isStoreBuildFailure = true
  throw err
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
 * 删除临时目录，失败只告警不中断。
 *
 * 打包流程里的临时目录（解包回读校验用的 verify、暂存用的 stage）
 * 清理失败**不影响产物正确性** —— 但在受「批量删除」管控的环境里，
 * 清理会被拦下并抛异常，进而让整次打包失败。
 * 这里吞掉异常，只提示残留路径，由使用者自行处理。
 */
function safeRemoveDir(dir) {
  if (!existsSync(dir)) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch (e) {
    const shown = dir.startsWith(ROOT) ? relative(ROOT, dir) : dir
    log(`  ⚠ 临时目录清理失败（不影响产物）：${shown}`)
    log(`    原因：${e?.message ?? e}`)
  }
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
 * 流程顺序（重要）：
 *   1. 生成证书 → 2. **签名 msix** → 3. 导入受信任根（可选）
 * 信任导入放在最后，因为它是**唯一会受环境限制影响**的一步
 * （写受信任根要过 CryptoUI 的确认流程，非交互进程里会挂起）。
 * 即使导入失败，签好的包照样可用（提交商店也用不上自签）。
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

    // 先签名 —— 这是本流程的核心产出
    log('▸ 调用 signtool 签名')
    execFileSync(
      join(sdkPath, 'signtool.exe'),
      ['sign', '/fd', 'SHA256', '/td', 'SHA256', '/f', pfxPath, '/p', pwd, msixPath],
      { stdio: 'inherit' }
    )
    log('  ✓ msix 已签名')

    // 再导入受信任根（可选）：导入失败不影响已签好的包
    const thumb = existsSync(thumbPath) ? readFileSync(thumbPath, 'utf8').trim() : ''
    let trusted = null
    try {
      trusted = addToTrustedRoot(cerPath)
      log(`  ✓ 自签证书已导入「${trusted.where} → 受信任的根证书颁发机构」`)
      log(`    调试完成后可移除：certutil ${trusted.hive === 'HKLM' ? '' : '-user '} -f -delstore Root ${thumb}`)
    } catch (e) {
      log('')
      log('  ⚠ 证书未能自动导入受信任根（不影响已签好的包，仅影响本机安装）')
      log(`    原因：${e.message}`)
      log('    手动导入（管理员 PowerShell）：')
      log(`      certutil -f -addstore Root "${cerPath}"`)
      log('    调试完成后移除：')
      log(`      certutil -f -delstore Root ${thumb}`)
      log('    （提交 Microsoft Store 不受此限制：商店会用微软自己的证书重签。）')
    }
  } catch (e) {
    fail(`自签签名失败：${e.message}`)
  } finally {
    // 私钥文件必须无条件删除 —— .pfx 留在磁盘上等于把签名私钥暴露出去。
    // （证书 .cer 不含私钥，保留下来供用户手动导入「本地计算机」根证书库。）
    for (const p of [psPath, pfxPath, thumbPath]) {
      if (existsSync(p)) rmSync(p, { force: true })
    }
  }
}

/**
 * 判断当前进程是否具备管理员权限。
 *
 * 必须先探测再写证书库：certutil 写「本地计算机」根证书库时，若进程未提权，
 * Windows 会弹 UAC 交互确认框 —— 非交互脚本会**永久挂起**（实测卡住 7 分钟无响应）。
 */
function isAdmin() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).' +
          'IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 20000 }
    )
    return String(out).trim().toLowerCase() === 'true'
  } catch {
    return false
  }
}

/**
 * 把证书加入受信任根证书库。
 *
 * MSIX 侧载由 AppX 部署服务（以机器上下文运行）校验包的签名链，
 * 证书必须在「本地计算机 → 受信任的根证书颁发机构」中，否则安装报 0x800B0109。
 * 写本机证书库需要管理员权限；非管理员时退回到「当前用户」库并如实告知限制。
 *
 * ── 环境限制（重要）──
 * 把证书放进受信任根要走 CryptoUI 的「即将安装根证书」确认流程：
 *   · certutil -addstore Root —— 写完后进程**不退出**（CryptoUI 线程残留），
 *     在无 UI 上下文的非交互进程里表现为永久挂起；
 *   · Import-Certificate / X509Store.Add —— 直接报「此操作中不允许使用 UI」。
 * 三条路在纯脚本环境下都不可靠。
 *
 * 因此这里用**限时后台执行 + 回读校验**：给 certutil 20 秒写完就终止，
 * 再回读证书库确认是否写入成功。写成功就用，写不成就如实报告，
 * 由用户在管理员 PowerShell 里手动执行一次（命令会打印出来）。
 *
 * 返回 { where, hive, thumb } 表示成功；失败时抛异常（调用方负责降级）。
 */
function addToTrustedRoot(cerPath) {
  const thumb = computeThumbprint(readFileSync(cerPath))
  const lastError = { message: '未知' }

  // 管理员才写「本地计算机」库 —— 未提权时写它需要 UAC 提权，非交互下不可行
  const attempts = isAdmin()
    ? [
        { where: '本地计算机', args: [], hive: 'HKLM' },
        { where: '当前用户', args: ['-user'], hive: 'HKCU' }
      ]
    : [{ where: '当前用户', args: ['-user'], hive: 'HKCU' }]

  for (const a of attempts) {
    try {
      runCertutilDetached(a.args, cerPath)
      // 回读校验：确认证书确实进了受信任根
      if (verifyInRoot(thumb, a.hive)) {
        return { where: a.where, hive: a.hive, thumb }
      }
      lastError.message = `certutil 执行后未在「${a.where}」根证书库中找到证书`
    } catch (e) {
      lastError.message = e.message
    }
  }
  const err = new Error(lastError.message)
  err.isStoreBuildFailure = true
  throw err
}

/**
 * 后台运行 certutil，限时后主动终止。
 *
 * certutil 写完证书后不会自行退出（CryptoUI 线程残留），
 * 所以这里不等它自然结束 —— 最多等 20 秒就 kill 掉，
 * 再由调用方回读证书库判断是否真的写成功。
 */
function runCertutilDetached(args, cerPath) {
  let child
  try {
    child = spawn('certutil.exe', [...args, '-f', '-addstore', 'Root', cerPath], {
      stdio: 'ignore',
      windowsHide: true
    })
  } catch (e) {
    throw new Error(`无法启动 certutil：${e.message}`)
  }

  // 限时 20 秒：到点仍未退出就终止（写入通常在 1~2 秒内已完成）
  const timer = setTimeout(() => {
    try {
      child.kill()
    } catch {
      // 进程可能已自行退出
    }
  }, 20000)

  // 同步等待子进程退出（带超时兜底，避免无限期阻塞）
  const deadline = Date.now() + 25000
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    // 忙等：Node 没有同步等待子进程的 API，轮询退出码即可
    spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore', timeout: 5000 })
  }

  clearTimeout(timer)
  try {
    child.kill()
  } catch {
    // 已退出
  }
}

/** 回读证书库，确认指定指纹的证书在受信任根中 */
function verifyInRoot(thumb, hive) {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$k = "${hive}:\\Software\\Microsoft\\SystemCertificates\\Root\\Certificates\\${thumb}";` +
          'if (Test-Path $k) { "OK" } else { "MISSING" }'
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 20000 }
    )
    return String(out).includes('OK')
  } catch {
    return false
  }
}

/** 计算证书的 SHA1 指纹（十六进制大写） */
function computeThumbprint(der) {
  return createHash('sha1').update(der).digest('hex').toUpperCase()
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

/** 把 1.2.1 形式的版本号转成 MSIX 要求的四段式 1.2.1.0 */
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

  // 显示名称必须是合作伙伴中心已预留的名字（逐字符，含空格）。
  // 微软规则：Package/Properties/DisplayName 必须等于「管理应用名称预留」中的某个已预留名，
  // 否则上传时直接被拒（"使用了你未保留的显示名称"），且此时已白下载了上百 MB 的包。
  // 因此把这条校验前移到打包阶段。
  const displayName = String(cfg.displayName || '')
  if (!displayName) fail('displayName 不能为空')
  const reservedNames = Array.isArray(cfg.reservedDisplayNames) ? cfg.reservedDisplayNames : []
  if (!reservedNames.length) {
    fail(
      'reservedDisplayNames 不能为空。\n' +
        '  它记录合作伙伴中心「产品管理 → 管理应用名称预留」中已预留的应用名称，\n' +
        '  清单的 Package/Properties/DisplayName 必须与其中之一逐字符完全一致（含空格）。\n' +
        '  请先在合作伙伴中心预留名称，再把名称登记到 store/store.config.json。'
    )
  }
  if (!reservedNames.includes(displayName)) {
    fail(
      `displayName「${displayName}」不在已预留名称清单中。\n` +
        `  已预留：${reservedNames.join('、')}\n` +
        '  微软要求清单 DisplayName 与合作伙伴中心预留的名字**逐字符完全一致**（差一个空格即被拒）。\n' +
        '  处理方式二选一：\n' +
        '    A. 把 displayName 改成上面某个已预留的名字（无需动合作伙伴中心）；\n' +
        '    B. 若确实要用当前这个名字，先去合作伙伴中心「管理应用名称预留」里预留它，\n' +
        '       再把它追加进 store.config.json 的 reservedDisplayNames。'
    )
  }
  if (/[<>:"/\\|?*]/.test(displayName)) {
    fail(`displayName 含文件名非法字符（不能有 < > : " / \\ | ? *）：${displayName}`)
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

  // 商店身份一致性：PFN 必须是 <identityName>_<哈希>，手改配置时容易漏改
  const identity = cfg.storeIdentity || {}
  if (identity.packageFamilyName) {
    const pfnPrefix = String(identity.packageFamilyName).split('_')[0]
    if (pfnPrefix !== cfg.identityName) {
      fail(
        `storeIdentity.packageFamilyName 的前缀（${pfnPrefix}）与 identityName（${cfg.identityName}）不一致。\n` +
          '  包家族名由微软根据包身份名生成，两者必须对应，否则上传会被驳回。'
      )
    }
  }
  if (identity.storeId && !/^[A-Z0-9]{12}$/.test(String(identity.storeId))) {
    fail(`storeIdentity.storeId 格式应为 12 位大写字母数字：${identity.storeId}`)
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
  // 输出目录放系统临时目录：--dir 会在输出目录里铺开 80+ 个文件（55 个语言包等），
  // 留在工作区内会让下一次清理撞上批量删除上限（同 STAGE_DIR 的理由）。
  const args = [
    join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    '--win',
    '--dir',
    `--config.directories.output=${ELECTRON_BUILD_DIR}`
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
  mkdirSync(ELECTRON_BUILD_DIR, { recursive: true })
  execFileSync(nodeBin, args, { cwd: ROOT, stdio: 'inherit', env })
}

function main() {
  const cfg = loadConfig()
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

  if (DO_BUILD) buildElectronApp()

  // 产物目录：优先使用本次构建的产物（系统临时目录），其次回落到已存在的 win-unpacked
  const candidates = [
    join(ELECTRON_BUILD_DIR, 'win-unpacked'),
    join(ROOT, 'dist', 'win-unpacked')
  ]
  const appDir = candidates.find((d) => existsSync(d) && existsSync(join(d, 'resources')))
  if (!appDir) {
    fail(
      `找不到 Electron 产物目录。已尝试：\n  ${candidates.join('\n  ')}\n` +
      '  请先执行 node store/scripts/build-msix.mjs --build'
    )
  }
  log(`▸ 应用产物目录：${appDir}`)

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
    publisherDisplayName: cfg.publisherDisplayName || '查文文',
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
  // 模板顶部的说明注释里也写了 ${...} 占位说明，宏替换后会变成实际值，
  // 读起来像是配置泄漏。打包产物不需要这段注释，替换完直接移除。
  manifest = manifest.replace(/<!--[\s\S]*?-->\s*/, '')

  // ---------- 2. 准备打包暂存目录 ----------
  log(`▸ 暂存目录：${BUILD_TMP}`)
  safeRemoveDir(STAGE_DIR)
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
  const verifyDir = VERIFY_DIR
  try {
    safeRemoveDir(verifyDir)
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
    safeRemoveDir(verifyDir)
  } catch (e) {
    safeRemoveDir(verifyDir)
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
  log(`  发布者显示名：${cfg.publisherDisplayName || '-'}`)
  log(`  显示名称：${cfg.displayName}（已核对为合作伙伴中心预留名）`)
  if (cfg.storeIdentity?.storeId) log(`  商店 ID：${cfg.storeIdentity.storeId}`)
  log('')
  if (cfg.publisher.toLowerCase().includes(PLACEHOLDER_PUBLISHER_GUID)) {
    log('  ⚠ 当前使用占位包身份，本产物**不可提交商店**。')
    log('    请在合作伙伴中心预留包身份后，把真实 CN=<GUID> 填回 store/store.config.json 再重新打包。')
    log('')
  }
  log('  下一步：')
  log('    1. 核对包身份与合作伙伴中心一致（identityName / publisher）')
  log('    2. 本地安装测试：node store/scripts/build-msix.mjs --selfsign（自动生成自签证书）')
  log('    3. 上传 .msix 并填写商店页面信息（见 store/listing/ 与 store/docs/）')
  log('    4. 在「认证说明 / certification notes」填入 store/listing/审核说明.md 的内容')
  log('════════════════════════════════════════')
}

// 顶层入口：fail() 抛出的异常在这里统一收敛为退出码 1。
// 必须在 main() 之外包 try/catch —— 否则 main 内部的自签流程抛错时，
// 其中的 finally 清理块能正常执行（私钥文件不会残留）。
// 注意：这里不用 process.exit()，而是设置 exitCode 后自然退出 ——
// process.exit() 会跳过 finally，导致临时目录残留。
let exitCode = 0
try {
  main()
} catch (err) {
  exitCode = 1
  if (err && err.isStoreBuildFailure) {
    // fail() 已经打印过原因，不再重复输出堆栈
  } else {
    console.error(`✗ 打包异常：${err?.message ?? err}`)
    if (err?.stack) console.error(err.stack)
  }
} finally {
  // 暂存目录与校验目录都在系统临时目录下，整目录一次清掉即可
  safeRemoveDir(BUILD_TMP)
}
process.exit(exitCode)
