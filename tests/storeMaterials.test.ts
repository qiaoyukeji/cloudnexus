// Microsoft Store 上架材料合规契约（防回归）
//
// 背景：store/ 下的材料是提交微软商店的最终输入，一旦与实际能力不符
// （关键词超限、隐私政策缺失、声明了未本地化的语言、最低系统版本对不上）
// 就只能等合作伙伴中心驳回再返工，周期以周计。
//
// 这里把「材料 ↔ 应用实际 ↔ 微软条款」三者的不变量锁死：
//   · 策略 10.1.3 搜索词 ≤ 7 个唯一术语
//   · 策略 10.5.1 桌面应用始终需要可公开访问的隐私政策
//   · 策略 10.1.1 元数据必须准确（声明的语言 / 最低系统版本与实际一致）
//   · 策略 10.4.1 必须支持所声明的系统版本
//   · MSIX 就绪检查清单：清单 schema、能力声明、包身份
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { MIN_WINDOWS_BUILD, PRIVACY_POLICY_URL, SUPPORT_URL } from '../src/shared/appInfo'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string): string => readFileSync(join(here, '..', p), 'utf-8')
const cfg = JSON.parse(read('store/store.config.json')) as {
  identityName: string
  publisher: string
  publisherDisplayName: string
  applicationId: string
  displayName: string
  description: string
  minVersion: string
  maxVersionTested: string
  languages: string[]
  capabilities: string[]
  executable: string
  storeListing: {
    categories: string[]
    keywords: string[]
    ageRating: string
    supportUrl: string
    privacyPolicyUrl: string
  }
}

// ---------------------------------------------------------------- 策略 10.1.3 搜索词

test('搜索词不超过 7 个唯一术语（策略 10.1.3）', () => {
  const kw = cfg.storeListing.keywords
  assert.ok(Array.isArray(kw) && kw.length > 0, '未配置搜索词')
  assert.ok(kw.length <= 7, `搜索词有 ${kw.length} 个，超过上限 7 个`)
  assert.equal(new Set(kw.map((k) => k.trim().toLowerCase())).size, kw.length, '搜索词存在重复项')
  for (const k of kw) {
    assert.ok(k.trim().length > 0, '存在空搜索词')
    // 不得含定价条款
    assert.ok(!/(free|paid|price|discount|免费|付费|折扣|特价)/i.test(k), `搜索词含定价条款：${k}`)
  }
})

test('搜索词不含竞品产品标题', () => {
  const forbidden = ['dropbox', 'onedrive', 'google drive', '百度网盘', '阿里云盘', 'onedrive', '坚果云']
  for (const k of cfg.storeListing.keywords) {
    for (const f of forbidden) {
      assert.ok(!k.toLowerCase().includes(f.toLowerCase()), `搜索词含竞品标题：${k}`)
    }
  }
})

// ---------------------------------------------------------------- 策略 10.5.1 隐私政策

test('商店配置填有可公开访问的隐私政策 URL', () => {
  const url = cfg.storeListing.privacyPolicyUrl
  assert.ok(url, 'privacyPolicyUrl 为空（策略 10.5.1 要求桌面应用始终提供）')
  assert.ok(url.startsWith('https://'), '隐私政策 URL 必须是 https')
  assert.equal(url, PRIVACY_POLICY_URL, '商店配置的隐私政策 URL 与应用内常量不一致')
})

test('支持网址为 https 且与应用内常量一致', () => {
  assert.ok(cfg.storeListing.supportUrl.startsWith('https://'))
  assert.equal(cfg.storeListing.supportUrl, SUPPORT_URL, '支持网址与应用内常量不一致')
})

test('仓库根目录存在正式隐私政策正文', () => {
  assert.ok(existsSync(join(here, '..', 'PRIVACY.md')), '缺少仓库根目录的 PRIVACY.md')
  const p = read('PRIVACY.md')
  for (const kw of ['收集', '删除', '卸载', 'DPAPI', '不收集']) {
    assert.ok(p.includes(kw), `隐私政策缺少关键表述：${kw}`)
  }
  assert.ok(p.includes('github.com/qiaoyukeji/cloudnexus'), '隐私政策未给出可公开访问的仓库地址')
})

// ---------------------------------------------------------------- 策略 10.1.1 元数据一致

