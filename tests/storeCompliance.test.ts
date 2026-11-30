// Microsoft Store 上架合规契约（防回归）
//
// 背景：应用要提交 Microsoft Store，必须满足商店策略中的硬性条款，
// 其中最容易在后续迭代中被改回去的几条是：
//   · 策略 10.1.1 元数据准确 —— 不得出现「内部工具」「仅限内部使用」等与公开上架矛盾的措辞
//   · 策略 10.5.1 隐私政策     —— Win32/桌面桥接类应用**始终**需要可访问的隐私政策（应用内也要有入口）
//   · 策略 10.2.7 彻底删除数据 —— 必须让用户能删除本地数据
//   · MSIX 包身份规则         —— 包内不得自定义 AUMID（微软明文禁止）
//   · 无障碍（清单要求键盘与屏幕阅读器可测）—— 纯图标按钮必须有 aria-label
//
// 这里把「应用内呈现」与「主进程行为」两条链路的不变量锁死。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import {
  APP_ID,
  LICENSE_NAME,
  MIN_WINDOWS_BUILD,
  MIN_WINDOWS_LABEL,
  PLATFORM_LABEL,
  PRIVACY_POLICY_URL,
  SUPPORT_URL
} from '../src/shared/appInfo'
import { isAllowedChannel, IPC_CHANNELS } from '../src/shared/ipcChannels'
import { isSafeExternalUrl } from '../src/shared/urlPolicy'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string): string => readFileSync(join(here, '..', p), 'utf-8')

/** 收集渲染层全部源文件 */
function rendererFiles(): string[] {
  const dir = join(here, '../src/renderer/src')
  const files: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|vue)$/.test(e.name)) files.push(p)
    }
  }
  walk(dir)
  return files
}

// ---------------------------------------------------------------- 策略 10.1.1 元数据准确

test('应用内不得出现与公开上架矛盾的「内部工具 / 仅限内部使用」措辞', () => {
  for (const f of rendererFiles()) {
    const src = readFileSync(f, 'utf-8')
    assert.ok(!src.includes('内部工具'), `${f} 仍含「内部工具」措辞`)
    assert.ok(!src.includes('仅限内部使用'), `${f} 仍含「仅限内部使用」措辞`)
    assert.ok(!src.includes('仅限内部'), `${f} 仍含「仅限内部」措辞`)
  }
})

test('许可证标识为 MIT，且未附加额外使用限制', () => {
  assert.equal(LICENSE_NAME, 'MIT')
  const about = read('src/renderer/src/components/AboutDialog.vue')
  assert.ok(about.includes('LICENSE_NAME'), '关于对话框未展示许可证标识')
  assert.ok(!/许可：\{\{ LICENSE_NAME \}\}[^<]*仅限/.test(about), '关于对话框的许可证声明附加了使用限制')
})

// ---------------------------------------------------------------- 策略 10.5.1 隐私政策

test('隐私政策与支持网址均为可公开访问的 https 地址', () => {
  assert.ok(PRIVACY_POLICY_URL.startsWith('https://'), '隐私政策地址不是 https')
  assert.ok(SUPPORT_URL.startsWith('https://'), '支持地址不是 https')
  assert.ok(isSafeExternalUrl(PRIVACY_POLICY_URL), '隐私政策地址未通过外链安全策略')
  assert.ok(isSafeExternalUrl(SUPPORT_URL), '支持地址未通过外链安全策略')
})

test('关于对话框提供隐私政策入口（策略 10.5.1）', () => {
  const src = read('src/renderer/src/components/AboutDialog.vue')
  assert.ok(src.includes('PRIVACY_POLICY_URL'), '关于对话框未提供隐私政策入口')
  assert.ok(src.includes('隐私政策'), '关于对话框未标注隐私政策')
})

test('设置页提供隐私政策入口、数据目录与清除数据能力', () => {
  const src = read('src/renderer/src/views/SettingsView.vue')
  assert.ok(src.includes('PRIVACY_POLICY_URL'), '设置页未提供隐私政策入口')
  assert.ok(src.includes("app:openUserData"), '设置页未提供打开数据目录入口')
  assert.ok(src.includes("app:clearLocalData"), '设置页未提供清除本地数据入口')
  assert.ok(src.includes('清除本地数据'), '设置页未标注清除本地数据')
})

