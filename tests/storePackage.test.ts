// Microsoft Store 上架材料的完整性契约
// 锁定：清单必备字段、能力声明取舍、资产尺寸齐备、脚本存在且可被 npm scripts 引用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')
const exists = (p: string): boolean => existsSync(join(ROOT, p))

// ---------- 目录与清单 ----------

test('store 目录包含上架所需的全部子目录与关键文件', () => {
  const required = [
    'store/README.md',
    'store/store.config.json',
    'store/store.config.schema.json',
    'store/manifest/AppxManifest.xml',
    'store/scripts/build-msix.mjs',
    'store/scripts/generate-assets.mjs',
    'store/scripts/toolchain.mjs',
    'store/scripts/png.mjs',
    'store/listing/应用描述.md',
    'store/listing/审核说明.md',
    'store/listing/隐私政策.md',
    'store/listing/截图规范.md',
    'store/listing/更新说明.md',
    'store/docs/上架清单.md',
    // 隐私政策正文在仓库根目录：随开源仓库维护，可公开访问，
    // 因此它本身就是微软商店要求的「可公开访问的隐私政策地址」
    'PRIVACY.md'
  ]
  for (const f of required) {
    assert.ok(exists(f), `缺少上架材料：${f}`)
  }
})

test('AppxManifest 含 MSIX 必需元素', () => {
  const xml = read('store/manifest/AppxManifest.xml')
  assert.match(xml, /<Identity\s+Name="\$\{identityName\}"/, '缺少 Identity Name 宏')
  assert.match(xml, /Publisher="\$\{publisher\}"/, '缺少 Publisher 宏')
  assert.match(xml, /Version="\$\{version\}"/, '缺少 Version 宏')
  assert.match(xml, /EntryPoint="Windows\.FullTrustApplication"/, '桌面应用必须声明 FullTrustApplication 入口点')
  assert.match(xml, /<uap:VisualElements/, '缺少 VisualElements')
  assert.match(xml, /Square150x150Logo="assets\\Square150x150Logo\.png"/, '缺少 150x150 图标引用')
  assert.match(xml, /Square44x44Logo="assets\\Square44x44Logo\.png"/, '缺少 44x44 图标引用')
  assert.match(xml, /Wide310x150Logo="assets\\Wide310x150Logo\.png"/, '缺少宽幅磁贴引用')
  assert.match(xml, /Image="assets\\SplashScreen\.png"/, '缺少启动画面引用')
  assert.match(xml, /<Logo>assets\\StoreLogo\.png<\/Logo>/, '缺少 StoreLogo 引用')
})

test('Capability 必须包在 Capabilities 元素内（MSIX schema 要求）', () => {
  const xml = read('store/manifest/AppxManifest.xml')
  assert.match(xml, /<Capabilities>[\s\S]*\$\{capabilities\}[\s\S]*<\/Capabilities>/,
    'Capability 声明必须放在 <Capabilities> 元素内，不能直接挂在 <Package> 下')
})

test('能力声明保留 runFullTrust，刻意不声明 broadFileSystemAccess', () => {
  const cfg = JSON.parse(read('store/store.config.json'))
  assert.ok(cfg.capabilities.includes('runFullTrust'),
    'Electron 必须声明 runFullTrust，缺失会导致应用启动即被沙箱拦截')
  assert.ok(cfg.capabilities.includes('internetClient'), '必须声明 internetClient 以连接云厂商 API')
  assert.ok(!cfg.capabilities.includes('broadFileSystemAccess'),
    'broadFileSystemAccess 是给沙箱 UWP 用的，全信任桌面应用不需要，声明会增加审核负担')
})