test('声明的语言必须是应用实际本地化过的语言', () => {
  // 应用界面目前只有中文；声明 en-US 会与实际不符而被驳回
  assert.deepEqual(cfg.languages, ['zh-CN'], 'languages 必须只包含实际提供本地化的语言')
})

test('最低系统版本与应用内声明一致且不低于 Chromium 156 要求', () => {
  const m = /^10\.0\.(\d{5})\.\d+$/.exec(cfg.minVersion)
  assert.ok(m, `minVersion 格式不合法：${cfg.minVersion}`)
  assert.equal(Number(m![1]), MIN_WINDOWS_BUILD, 'minVersion 与应用内 MIN_WINDOWS_BUILD 不一致')
  assert.ok(Number(m![1]) >= 19045, 'minVersion 低于 Chromium 156 的实际要求')
  const max = /^10\.0\.(\d{5})\.\d+$/.exec(cfg.maxVersionTested)
  assert.ok(max, `maxVersionTested 格式不合法：${cfg.maxVersionTested}`)
  assert.ok(Number(max![1]) >= Number(m![1]), 'maxVersionTested 不得低于 minVersion')
})

test('包内入口可执行文件名为 ASCII', () => {
  assert.ok(/^[A-Za-z0-9._-]+\.exe$/.test(cfg.executable), `executable 非 ASCII：${cfg.executable}`)
})

