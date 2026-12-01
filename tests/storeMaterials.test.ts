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
import { existsSync, readFileSync, readdirSync } from 'fs'
import { execSync } from 'child_process'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { MIN_WINDOWS_BUILD, PRIVACY_POLICY_URL, SUPPORT_URL } from '../src/shared/appInfo'

const here = dirname(fileURLToPath(import.meta.url))
// 商店文档在 Windows 下以 CRLF 落盘，统一归一化为 LF，
// 否则形如 /```\n/ 的行尾敏感断言会匹配不到任何内容。
const read = (p: string): string =>
  readFileSync(join(here, '..', p), 'utf-8').replace(/\r\n/g, '\n')
const cfg = JSON.parse(read('store/store.config.json')) as {
  identityName: string
  publisher: string
  publisherDisplayName: string
  applicationId: string
  displayName: string
  reservedDisplayNames: string[]
  description: string
  minVersion: string
  maxVersionTested: string
  languages: string[]
  capabilities: string[]
  executable: string
  storeIdentity: {
    packageFamilyName: string
    packageSid: string
    storeId: string
    storeUrl: string
    storeProtocolLink: string
    msaAppId: string
  }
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

test('打包脚本修复了语言包裁剪计数的插值', () => {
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

test('打包的暂存与校验目录放在系统临时目录，不落在工作区内', () => {
  const src = read('store/scripts/build-msix.mjs')
  // 一次打包要新增/删除 50+ 文件，工作区内的批量删除会被沙箱守卫拦下
  // （单次 50 个文件上限），放工作区内必然踩线 → 必须走系统临时目录。
  assert.ok(src.includes("from 'os'"), '未引入 os 模块（拿不到系统临时目录）')
  assert.ok(src.includes('tmpdir()'), '未使用系统临时目录')
  assert.ok(
    !src.includes("join(ROOT, 'dist', 'msix-stage')"),
    '暂存目录仍在工作区内，会触发批量删除守卫'
  )
  assert.ok(
    !src.includes("join(OUT_DIR, '.verify')"),
    '解包校验目录仍在工作区内，会触发批量删除守卫'
  )
  // electron-builder --dir 的中间产物同样不能留在工作区
  assert.ok(src.includes('ELECTRON_BUILD_DIR'), '未把 electron-builder 输出指向临时目录')
  assert.ok(
    !src.includes('--config.directories.output=dist/msix-build'),
    'electron-builder 输出仍在工作区内（80+ 文件），会触发批量删除守卫'
  )
  // 顶层用 exitCode 而非 process.exit()，否则 finally 清不掉临时目录
  assert.ok(src.includes('safeRemoveDir(BUILD_TMP)'), '未清理临时构建目录')
  assert.ok(
    !/catch \(err\)[\s\S]{0,200}process\.exit\(1\)/.test(src),
    '顶层 catch 里直接 process.exit(1) 会跳过 finally 清理'
  )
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

test('上架清单写明「税务/付款档案」阻塞提交时的处理路径', () => {
  const doc = read('store/docs/上架清单.md')
  // 报错的原文措辞必须出现在文档里，便于用户搜到
  assert.ok(doc.includes('你需要更新你的税务信息和付款信息才能收费'), '未收录该提交阻塞报错原文')
  // 官方入口路径：设置 → 帐户设置 → 付款和税务 → 付款和税务配置文件分配
  for (const kw of ['帐户设置', '付款和税务配置文件分配', '税务档案', '付款档案']) {
    assert.ok(doc.includes(kw), `未写明账户级税务/付款档案的入口或名称：${kw}`)
  }
  // 中国大陆可用的表单与付款方式
  assert.ok(doc.includes('W-8BEN'), '未写明中国开发者应填写的美国税务表单')
  assert.ok(doc.includes('PayPal'), '未写明中国支持的付款方式')
  // 关键坑：档案建好不等于生效，必须分配给卖家 ID
  assert.ok(doc.includes('分配'), '未说明税务/付款档案需分配给卖家 ID')
  // 验证时长与免费应用仍会被卡住
  assert.ok(doc.includes('48 小时'), '未说明税务/付款档案的验证时长')
})

test('store 配置有对应的 JSON Schema 且未留悬空引用', () => {
  assert.ok(existsSync(join(here, '..', 'store', 'store.config.schema.json')), '缺少 store.config.schema.json')
  assert.ok(existsSync(join(here, '..', 'store', 'store.config.json')), '缺少 store.config.json')
  const schema = JSON.parse(read('store/store.config.schema.json'))
  assert.equal(schema.properties.storeListing.properties.keywords.maxItems, 7, 'Schema 未把搜索词上限锁到 7')
  assert.ok(schema.properties.storeListing.required.includes('privacyPolicyUrl'), 'Schema 未要求隐私政策')
})

// ---------------------------------------------------------------- 微软分配的包身份

test('包身份为微软合作伙伴中心分配的真实值（非占位 GUID）', () => {
  assert.equal(cfg.identityName, 'F5E5ADD0.CloudNexus', 'identityName 与微软分配值不一致')
  assert.equal(
    cfg.publisher,
    'CN=DAFF72A7-C861-4CA0-A51D-46A21512EF66',
    'publisher 与微软分配的 CN=<GUID> 不一致'
  )
  assert.equal(cfg.publisherDisplayName, '查文文', 'publisherDisplayName 与微软分配值不一致')
  // 占位 GUID 会让上传被合作伙伴中心驳回
  assert.ok(
    !cfg.publisher.includes('00000000-0000-0000-0000-000000000000'),
    'publisher 仍是占位 GUID，产物不可提交商店'
  )
})

test('商店身份标识记录完整且自洽', () => {
  const id = cfg.storeIdentity
  assert.ok(id.packageFamilyName.startsWith(`${cfg.identityName}_`), 'PFN 前缀必须等于 identityName')
  assert.ok(id.packageSid.startsWith('S-1-15-2-'), 'Package SID 格式不对')
  assert.ok(/^[A-Z0-9]{12}$/.test(id.storeId), `Store ID 格式不对：${id.storeId}`)
  assert.equal(id.storeUrl, `https://apps.microsoft.com/detail/${id.storeId}`, '商店 URL 与 Store ID 不一致')
  assert.equal(
    id.storeProtocolLink,
    `ms-windows-store://pdp/?productid=${id.storeId}`,
    '商店协议链接与 Store ID 不一致'
  )
  assert.ok(id.msaAppId.length > 0, '缺少 MSA 应用 ID')
})

// ---------------------------------------------------------------- 转换要求文档

test('存在「微软商店版本修改要求文档」且内容与配置一致', () => {
  const p = 'store/docs/微软商店版本修改要求.md'
  assert.ok(existsSync(join(here, '..', p)), '缺少微软商店版本修改要求文档')
  const doc = read(p)
  // 文档必须写明微软分配的包身份，否则升级后无从核对
  for (const v of [
    cfg.identityName,
    cfg.publisher,
    cfg.publisherDisplayName,
    cfg.storeIdentity.packageFamilyName,
    cfg.storeIdentity.storeId
  ]) {
    assert.ok(doc.includes(v), `转换要求文档缺少身份参数：${v}`)
  }
  // 必须覆盖「版本升级后要改什么」这一核心命题
  for (const kw of ['package.json', 'minVersion', 'languages', 'privacyPolicyUrl', '关键词']) {
    assert.ok(doc.includes(kw), `转换要求文档缺少升级核对项：${kw}`)
  }
  // 必须说明商店差异收敛在 store/ 目录、不污染主开源版本
  assert.ok(doc.includes('store/'), '未说明商店差异的收敛位置')
  assert.ok(doc.includes('process.windowsStore'), '未说明运行时渠道分流依据')
})

test('转换要求文档中的系统版本与应用内常量一致', () => {
  const doc = read('store/docs/微软商店版本修改要求.md')
  assert.ok(doc.includes(cfg.minVersion), `文档未写明当前 minVersion：${cfg.minVersion}`)
  assert.ok(doc.includes(cfg.maxVersionTested), `文档未写明当前 maxVersionTested：${cfg.maxVersionTested}`)
})

test('转换要求文档提供「快速转换路径」与「改动对照表」，可照抄执行', () => {
  const doc = read('store/docs/微软商店版本修改要求.md')

  // ① 快速路径：必须有可照抄的命令序列（含升版本、打包、自检、推送四类动作）
  for (const cmd of [
    'scripts/build-portable.mjs --bump',
    'npm run dist:msix',
    'npm run typecheck && npm test',
    'git push origin main'
  ]) {
    assert.ok(doc.includes(cmd), `快速转换路径缺少命令：${cmd}`)
  }
  assert.ok(doc.includes('快速转换路径'), '缺少「快速转换路径」章节')

  // ② 改动对照表：必须回答「主版本改了什么 → 商店侧动哪里」
  assert.ok(doc.includes('商店侧要动的地方'), '缺少「主版本改动 → 商店侧动作」对照表')
  // 对照表要覆盖这几类高频改动，否则升级后容易漏改
  for (const topic of ['版本号', '隐私政策', 'languages', '能力声明']) {
    assert.ok(doc.includes(topic), `对照表缺少改动类型：${topic}`)
  }

  // ③ 红线：微软分配的包身份与能力取舍不得被后人「顺手优化」掉
  assert.ok(doc.includes('红线'), '缺少红线清单章节')
  assert.ok(doc.includes('broadFileSystemAccess'), '红线未说明为何不声明 broadFileSystemAccess')

  // ④ 产物自检命令：身份三要素要能从包里直接读出来核验
  assert.ok(doc.includes('产物自检'), '缺少产物自检命令章节')
  assert.ok(doc.includes('AppxManifest.xml'), '产物自检未给出清单读取方式')
  assert.ok(doc.includes('AppxSignature'), '产物自检未说明如何区分自签包与提交包')

  // ⑤ 章节编号连续，交叉引用不断链
  const heads = [...doc.matchAll(/^## ([〇一二三四五六七八九十])、/gm)].map((m) => m[1])
  assert.deepEqual(heads, ['〇', '一', '二', '三', '四', '五', '六', '七', '八'], '章节编号不连续')
})

test('显示名称必须是合作伙伴中心已预留名（逐字符一致，含空格差异）', () => {
  // 微软规则：清单 Package/Properties/DisplayName 必须等于已为该应用保留的名称之一。
  // 本应用在合作伙伴中心保留的是「云枢CloudNexus」（中间无空格）。
  // 曾因写成「云枢 CloudNexus」（多一个空格）被拒包，白上传 139MB。
  assert.ok(
    Array.isArray(cfg.reservedDisplayNames) && cfg.reservedDisplayNames.length > 0,
    'reservedDisplayNames 未登记，无法校验显示名称'
  )
  assert.ok(
    cfg.reservedDisplayNames.includes(cfg.displayName),
    `displayName「${cfg.displayName}」不在已预留名称清单中：${cfg.reservedDisplayNames.join('、')}`
  )

  // 已预留名单里不能出现「同音不同形」的名字 —— 空格差异正是被拒的主因
  const normalized = cfg.reservedDisplayNames.map((n) => n.replace(/\s+/g, '').toLowerCase())
  assert.equal(
    new Set(normalized).size,
    normalized.length,
    `reservedDisplayNames 存在仅空格不同的重复项：${cfg.reservedDisplayNames.join('、')}`
  )

  // 清单里 DisplayName 与 VisualElements/DisplayName 用同一个宏，
  // 因此只改 config 就能同时覆盖两处 —— 断言模板确实共用 ${displayName}
  const tpl = read('store/manifest/AppxManifest.xml')
  assert.ok(
    tpl.includes('<DisplayName>${displayName}</DisplayName>'),
    '清单 Properties/DisplayName 未使用 ${displayName} 宏'
  )
  assert.ok(
    tpl.includes('DisplayName="${displayName}"'),
    '清单 VisualElements/DisplayName 未使用 ${displayName} 宏'
  )

  // 打包脚本必须做前置校验，且提示语要指向合作伙伴中心的预留入口
  const build = read('store/scripts/build-msix.mjs')
  assert.ok(build.includes('reservedDisplayNames'), '打包脚本未校验 reservedDisplayNames')
  assert.ok(build.includes('管理应用名称预留'), '打包脚本的报错未指引合作伙伴中心的预留入口')
})

test('商店文案与手册中的显示名称与已预留名一致（无空格写法）', () => {
  const name = cfg.displayName
  // 商店 listing 的应用标题必须与清单 DisplayName 一致，否则商店页面与包内名对不上
  const listing = read('store/listing/应用描述.md')
  assert.ok(
    listing.includes(`| 应用标题（中文） | ${name} |`),
    `store/listing/应用描述.md 的应用标题与 displayName「${name}」不一致`
  )

  // 转换手册与上架清单必须写清「无空格」这一关键差异
  for (const p of ['store/docs/微软商店版本修改要求.md', 'store/docs/上架清单.md']) {
    const doc = read(p)
    assert.ok(doc.includes(name), `${p} 未写明显示名称 ${name}`)
    assert.ok(doc.includes('管理应用名称预留'), `${p} 未说明合作伙伴中心的预留入口`)
  }

  // 驳回速查表要收录这条错误，否则下次照样踩
  const guide = read('store/docs/微软商店版本修改要求.md')
  assert.ok(
    guide.includes('未保留的显示名称') || guide.includes('不是您保留的名称'),
    '转换手册的驳回速查表未收录「显示名称未保留」这一错误'
  )
})

test('商店截图素材齐备且符合微软规格（尺寸/格式/数量）', () => {
  const dir = join(here, '..', 'store', 'listing', 'screenshots')
  assert.ok(existsSync(dir), '缺少截图素材目录 store/listing/screenshots')

  const shots = readdirSync(dir).filter((f) => f.endsWith('.png'))
  assert.ok(shots.length >= 4, `应用截图至少 4 张，当前 ${shots.length} 张`)
  assert.ok(shots.length <= 10, `应用截图最多 10 张，当前 ${shots.length} 张`)

  // 桌面设备家族最低 1366×768；本次统一 1920×1080（16:9）
  for (const f of shots) {
    const buf = readFileSync(join(dir, f))
    const w = buf.readUInt32BE(16)
    const h = buf.readUInt32BE(20)
    assert.ok(w >= 1366 && h >= 768, `${f} 尺寸 ${w}×${h} 低于微软要求的 1366×768`)
    assert.ok(buf.length <= 50 * 1024 * 1024, `${f} 超过单张 50MB 上限`)
    // PNG 签名校验
    assert.deepEqual(
      [...buf.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${f} 不是合法 PNG`
    )
  }

  // 超级英雄图必须存在（商店首页大图，单独字段上传）
  const hero = shots.find((f) => f.includes('超级英雄图'))
  assert.ok(hero, '缺少超级英雄图（1920×1080）')

  // 1:1 磁贴图标 300×300 —— 商店详情页主图
  const tile = join(here, '..', 'store', 'assets', 'Square150x150Logo.scale-200.png')
  assert.ok(existsSync(tile), '缺少 300×300 磁贴图标')
  const tb = readFileSync(tile)
  assert.equal(tb.readUInt32BE(16), 300, '磁贴图标宽度不是 300')
  assert.equal(tb.readUInt32BE(20), 300, '磁贴图标高度不是 300')
})

test('截图说明文档覆盖每张截图且描述不超 200 字符', () => {
  const dir = join(here, '..', 'store', 'listing', 'screenshots')
  const shots = readdirSync(dir).filter((f) => f.endsWith('.png') && !f.includes('超级英雄图'))
  const doc = read('store/listing/截图说明.md')

  // 逐张截图都要有对应的说明段落
  for (const f of shots) {
    const base = f.replace(/\.png$/, '')
    assert.ok(doc.includes(base), `截图说明未覆盖：${f}`)
  }

  // 说明文字长度限制：抽取所有围栏代码块，逐块检查字符数
  const blocks = [...doc.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1].trim())
  assert.ok(blocks.length >= shots.length, '截图说明段落数量不足')
  for (const b of blocks) {
    assert.ok(b.length <= 200, `截图说明超过 200 字符（当前 ${b.length}）：${b.slice(0, 30)}…`)
  }

  // 审核重点页必须单独配说明
  assert.ok(doc.includes('隐私与数据'), '截图说明未覆盖「隐私与数据」页（审核重点）')
})

test('受限功能说明覆盖 runFullTrust 审批要点且与包清单一致', () => {
  const doc = read('store/listing/受限功能说明.md')

  // 必须解释「为什么需要」和「如何使用」——这正是微软要的两个问题
  assert.ok(doc.includes('为什么必须使用 runFullTrust'), '未解释为何需要 runFullTrust')
  assert.ok(doc.includes('如何在产品中使用'), '未说明如何在产品中使用')
  assert.ok(doc.includes('完全信任'), '未说明完全信任进程这一前提')

  // 桌面应用的三大真实用途，缺一审核都会追问
  assert.ok(doc.includes('DPAPI'), '未说明 DPAPI 本地凭据加密')
  assert.ok(doc.includes('双向同步'), '未说明本地目录读写与双向同步')
  assert.ok(doc.includes('对话框'), '未说明文件选择/保存对话框')

  // 必须有的否定性声明，降低审核疑虑
  assert.ok(doc.includes('不采集'), '未声明不采集用户数据')
  assert.ok(doc.includes('管理员权限'), '未声明不请求管理员权限')
  assert.ok(doc.includes('broadFileSystemAccess'), '未说明刻意不声明 broadFileSystemAccess')

  // 中英双语文案都要在
  assert.ok(doc.includes('English') || doc.includes('英文说明'), '缺少英文备用文案')

  // 与包清单/配置保持一致：runFullTrust 必须保留
  const cfg = JSON.parse(read('store/store.config.json'))
  assert.ok(
    (cfg.capabilities || []).includes('runFullTrust'),
    'store.config.json 缺少 runFullTrust —— 桌面应用移除后启动即被沙箱拦截'
  )
  const manifest = read('store/manifest/AppxManifest.xml')
  assert.ok(manifest.includes('runFullTrust'), 'AppxManifest.xml 缺少 runFullTrust 声明')
  assert.ok(
    !/<(rescap:)?Capability[^>]*broadFileSystemAccess/.test(manifest),
    'AppxManifest.xml 不应声明 broadFileSystemAccess（会徒增审核负担）'
  )

  // 上架清单要指向这份说明，避免审核时找不到
  const checklist = read('store/docs/上架清单.md')
  assert.ok(checklist.includes('受限功能'), '上架清单未提及受限功能用途说明')
  assert.ok(checklist.includes('受限功能说明.md'), '上架清单未链接受限功能说明文档')
})

test('仓库内不残留指向临时目录的失效路径', () => {
  // .tmp-cdp/ 是工作区的一次性目录，不在仓库内 —— 文档或脚本引用它
  // 会让「换台机器按文档操作」直接失败（路径不存在）。
  const tracked = execSync('git ls-files', { cwd: join(here, '..'), encoding: 'utf-8' })
    .split('\n')
    .filter(Boolean)

  const offenders: string[] = []
  for (const f of tracked) {
    if (!/\.(md|mjs|cjs|ts|json|yml|sh)$/.test(f)) continue
    // 排除本测试文件自身（断言字符串里就含 .tmp-cdp 字面量）
    if (f === 'tests/storeMaterials.test.ts') continue
    const p = join(here, '..', f)
    if (!existsSync(p)) continue
    const text = read(f)
    if (text.includes('.tmp-cdp')) offenders.push(f)
  }
  assert.equal(
    offenders.length,
    0,
    `以下文件仍引用不存在的临时目录 .tmp-cdp/：${offenders.join(', ')}`
  )
})

test('UI 自检脚本存在且不含硬编码绝对路径', () => {
  const p = 'store/scripts/verify/ui-check.mjs'
  assert.ok(existsSync(join(here, '..', p)), `缺少 UI 自检脚本 ${p}`)
  const text = read(p)

  // 硬编码绝对路径会让脚本在别的机器上直接失效
  assert.ok(
    !/E:[/\\]data[/\\]workbuddy/.test(text),
    `${p} 含硬编码绝对路径，换机器即失效`
  )

  // 期望版本号必须从 package.json 读取，不能写死
  assert.ok(text.includes('package.json'), `${p} 未从 package.json 读取期望版本号`)
  assert.ok(
    !/v\d+\.\d+\.\d+/.test(text.replace(/v\$\{pkg\.version\}/g, '')),
    `${p} 写死了版本号常量，升版后会误报`
  )

  // 检查项齐全
  for (const item of ['version', 'copyright', 'email', 'render', 'tray']) {
    assert.ok(text.includes(`async ${item}(`), `${p} 缺少检查项 ${item}`)
  }
})
