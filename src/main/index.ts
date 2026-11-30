// 主进程入口
import { app, BrowserWindow, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { initDb } from './core/store/db'
import { preloadCredentials } from './core/store/accounts'
import { recoverInterrupted } from './core/store/transferTasks'
import { getSettings } from './core/store/settings'
import { setTaskEventListener } from './core/transfer/taskEvents'
import { UploadManager } from './core/transfer/uploadManager'
import { DownloadManager } from './core/transfer/downloadManager'
import { SyncEngine } from './core/sync/syncEngine'
import { SyncScheduler } from './core/sync/scheduler'
import { SyncWatcher } from './core/sync/watcher'
import { registerIpc, applyProxySettings } from './ipc'
import { invalidateAllDrivers } from './core/drivers/registry'
import { isSafeExternalUrl } from '@shared/urlPolicy'
import { APP_NAME, APP_NAME_EN, appTitle } from '@shared/appInfo'
import { initLogger, logger } from './core/logging/logger'
import { errText } from './core/drivers/util'

// 崩溃兜底（审计 P1-15）：异常必须留痕，不能静默消失
process.on('uncaughtException', (err) => {
  logger.error('main', `未捕获异常：${errText(err)}`, err?.stack)
  app.exit(1)
})
process.on('unhandledRejection', (reason) => {
  logger.error('main', `未处理的 Promise 拒绝：${errText(reason)}`)
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let win: BrowserWindow | null = null

function createWindow(): void {
  const iconPath = join(app.getAppPath(), 'build', 'icon.png')
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    title: appTitle(app.getVersion()),
    icon: existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.on('ready-to-show', () => win?.show())

  // 外部链接走系统浏览器：复用与 app:openExternal 同一套策略（仅 http/https，拒绝内网地址）
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  // 初始化本地存储（需求 7.6.2：账号配置本地存储）
  initDb(app.getPath('userData'))
  // 文件日志（审计 P1-15）：与 logLevel 设置打通
  initLogger(join(app.getPath('userData'), 'logs'), getSettings().logLevel)
  logger.info(
    'main',
    `${APP_NAME} ${APP_NAME_EN} v${app.getVersion()} 启动（Electron ${process.versions.electron} / Node ${process.versions.node}）`
  )
  // 预热凭据缓存：safeStorage 异步解密须在 app ready 后进行，
  // 解密结果常驻内存，供驱动创建等同步路径直接读取
  await preloadCredentials()
  // 重启恢复：中断任务置回 pending（带 checkpoint 续传，需求 7.2.2）
  recoverInterrupted()

  const uploadManager = new UploadManager(getSettings)
  const downloadManager = new DownloadManager(getSettings)

  // 同步引擎 + 回收站（软删除，需求 6.5.4）+ 过期清理
  const syncEngine = new SyncEngine(join(app.getPath('userData'), 'recycle'))
  void syncEngine.purgeRecycleBin(getSettings().syncRecycleBinDays)

  // 二期：定时同步调度器（启动补跑）+ 文件监听服务
  const scheduler = new SyncScheduler(syncEngine)
  const watcher = new SyncWatcher(syncEngine)

  setTaskEventListener((channel, payload) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send(channel, payload)
    }
  })

  registerIpc({
    uploadManager,
    downloadManager,
    syncEngine,
    watcher,
    recycleDir: join(app.getPath('userData'), 'recycle')
  })
  // 应用启动时代理落地（Chromium 会话层）
  void applyProxySettings(getSettings().proxy)
  watcher.syncAll()
  scheduler.start()

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  invalidateAllDrivers()
  if (process.platform !== 'darwin') app.quit()
})
