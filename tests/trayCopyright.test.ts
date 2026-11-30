// 系统托盘 + 版权与反馈信息契约（防回归）
//
// 背景：本次新增了三类能力 ——
//   1. Windows 右下角通知区域（托盘）常驻图标，关闭窗口改为最小化到托盘
//   2. 版权声明（Copyright © 2026 查文文）落到关于框 / 页脚 / 托盘菜单
//   3. 问题反馈邮箱 wenwenzha@outlook.com（mailto 唤起邮件客户端）
//
// 这些信息分散在主进程、渲染层、构建配置三处，极易各写各的导致口径漂移，
// 因此用测试把「唯一来源 + 呈现位置 + 安全策略」三条不变量锁死。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import {
  APP_ID,
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT,
  COPYRIGHT_SHORT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO
} from '../src/shared/appInfo'
import { isSafeExternalUrl, isSafeMailtoUrl } from '../src/shared/urlPolicy'
import { IPC_EVENTS, isAllowedEvent } from '../src/shared/ipcChannels'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string): string => readFileSync(join(here, '..', p), 'utf-8')

// ---------------------------------------------------------------- 版权与反馈信息

test('版权声明格式正确且来源唯一', () => {
  assert.equal(COPYRIGHT, 'Copyright © 2026 查文文')
  assert.equal(COPYRIGHT_SHORT, '© 2026 查文文')
  assert.ok(COPYRIGHT.includes('2026'), '版权声明缺少年份')
  assert.ok(COPYRIGHT.includes('查文文'), '版权声明缺少持有者')
})

test('问题反馈邮箱与 mailto 链接一致', () => {
  assert.equal(FEEDBACK_EMAIL, 'wenwenzha@outlook.com')
  assert.equal(FEEDBACK_MAILTO, `mailto:${FEEDBACK_EMAIL}`)
})

test('关于对话框同时展示版权与问题反馈邮箱', () => {
  const src = read('src/renderer/src/components/AboutDialog.vue')
  assert.ok(src.includes('{{ COPYRIGHT }}'), '关于对话框未展示版权声明')
  assert.ok(src.includes('FEEDBACK_EMAIL'), '关于对话框未展示问题反馈邮箱')
  assert.ok(src.includes('FEEDBACK_MAILTO'), '关于对话框未提供发邮件入口')
})

test('欢迎页与总览页页脚展示版权', () => {
  const welcome = read('src/renderer/src/views/WelcomeView.vue')
  const overview = read('src/renderer/src/views/OverviewView.vue')
  assert.ok(welcome.includes('COPYRIGHT_SHORT'), '欢迎页未展示版权')
  assert.ok(welcome.includes('FEEDBACK_EMAIL'), '欢迎页未展示问题反馈邮箱')
  assert.ok(overview.includes('COPYRIGHT_SHORT'), '总览页页脚未展示版权')
})

// ---------------------------------------------------------------- mailto 安全策略

test('合法的 mailto 通过外部链接安全策略', () => {
  assert.ok(isSafeMailtoUrl(FEEDBACK_MAILTO), '反馈邮箱的 mailto 被拦截')
  assert.ok(isSafeExternalUrl(FEEDBACK_MAILTO), 'mailto 未被纳入外部链接放行范围')
})

test('mailto 拒绝邮件头注入（CR/LF）', () => {
  assert.ok(
    !isSafeMailtoUrl('mailto:a@b.com?subject=x\r\nBcc:victim@evil.com'),
    'mailto 允许 CR/LF 注入，存在邮件头注入风险'
  )
  assert.ok(!isSafeMailtoUrl('mailto:a@b.com\n'), 'mailto 允许换行')
})

test('mailto 拒绝非 mailto 协议与非法邮箱', () => {
  assert.ok(!isSafeMailtoUrl('https://evil.com'), '非 mailto 协议被放行')
  assert.ok(!isSafeMailtoUrl('mailto:not-an-email'), '非法邮箱地址被放行')
  assert.ok(!isSafeMailtoUrl('javascript:alert(1)'), 'javascript: 协议被放行')
})

// ---------------------------------------------------------------- IPC 事件白名单

test('托盘「关于」事件已登记到渲染层事件白名单', () => {
  assert.ok(IPC_EVENTS.includes('app:tray-about'), 'app:tray-about 未登记')
  assert.ok(isAllowedEvent('app:tray-about'), 'app:tray-about 未被放行')
  assert.ok(!isAllowedEvent('app:not-registered'), '未登记的事件通道被放行')
})

