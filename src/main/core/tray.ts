// 系统托盘（Windows 右下角「通知区域」图标栏）
//
// 为什么需要托盘：定时同步调度器、目录文件监听等后台任务在主窗口关闭后仍需继续运行，
// 因此窗口的「关闭」按钮改为最小化到托盘（行为由设置项 closeToTray 控制），
// 真正退出走托盘菜单里的「退出」。
import { app, BrowserWindow, Menu, Tray, nativeImage, shell, type NativeImage } from 'electron'
import { APP_NAME, APP_NAME_EN, COPYRIGHT, FEEDBACK_EMAIL } from '@shared/appInfo'
import { assertSafeMailtoUrl } from '@shared/urlPolicy'
import { appIconPath } from './appIcon'
import { logger } from './logging/logger'

let tray: Tray | null = null
/** 菜单工厂：窗口显隐变化后据此重建菜单（文案随显隐切换） */
let menuFactory: (() => Menu) | null = null

/**
 * 构造托盘图标。
 * Windows 通知区域在不同 DPI 下需要 16/20/24/32 多种尺寸，
 * 这里一次注册多份 representation，系统按缩放比自动选取，避免图标发虚。
 */
function buildTrayIcon(): NativeImage {
  const base = nativeImage.createFromPath(appIconPath())
  if (base.isEmpty()) return base
  const icon = nativeImage.createEmpty()
  for (const size of [16, 20, 24, 32]) {
    icon.addRepresentation({
      width: size,
      height: size,
      scaleFactor: 1,
      buffer: base.resize({ width: size, height: size, quality: 'best' }).toPNG()
    })
  }
  return icon
}

/** 托盘回调 */
export interface TrayCallbacks {
  /** 打开「关于」对话框（主进程转发事件给渲染层） */
  onAbout: () => void
  /** 真正退出应用 */
  onQuit: () => void
}

/** 主窗口是否可见（托盘菜单文案据此切换） */
function isWindowVisible(win: BrowserWindow | null): boolean {
  return !!win && !win.isDestroyed() && win.isVisible()
}

/** 显示并聚焦主窗口 */
export function showWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** 显示 / 隐藏主窗口（托盘单击行为） */
export function toggleWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  if (isWindowVisible(win)) {
    win.hide()
  } else {
    showWindow(win)
  }
}

/** 用系统默认邮件客户端打开反馈邮箱 */
function openFeedbackMail(): void {
  const url = `mailto:${FEEDBACK_EMAIL}`
  try {
    assertSafeMailtoUrl(url)
    void shell.openExternal(url)
  } catch {
    // 理论上不会触发：地址来自常量；真触发了也只是不打开邮件客户端
  }
}

/** 构建托盘菜单 */
function buildMenu(getWindow: () => BrowserWindow | null, cb: TrayCallbacks): Menu {
  const visible = isWindowVisible(getWindow())
  return Menu.buildFromTemplate([
    { label: visible ? '隐藏主窗口' : '显示主窗口', click: () => toggleWindow(getWindow()) },
    { type: 'separator' },
    { label: `关于 ${APP_NAME} ${APP_NAME_EN}`, click: () => cb.onAbout() },
    { label: `问题反馈（${FEEDBACK_EMAIL}）`, click: () => openFeedbackMail() },
    { type: 'separator' },
    // 版权声明以禁用项形式常驻托盘菜单
    { label: COPYRIGHT, enabled: false },
    { type: 'separator' },
    { label: '退出', click: () => cb.onQuit() }
  ])
}

/** 创建托盘图标（必须在 app ready 之后调用） */
export function createTray(getWindow: () => BrowserWindow | null, cb: TrayCallbacks): Tray {
  destroyTray()
  menuFactory = () => buildMenu(getWindow, cb)
  const icon = buildTrayIcon()
  if (icon.isEmpty()) {
    logger.warn('tray', `托盘图标缺失或不可用：${appIconPath()}`)
  }
  tray = new Tray(icon)
  // tooltip 支持换行：悬停托盘图标即可看到版本与版权
  tray.setToolTip(`${APP_NAME} ${APP_NAME_EN} v${app.getVersion()}\n${COPYRIGHT}`)
  // 不用 setContextMenu：那会让左键点击也弹出菜单，与「左键切换窗口」冲突。
  // 改为左键切换显隐、右键手动弹出菜单（Windows 托盘应用惯例）。
  tray.on('click', () => toggleWindow(getWindow()))
  tray.on('double-click', () => showWindow(getWindow()))
  tray.on('right-click', () => {
    if (!tray || tray.isDestroyed() || !menuFactory) return
    tray.popUpContextMenu(menuFactory())
  })
  return tray
}

/** 销毁托盘（退出时调用，释放资源） */
export function destroyTray(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
  menuFactory = null
}