test('store.config.json 的包身份字段合法', () => {
  const cfg = JSON.parse(read('store/store.config.json'))
  assert.match(cfg.identityName, /^[A-Za-z0-9.-]{3,50}$/, 'identityName 必须是 3~50 位字母数字点号连字符')
  assert.match(cfg.publisher, /^CN=/, 'publisher 必须是证书主题形式 CN=...')
  assert.ok(cfg.applicationId, '缺少 applicationId')
  assert.ok(cfg.displayName, '缺少 displayName')
  assert.ok(cfg.description, '缺少 description')
  assert.ok(cfg.storeListing.keywords.length > 0, '缺少商店关键词')
})

// ---------- 资产 ----------

test('微软要求的商店图标资产齐备且尺寸正确', () => {
  // 依据微软官方「应用图像和资产」规范
  const expected: Record<string, [number, number]> = {
    'StoreLogo.png': [50, 50],
    'Square44x44Logo.png': [44, 44],
    'Square44x44Logo.targetsize-24_altform-unplated.png': [24, 24],
    'Square150x150Logo.png': [150, 150],
    'Wide310x150Logo.png': [310, 150],
    'SmallTile.png': [71, 71],
    'LargeTile.png': [310, 310],
    'SplashScreen.png': [620, 300],
    'LockScreenLogo.png': [24, 24]
  }
  for (const [name, [w, h]] of Object.entries(expected)) {
    const p = join(ROOT, 'store', 'assets', name)
    assert.ok(existsSync(p), `缺少商店资产：${name}`)
    const buf = readFileSync(p)
    // 校验 PNG 头与 IHDR 中的实际尺寸
    assert.deepEqual(
      [...buf.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${name} 不是合法 PNG`
    )
    assert.equal(buf.readUInt32BE(16), w, `${name} 宽度应为 ${w}`)
    assert.equal(buf.readUInt32BE(20), h, `${name} 高度应为 ${h}`)
  }
})

test('资产目录不含占位图（全部由真实源图标生成）', () => {
  const dir = join(ROOT, 'store', 'assets')
  const pngs = readdirSync(dir).filter((f) => f.endsWith('.png'))
  assert.ok(pngs.length >= 9, `资产数量不足：${pngs.length}`)
  // 生成的图标应显著大于「纯占位符」的体积
  for (const f of pngs) {
    const size = statSync(join(dir, f)).size
    assert.ok(size > 150, `${f} 体积过小（${size} 字节），疑似占位图`)
  }
})

// ---------- 脚本 ----------

test('打包脚本调用本机 Windows SDK 的 makeappx，不依赖联网下载工具包', () => {
  const script = read('store/scripts/build-msix.mjs')
  assert.match(script, /makeappx\.exe/, '打包脚本应调用 makeappx.exe')
  assert.match(script, /signtool\.exe/, '打包脚本应调用 signtool.exe 签名')
  assert.match(script, /findWindowsSdkPath/, '应通过公共模块定位 Windows SDK')
  assert.match(script, /findLocalElectronDist/, '应复用本地 Electron 缓存，避免联网下载')
  // 只检查实际调用，不能匹配到注释里对该名词的说明文字
  assert.doesNotMatch(script, /getWindowsKitsBundle\s*\(/,
    '不应调用 electron-builder 联网下载的 windows-kits-bundle')
  // electron-builder 的调用参数里不应出现 appx 目标
  const builderArgs = script.match(/'--win',[\s\S]{0,120}?\]/g) ?? []
  for (const args of builderArgs) {
    assert.doesNotMatch(args, /'appx'/, '不应使用 electron-builder 的 appx 目标（它需要联网下载工具包）')
  }
})

test('打包脚本把版本号转成 MSIX 四段式', () => {
  const script = read('store/scripts/build-msix.mjs')
  assert.match(script, /function toMsixVersion/, '缺少版本号转换函数')
  assert.match(script, /\.slice\(0, 4\)\.join\('\.'\)/, '版本号应截断/补齐为四段')
})

test('打包脚本裁剪多余语言包以控制上传体积', () => {
  const script = read('store/scripts/build-msix.mjs')
  assert.match(script, /keepLocales/, '应保留白名单语言包')
  assert.match(script, /en-US\.pak/, '至少保留 en-US 语言包')
  assert.match(script, /zh-CN\.pak/, '至少保留 zh-CN 语言包')
})

test('图标生成脚本覆盖微软要求的全部尺寸', () => {
  const script = read('store/scripts/generate-assets.mjs')
  for (const name of [
    'StoreLogo.png',
    'Square44x44Logo.png',
    'Square150x150Logo.png',
    'Wide310x150Logo.png',
    'SplashScreen.png',
    'SmallTile.png',
    'LargeTile.png',
    'LockScreenLogo.png'
  ]) {
    assert.ok(script.includes(name), `生成脚本未覆盖 ${name}`)
  }
})

test('PNG 编解码器自洽（解码→编码→解码像素一致）', async () => {
  const { decodePng, encodePng, resize } = await import('../store/scripts/png.mjs')
  const src = decodePng(readFileSync(join(ROOT, 'build', 'icon.png')))
  assert.equal(src.width, 512)
  assert.equal(src.height, 512)
  assert.equal(src.data.length, 512 * 512 * 4)

  const re = decodePng(encodePng(src))
  // 取若干采样点比对，逐字节应完全一致
  for (const [x, y] of [[0, 0], [256, 256], [511, 511], [100, 300]]) {
    const i = (y * 512 + x) * 4
    assert.deepEqual(
      [re.data[i], re.data[i + 1], re.data[i + 2], re.data[i + 3]],
      [src.data[i], src.data[i + 1], src.data[i + 2], src.data[i + 3]],
      `采样点 (${x},${y}) 像素不一致`
    )
  }

  // 缩放后尺寸正确，且不透明区域仍是原色（alpha 归一化不能压暗颜色）
  const small = resize(src, 44, 44)
  assert.equal(small.width, 44)
  assert.equal(small.height, 44)
  // 取几何中心 (22, 22) 处的像素
  const i = (22 * 44 + 22) * 4
  // 图标中心是白色云形，缩放后仍应接近白色
  assert.ok(small.data[i] > 200 && small.data[i + 1] > 200 && small.data[i + 2] > 200,
    `缩放后中心像素颜色异常：${small.data[i]},${small.data[i + 1]},${small.data[i + 2]}`)
})

test('npm scripts 提供 MSIX 打包入口', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts['dist:msix'], /store\/scripts\/build-msix\.mjs/, '缺少 dist:msix 脚本')
  assert.match(pkg.scripts['store:assets'], /store\/scripts\/generate-assets\.mjs/, '缺少 store:assets 脚本')
})

test('商店页面文案与隐私政策齐备', () => {
  const desc = read('store/listing/应用描述.md')
  assert.match(desc, /阿里云 OSS/, '描述应列出支持的厂商')
  assert.match(desc, /腾讯云 COS/)
  assert.match(desc, /七牛 Kodo/)
  assert.match(desc, /又拍云/)
  assert.match(desc, /隐私政策|privacy/i)

  // 隐私政策正文在仓库根目录的 PRIVACY.md（随开源仓库维护，可公开访问，
  // 因此它本身就是微软商店要求的「可公开访问的隐私政策地址」）。
  const privacy = read('PRIVACY.md')
  assert.match(privacy, /DPAPI/, '隐私政策应说明凭据的加密存储方式')
  assert.match(privacy, /不收集|不会收集/, '隐私政策应明确不收集数据')
  assert.match(privacy, /wenwenzha@outlook\.com/, '隐私政策应提供联系方式')

  // store/listing/隐私政策.md 是提交指引，必须指向正式正文
  const guide = read('store/listing/隐私政策.md')
  assert.match(guide, /PRIVACY\.md/, '隐私政策提交指引应指向正式正文 PRIVACY.md')
  assert.match(guide, /https:\/\//, '隐私政策提交指引应给出可公开访问的 URL')
})