test('包身份字段格式合法', () => {
  assert.ok(/^[A-Za-z0-9.-]{3,50}$/.test(cfg.identityName), `identityName 非法：${cfg.identityName}`)
  assert.ok(
    /^CN=[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(cfg.publisher),
    `publisher 不是 CN=<GUID> 形式：${cfg.publisher}`
  )
  assert.ok(cfg.publisherDisplayName.length > 0, 'publisherDisplayName 不能为空')
  assert.ok(cfg.applicationId.length > 0, 'applicationId 不能为空')
})

test('能力声明只含允许项，且必须含 runFullTrust', () => {
  const allowed = new Set([
    'internetClient',
    'privateNetworkClientServer',
    'internetClientServer',
    'runFullTrust',
    'broadFileSystemAccess'
  ])
  for (const c of cfg.capabilities) {
    assert.ok(allowed.has(c), `未知能力：${c}`)
  }
  assert.ok(cfg.capabilities.includes('runFullTrust'), 'Electron 应用必须声明 runFullTrust')
  // MSIX 就绪检查清单：只声明实际使用的能力。broadFileSystemAccess 是沙箱 UWP 用的，
  // 本应用以全信任运行已具备完整文件系统权限，不应声明（只增加人工审核负担）。
  assert.ok(
    !cfg.capabilities.includes('broadFileSystemAccess'),
    '不应声明 broadFileSystemAccess（全信任桌面应用已有完整 FS 权限）'
  )
})

// ---------------------------------------------------------------- MSIX 清单

test('MSIX 清单模板的 Capability 被包在 <Capabilities> 内', () => {
  const xml = read('store/manifest/AppxManifest.xml')
  assert.ok(xml.includes('<Capabilities>'), '清单缺少 <Capabilities> 元素')
  assert.ok(xml.includes('</Capabilities>'), '清单缺少 </Capabilities> 结束标签')
  // 不得直接挂在 <Package> 下（否则 makeappx 报 C00CE014 清单 schema 错误）
  assert.ok(
    !/<Package[^>]*>[\s\S]*?<Capability\s+Name=/.test(xml.replace(/<Capabilities>[\s\S]*?<\/Capabilities>/, '')),
    'Capability 被直接挂在 <Package> 下'
  )
})

test('MSIX 清单的入口与语言声明已宏化', () => {
  const xml = read('store/manifest/AppxManifest.xml')
  assert.ok(xml.includes('Executable="app\\${executable}"'), '清单入口未宏化')
  assert.ok(!/Executable="app\\[^"$]*\.exe"/.test(xml), '清单入口仍为硬编码文件名')
  assert.ok(xml.includes('${resources}'), '清单语言声明未宏化')
  assert.ok(
    !/<Resource Language="en-US"/.test(xml),
    '清单硬编码了 en-US 资源，而应用当前未提供英文本地化'
  )
})

// ---------------------------------------------------------------- 打包脚本

test('打包脚本含占位包身份拦截与关键字段强校验', () => {
  const src = read('store/scripts/build-msix.mjs')
  assert.ok(src.includes('PLACEHOLDER_PUBLISHER_GUID'), '未拦截占位发布者 GUID')
  assert.ok(src.includes('MAX_KEYWORDS'), '未校验搜索词数量上限')
  assert.ok(src.includes('privacyPolicyUrl'), '未校验隐私政策 URL')
  assert.ok(src.includes('SHIPPED_UI_LANGUAGES'), '未校验声明语言')
  assert.ok(src.includes('MIN_SUPPORTED_BUILD'), '未校验最低系统版本')
  assert.ok(src.includes('--selfsign'), '缺少自签能力（本地安装验证）')
  assert.ok(src.includes('allow-placeholder'), '缺少占位身份的显式放行开关')
})

test('打包脚本修复了语言包裁剪计数���的插值', () => {
  const src = read('store/scripts/build-msix.mjs')
  assert.ok(
    !src.includes('已裁剪 {prunedLocales}'),
    '裁剪计数仍输出字面量 {prunedLocales}（模板字符串插值失效）'
  )
  assert.ok(src.includes('已裁剪 ${prunedLocales}'), '未使用正确的模板字符串插值')
})

test('打包脚本的入口文件改为 ASCII 名', () => {
  const src = read('store/scripts/build-msix.mjs')
  assert.ok(src.includes('findEntryExe'), '未实现产物入口 exe 定位')
  assert.ok(src.includes('executable: targetExe'), '未把入口文件名写入清单宏')
})

// ---------------------------------------------------------------- 上架文案

test('截图规范符合微软官方现行规格', () => {
  const s = read('store/listing/截图规范.md')
  assert.ok(s.includes('1366×768'), '未写明桌面设备家族的最低截图尺寸')
  assert.ok(s.includes('50 MB'), '未写明单张截图大小上限')
  assert.ok(s.includes('10 张'), '未写明截图数量上限')
  assert.ok(s.includes('300×300'), '未写明 1:1 应用磁贴图标尺寸')
  assert.ok(s.includes('1920×1080'), '未写明超级英雄图尺寸')
  assert.ok(s.includes('PNG'), '未写明截图格式要求')
  assert.ok(!s.includes('2160×1080 或更大'), '仍在使用已过期的最低尺寸描述')
})

test('商店文案与配置一致：关键词与系统要求', () => {
  const doc = read('store/listing/应用描述.md')
  for (const k of cfg.storeListing.keywords) {
    assert.ok(doc.includes(k), `商店文案缺少搜索词：${k}`)
  }
  assert.ok(doc.includes('19045'), '商店文案未写明最低系统版本构建号')
  assert.ok(doc.includes('19045') && doc.includes('17763') === false, '商店文案仍写有已废弃的最低版本')
})

test('认证说明文档存在且覆盖策略 10.3 的关键点', () => {
  const doc = read('store/listing/审核说明.md')
  assert.ok(doc.includes('certification notes') || doc.includes('认证说明'), '未标注认证说明用途')
  assert.ok(doc.includes('无需登录') || doc.includes('不需要'), '未说明应用无需登录即可测试')
  assert.ok(doc.includes('runFullTrust'), '未说明受限能力用途')
  assert.ok(doc.includes(PRIVACY_POLICY_URL), '认证说明未附隐私政策地址')
})

test('上架清单文档覆盖包身份、隐私政策与语言三条硬约束', () => {
  const doc = read('store/docs/上架清单.md')
  assert.ok(doc.includes('allow-placeholder') || doc.includes('占位'), '未说明占位包身份会被拦截')
  assert.ok(doc.includes('隐私政策'), '未说明隐私政策要求')
  assert.ok(doc.includes('zh-CN'), '未说明只提交中文一套文案与截图')
  assert.ok(doc.includes('--selfsign'), '未说明自签本地安装流程')
})

test('store 配置有对应的 JSON Schema 且未留悬空引用', () => {
  assert.ok(existsSync(join(here, '..', 'store', 'store.config.schema.json')), '缺少 store.config.schema.json')
  assert.ok(existsSync(join(here, '..', 'store', 'store.config.json')), '缺少 store.config.json')
  const schema = JSON.parse(read('store/store.config.schema.json'))
  assert.equal(schema.properties.storeListing.properties.keywords.maxItems, 7, 'Schema 未把搜索词上限锁到 7')
  assert.ok(schema.properties.storeListing.required.includes('privacyPolicyUrl'), 'Schema 未要求隐私政策')
})