test('渲染层订阅的事件通道全部在白名单内（否则 preload 会拒绝订阅）', () => {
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
  assert.ok(files.length > 0, '未扫描到渲染层源文件')
  const used = new Set<string>()
  for (const f of files) {
    const src = readFileSync(f, 'utf-8')
    for (const m of src.matchAll(/subscribe\(\s*'([^']+)'/g)) used.add(m[1])
  }
  assert.ok(used.size > 0, '未扫描到任何 subscribe 调用')
  for (const ch of used) {
    assert.ok(isAllowedEvent(ch), `事件通道未登记到白名单：${ch}`)
  }
})

test('渲染层订阅了托盘「关于」事件以打开关于对话框', () => {
  const src = read('src/renderer/src/App.vue')
  assert.ok(src.includes("subscribe('app:tray-about'"), 'App.vue 未订阅托盘关于事件')
  assert.ok(src.includes('store.aboutOpen = true'), 'App.vue 未在托盘关于事件中打开关于对话框')
})

// ---------------------------------------------------------------- 托盘行为

test('默认关闭窗口时最小化到托盘', () => {
  assert.equal(DEFAULT_SETTINGS.closeToTray, true, 'closeToTray 默认应为 true')
})

test('主进程创建托盘并注册关闭到托盘行为', () => {
  const src = read('src/main/index.ts')
  assert.ok(src.includes('createTray('), '主进程未创建托盘')
  assert.ok(src.includes('destroyTray()'), '主进程退出时未销毁托盘')
  assert.ok(src.includes('app.setAppUserModelId(APP_ID)'), '未设置 Windows AppUserModelID')
  assert.ok(
    src.includes('e.preventDefault()'),
    '关闭窗口时未拦截（未实现最小化到托盘）'
  )
  assert.ok(src.includes('closeToTray'), '主进程未按设置项决定关闭行为')
})

test('托盘菜单含显示/隐藏、关于、问题反馈、版权与退出', () => {
  const src = read('src/main/core/tray.ts')
  assert.ok(src.includes('new Tray('), '未创建 Tray 实例')
  assert.ok(src.includes('显示主窗口') && src.includes('隐藏主窗口'), '托盘菜单缺少显示/隐藏主窗口项')
  assert.ok(src.includes('关于'), '托盘菜单缺少「关于」项')
  assert.ok(src.includes('问题反馈'), '托盘菜单缺少「问题反馈」项')
  assert.ok(src.includes('COPYRIGHT'), '托盘菜单未展示版权声明')
  assert.ok(src.includes("label: '退出'"), '托盘菜单缺少「退出」项')
  assert.ok(src.includes('right-click'), '未绑定右键弹出菜单')
  assert.ok(
    !src.includes('setContextMenu('),
    '使用了 setContextMenu：会导致左键点击也弹出菜单，与左键切换窗口冲突'
  )
})

test('托盘图标走 appIcon 解析，且图标文件在打包后可被 nativeImage 读到', () => {
  const traySrc = read('src/main/core/tray.ts')
  assert.ok(traySrc.includes('appIconPath()'), '托盘图标未走 appIcon 解析')
  const iconSrc = read('src/main/core/appIcon.ts')
  // nativeImage 的解码器读不了 asar 虚拟路径，必须优先取 resources 下的副本
  assert.ok(
    iconSrc.includes("join(process.resourcesPath, 'icon.png')"),
    'appIcon 未优先使用 resourcesPath 下的图标（打包后托盘会无图标）'
  )
  const yml = read('electron-builder.yml')
  assert.ok(yml.includes('extraResources'), 'electron-builder 未配置 extraResources')
  assert.ok(
    /extraResources:[\s\S]*?from: build\/icon\.png[\s\S]*?to: icon\.png/.test(yml),
    'extraResources 未把 build/icon.png 复制为 resources/icon.png'
  )
  assert.ok(yml.includes('build/icon.png'), 'electron-builder 未纳入 build/icon.png')
})

test('二次启动唤醒已有实例（托盘常驻后双击 exe 不应静默退出）', () => {
  const src = read('src/main/index.ts')
  assert.ok(src.includes('second-instance'), '未处理 second-instance 事件')
  assert.ok(src.includes('showWindow(win)'), 'second-instance 未唤醒主窗口')
})

// ---------------------------------------------------------------- 构建配置一致性

test('APP_ID 与 electron-builder 的 appId 一致（任务栏分组依赖）', () => {
  const yml = read('electron-builder.yml')
  const m = yml.match(/^appId:\s*(\S+)/m)
  assert.ok(m, 'electron-builder.yml 未配置 appId')
  assert.equal(m![1], APP_ID, 'APP_ID 与 electron-builder.yml 的 appId 不一致')
})

test('exe 文件属性中的版权信息正确', () => {
  const yml = read('electron-builder.yml')
  const m = yml.match(/^copyright:\s*(.+)$/m)
  assert.ok(m, 'electron-builder.yml 未配置 copyright')
  assert.ok(m![1].includes('2026') && m![1].includes('查文文'), `版权信息不完整：${m![1]}`)
})

test('应用名称常量未被改动', () => {
  assert.equal(APP_NAME, '云枢')
  assert.equal(APP_NAME_EN, 'CloudNexus')
})

test('文档中的反馈邮箱与常量一致（防止换邮箱时文档漏改）', () => {
  // 反馈邮箱在代码里是常量、在文档里是字面量 —— 两边各写各的极易漂移
  //（应用里显示新邮箱、隐私政策里还是旧邮箱，商店审核会判为元数据不符）。
  // 这里从文档里把邮箱全部抽出来，要求与常量完全一致。
  const DOCS = [
    'PRIVACY.md',
    'README.md',
    'docs/使用文档.md',
    'docs/技术实现文档.md',
    'store/listing/更新说明.md'
  ]
  // 要求 @ 后有 TLD，避免误抓 @shared/xxx、@types/xxx 这类代码标识
  const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
  for (const f of DOCS) {
    const found = [...read(f).matchAll(EMAIL_RE)].map((m) => m[0])
    assert.ok(found.length > 0, `${f} 中未找到反馈邮箱`)
    for (const mail of found) {
      assert.equal(mail, FEEDBACK_EMAIL, `${f} 中的邮箱与常量不一致：${mail}`)
    }
  }
})
