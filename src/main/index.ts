// 主进程入口
import { app, BrowserWindow, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { initDb } from './core/store/db'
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
    title: '云枢 CloudNexus — 多云对象存储管理客户端',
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

  // 外部链接走系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // 初始化本地存储（需求 7.6.2：账号配置本地存储）
  initDb(app.getPath('userData'))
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