test('欢迎页与总览页展示平台声明与隐私政策入口', () => {
  const welcome = read('src/renderer/src/views/WelcomeView.vue')
  const overview = read('src/renderer/src/views/OverviewView.vue')
  assert.ok(welcome.includes('PLATFORM_LABEL'), '欢迎页未使用统一的平台声明')
  assert.ok(welcome.includes('PRIVACY_POLICY_URL'), '欢迎页未提供隐私政策入口')
  assert.ok(overview.includes('PLATFORM_LABEL'), '总览页未使用统一的平台声明')
  assert.ok(overview.includes('PRIVACY_POLICY_URL'), '总览页未提供隐私政策入口')
})

test('平台声明与最低系统版本常量一致（策略 10.1.1 / 10.4.1）', () => {
  assert.ok(MIN_WINDOWS_BUILD >= 19045, `最低版本 ${MIN_WINDOWS_BUILD} 低于 Chromium 156 的实际要求`)
  assert.ok(PLATFORM_LABEL.includes(MIN_WINDOWS_LABEL), '平台声明未包含最低系统版本描述')
  assert.ok(PLATFORM_LABEL.includes('x64'), '平台声明未标注架构')
})

// ---------------------------------------------------------------- 策略 10.2.7 彻底删除数据

test('主进程提供清除本地数据的实现，并覆盖全部本地数据表', () => {
  const src = read('src/main/core/store/dataControl.ts')
  for (const t of ['accounts', 'settings', 'transfer_tasks', 'sync_tasks', 'sync_snapshots', 'sync_logs']) {
    assert.ok(src.includes(`'${t}'`), `清除本地数据未覆盖数据表 ${t}`)
  }
  assert.ok(src.includes('clearCredentialCache'), '清除本地数据未清理内存凭据缓存')
})

test('运行环境信息与数据管理通道已登记到 IPC 白名单', () => {
  for (const ch of ['app:runtimeInfo', 'app:openUserData', 'app:clearLocalData']) {
    assert.ok(IPC_CHANNELS.includes(ch as never), `${ch} 未登记到 IPC 白名单`)
    assert.ok(isAllowedChannel(ch), `${ch} 未被放行`)
  }
})

// ---------------------------------------------------------------- MSIX 包身份规则

test('MSIX 包内不得自定义 AUMID（微软明文禁止自定义包身份 AUMID）', () => {
  const runtime = read('src/main/core/runtime.ts')
  assert.ok(
    runtime.includes('process.windowsStore'),
    '运行环境判定未使用 Electron 的 process.windowsStore'
  )
  const main = read('src/main/index.ts')
  assert.ok(main.includes('isStorePackage()'), '主进程未按 MSIX 包身份判定')
  assert.ok(
    /if \(!storePackage\) \{\s*app\.setAppUserModelId\(APP_ID\)/.test(main),
    'setAppUserModelId 未限定在非 MSIX 环境调用'
  )
})

test('APP_ID 不含内部性质描述，且与构建配置一致', () => {
  assert.ok(!/internal/i.test(APP_ID), `APP_ID 含内部性质描述：${APP_ID}`)
  const yml = read('electron-builder.yml')
  const m = yml.match(/^appId:\s*(\S+)/m)
  assert.ok(m, 'electron-builder.yml 未配置 appId')
  assert.equal(m![1], APP_ID, 'APP_ID 与 electron-builder.yml 的 appId 不一致')
})

// ---------------------------------------------------------------- 无障碍：图标按钮可被屏幕阅读器识别

test('渲染层所有纯图标按钮均带 aria-label', () => {
  const offenders: string[] = []
  for (const f of rendererFiles()) {
    if (!f.endsWith('.vue')) continue
    const src = readFileSync(f, 'utf-8')
    // 只看自闭合的图标按钮：没有文本内容可被读屏朗读
    for (const m of src.matchAll(/<el-button\b[^>]*:icon=[^>]*\/>/g)) {
      if (!m[0].includes('aria-label')) {
        offenders.push(`${f}: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`)
      }
    }
  }
  assert.deepEqual(offenders, [], `以下纯图标按钮缺少 aria-label：\n${offenders.join('\n')}`)
})
