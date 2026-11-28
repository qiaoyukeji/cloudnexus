// IPC 全量接线（主进程 handlers）
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { IpcResult, ObjectMeta, RecycleEntry } from '@shared/types'
import { createDriver, getDriver, invalidateDriver } from './core/drivers/registry'
import { errText, mimeFromExt, runWithConcurrency, streamToBuffer, toLongPath } from './core/drivers/util'
import {
  clearRecycle,
  deleteRecycleEntries,
  listRecycle,
  restoreRecycleEntry
} from './core/recycle/recycleBin'
import {
  createAccount,
  deleteAccount,
  getAccount,
  getDecryptedCredentials,
  listAccounts,
  updateAccount
} from './core/store/accounts'
import { getSettings, updateSettings } from './core/store/settings'
import type { DownloadManager } from './core/transfer/downloadManager'
import type { UploadManager } from './core/transfer/uploadManager'
import {
  listTasks,
  removeTasks
} from './core/store/transferTasks'
import {
  createSyncTask,
  deleteSyncTask,
  getSyncTask,
  listRunLogs,
  listSyncTasks,
  updateSyncTask
} from './core/store/syncStore'
import { DEFAULT_EXCLUDES, PathFilter, wildcardToRegExp } from './core/sync/filters'
import { buildAccountBundle, parseAccountBundle } from './core/store/accountTransfer'
import type { SyncEngine } from './core/sync/syncEngine'
import type { SyncWatcher } from './core/sync/watcher'

export interface IpcContext {
  uploadManager: UploadManager
  downloadManager: DownloadManager
  syncEngine: SyncEngine
  watcher: SyncWatcher
  recycleDir: string
}

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

/** 应用代理到 Electron 会话（Chromium 网络栈；SDK 的 Node 直连请求不受影响，见技术文档已知限制） */
export async function applyProxySettings(proxy?: string): Promise<void> {
  try {
    await session.defaultSession.setProxy(
      proxy && proxy.trim() ? { mode: 'fixed_servers', proxyRules: proxy.trim() } : { mode: 'direct' }
    )
  } catch (e) {
    console.error('代理设置失败:', errText(e))
  }
}

function fail(error: unknown): IpcResult<never> {
  return { ok: false, error: errText(error) }
}

export function registerIpc(ctx: IpcContext): void {
  const handle = (channel: string, fn: (payload: any) => Promise<unknown> | unknown): void => {
    ipcMain.handle(channel, async (_e, payload) => {
      try {
        return ok(await fn(payload))
      } catch (e) {
        return fail(e)
      }
    })
  }

  // ---------- 账号 ----------
  handle('accounts:list', () => listAccounts())
  handle('accounts:create', (p) => createAccount(p))
  handle('accounts:update', (p: { id: string; patch: Parameters<typeof updateAccount>[1] }) => {
    // 编辑语义：凭据字段留空 = 保持原值（避免部分更新丢失其他字段）
    if (p.patch.credentials) {
      const old = getDecryptedCredentials(p.id)
      if (old) {
        const incoming = p.patch.credentials as unknown as Record<string, unknown>
        const prev = old as unknown as Record<string, unknown>
        for (const k of Object.keys(incoming)) {
          const v = incoming[k]
          if (v === undefined || v === '') incoming[k] = prev[k]
        }
      }
    }
    updateAccount(p.id, p.patch)
    invalidateDriver(p.id)
    return true
  })
  handle('accounts:delete', (p: { id: string }) => {
    deleteAccount(p.id)
    invalidateDriver(p.id)
    return true
  })
  handle('accounts:test', (p) => {
    const driver = createDriver(p.credentials)
    return driver.listBuckets()
  })

  // ---------- Bucket / 对象 ----------
  handle('buckets:list', (p: { accountId: string }) => getDriver(p.accountId).listBuckets())

  handle('objects:list', (p: { accountId: string; bucket: string; prefix: string; token?: string }) =>
    getDriver(p.accountId).listObjects(p.bucket, {
      prefix: p.prefix || undefined,
      delimiter: '/',
      maxKeys: 500,
      continuationToken: p.token
    })
  )

  handle('objects:mkdir', (p: { accountId: string; bucket: string; key: string }) =>
    getDriver(p.accountId).createFolder(p.bucket, p.key)
  )

  handle('objects:copy', (p: { accountId: string; bucket: string; srcKey: string; dstKey: string }) =>
    getDriver(p.accountId).copyObject(p.bucket, p.srcKey, p.dstKey)
  )

  handle('objects:move', async (p: { accountId: string; bucket: string; srcKey: string; dstKey: string }) => {
    const d = getDriver(p.accountId)
    await d.copyObject(p.bucket, p.srcKey, p.dstKey)
    await d.deleteObject(p.bucket, p.srcKey)
    return true
  })

  handle('objects:delete', (p: { accountId: string; bucket: string; keys: string[] }) =>
    getDriver(p.accountId).deleteObjects(p.bucket, p.keys)
  )

  handle('objects:restore', (p: { accountId: string; bucket: string; key: string; days: number }) =>
    getDriver(p.accountId).restoreArchiveObject?.(p.bucket, p.key, p.days ?? 1)
  )

  handle('objects:restoreState', (p: { accountId: string; bucket: string; key: string }) =>
    getDriver(p.accountId).getRestoreState?.(p.bucket, p.key) ?? 'None'
  )

  handle('objects:tempUrl', (p: { accountId: string; bucket: string; key: string; ttlSeconds: number }) =>
    getDriver(p.accountId).generateTemporaryUrl(p.bucket, p.key, p.ttlSeconds)
  )

  handle('objects:bucketStat', (p: { accountId: string; bucket: string }) =>
    getDriver(p.accountId).getBucketStat?.(p.bucket) ?? null
  )

  /** Bucket 默认/绑定下载域名（右栏直链自动拼接） */
  handle('objects:defaultDomain', async (p: { accountId: string; bucket: string }) =>
    (await getDriver(p.accountId).getDefaultDomain?.(p.bucket)) ?? undefined
  )

  handle('objects:multipartList', (p: { accountId: string; bucket: string }) =>
    getDriver(p.accountId).listMultipartUploads?.(p.bucket) ?? []
  )

  handle('objects:multipartAbort', (p: { accountId: string; bucket: string; key: string; uploadId: string }) =>
    getDriver(p.accountId).abortMultipartUpload?.(p.bucket, p.key, p.uploadId)
  )

  // ---------- 二期：预览 / 批量外链 ----------

  /** 简易预览（需求 6.2.5）：图片 ≤10MB 全量流式下载渲染；文本 Range 前 64KB + 编码自适应；归档需先恢复 */
  handle('objects:preview', async (p: { accountId: string; bucket: string; key: string }) => {
    const driver = getDriver(p.accountId)
    const meta = await driver.headObject(p.bucket, p.key)
    const base = {
      kind: 'unsupported' as const,
      size: meta.size,
      mimeType: meta.mimeType,
      storageClass: meta.storageClass,
      restoreState: meta.restoreState
    }
    if ((meta.storageClass === 'Archive' || meta.storageClass === 'DeepArchive') && meta.restoreState !== 'Restored') {
      return base
    }
    // MIME 兜底：厂商未返回 Content-Type 时按扩展名推断（又拍云 S3 HEAD 常缺失）
    const mime = meta.mimeType && meta.mimeType !== 'application/octet-stream' ? meta.mimeType : (mimeFromExt(p.key) ?? meta.mimeType ?? '')
    const TEXT_EXT =
      /\.(txt|md|markdown|log|json|xml|yml|yaml|csv|ini|conf|config|ts|tsx|js|jsx|py|java|cs|go|rs|c|cpp|h|hpp|html|htm|css|sql|sh|bat|ps1|gitignore|properties|toml)$/i
    if (mime.startsWith('image/') && meta.size <= 10 * 1024 * 1024) {
      const stream = await driver.getObjectStream(p.bucket, p.key)
      const buf = await streamToBuffer(stream)
      return { ...base, kind: 'image' as const, dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
    }
    if ((mime.startsWith('text/') || TEXT_EXT.test(p.key) || mime === '' && meta.size <= 1024 * 1024) && meta.size <= 20 * 1024 * 1024) {
      const stream = await driver.getObjectStream(p.bucket, p.key, { rangeStart: 0, rangeEnd: 65535 })
      const buf = await streamToBuffer(stream)
      let text = ''
      let encoding = 'utf-8'
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
      } catch {
        encoding = 'gbk'
        try {
          text = new TextDecoder('gbk').decode(buf)
        } catch {
          encoding = 'latin1'
          text = buf.toString('latin1')
        }
      }
      return { ...base, kind: 'text' as const, text, encoding, truncated: meta.size > 65536 }
    }
    return base
  })

  /** 批量外链（需求 6.6.2）：账号配置自定义域名模板时走直链模板，否则走驱动签名 */
  handle('objects:tempUrlBatch', async (p: { accountId: string; bucket: string; keys: string[]; ttlSeconds: number }) => {
    const driver = getDriver(p.accountId)
    const tpl = getAccount(p.accountId)?.urlTemplate
    const results = await runWithConcurrency(p.keys, 4, async (key: string) => {
      if (tpl) {
        const url = tpl.includes('{key}')
          ? tpl.replace('{key}', encodeURI(key))
          : `${tpl.replace(/\/+$/, '')}/${encodeURI(key)}`
        return url
      }
      return driver.generateTemporaryUrl(p.bucket, key, p.ttlSeconds)
    })
    return results.map((r) => ({
      key: r.item,
      url: r.result,
      error: r.error ? errText(r.error) : undefined
    }))
  })

  // ---------- 上传 / 下载 ----------
  handle(
    'upload:enqueue',
    (p: {
      entries: Array<{ accountId: string; bucket: string; key: string; localPath: string }>
      conflictPolicy: string
    }) => ctx.uploadManager.enqueue(p.entries.map((e) => ({ ...e, conflictPolicy: p.conflictPolicy as never })))
  )

  handle(
    'upload:enqueueFolder',
    (p: { dir: string; accountId: string; bucket: string; prefix: string; conflictPolicy: string }) => {
      const filter = new PathFilter({ include: [], exclude: DEFAULT_EXCLUDES })
      const entries: Array<{ accountId: string; bucket: string; key: string; localPath: string }> = []
      const walk = (abs: string, rel: string): void => {
        for (const name of readdirSync(abs)) {
          const a = join(abs, name)
          const r = rel ? `${rel}/${name}` : name
          const st = statSync(a)
          if (st.isDirectory()) {
            if (filter.canEnterDir(r)) walk(a, r)
          } else if (filter.match(r)) {
            entries.push({
              accountId: p.accountId,
              bucket: p.bucket,
              key: (p.prefix ? `${p.prefix.replace(/\/$/, '')}/` : '') + r,
              localPath: a
            })
          }
        }
      }
      walk(toLongPath(p.dir), '')
      if (!entries.length) throw new Error('文件夹为空（或全部被过滤规则排除）')
      return ctx.uploadManager.enqueue(entries.map((e) => ({ ...e, conflictPolicy: p.conflictPolicy as never })))
    }
  )

  handle(
    'download:enqueue',
    (p: {
      entries: Array<{ accountId: string; bucket: string; key: string; savePath: string; size: number }>
      conflictPolicy: string
    }) => ctx.downloadManager.enqueue(p.entries.map((e) => ({ ...e, conflictPolicy: p.conflictPolicy as never })))
  )

  /** 文件夹下载：按前缀列取全部对象（分页），保持目录结构 */
  handle(
    'download:enqueuePrefix',
    (p: { accountId: string; bucket: string; prefix: string; saveDir: string; conflictPolicy: string }) => {
      const driver = getDriver(p.accountId)
      const inputs: Array<{ accountId: string; bucket: string; key: string; savePath: string; size: number }> = []
      const collect = async (): Promise<void> => {
        let token: string | undefined
        do {
          const page = await driver.listObjects(p.bucket, { prefix: p.prefix || undefined, maxKeys: 1000 })
          for (const item of page.items) {
            if (item.key.endsWith('/')) continue
            const rel = item.key.startsWith(p.prefix) && p.prefix ? item.key.slice(p.prefix.length) : item.key
            inputs.push({
              accountId: p.accountId,
              bucket: p.bucket,
              key: item.key,
              savePath: join(toLongPath(p.saveDir), rel.replace(/\//g, '\\')),
              size: item.size
            })
          }
          token = page.nextToken
        } while (token)
      }
      return collect().then(() => {
        if (!inputs.length) throw new Error('该前缀下没有可下载的对象')
        return ctx.downloadManager.enqueue(inputs.map((e) => ({ ...e, conflictPolicy: p.conflictPolicy as never })))
      })
    }
  )

  handle('tasks:list', (p: { kind?: string }) => listTasks(p?.kind as never))

  handle(
    'task:control',
    (p: { id: string; action: 'pause' | 'resume' | 'cancel' | 'retry' }) => {
      const m = (a: string): void => {
        if (a === 'pause') ctx.uploadManager.pause(p.id)
        else if (a === 'resume') ctx.uploadManager.resume(p.id)
        else if (a === 'cancel') ctx.uploadManager.cancel(p.id)
        else ctx.uploadManager.retry(p.id)
      }
      const t = listTasks().find((x) => x.id === p.id)
      if (!t) throw new Error('任务不存在')
      if (t.kind === 'download') {
        if (p.action === 'pause') ctx.downloadManager.pause(p.id)
        else if (p.action === 'resume') ctx.downloadManager.resume(p.id)
        else if (p.action === 'cancel') ctx.downloadManager.cancel(p.id)
        else ctx.downloadManager.resume(p.id)
      } else {
        m(p.action)
      }
      return true
    }
  )

  handle('tasks:clearFinished', () => {
    const ids = listTasks()
      .filter((t) => ['success', 'failed', 'canceled', 'skipped'].includes(t.status))
      .map((t) => t.id)
    removeTasks(ids)
    return ids.length
  })

  // ---------- 回收站（三期 6.5.4 管理能力） ----------
  handle('recycle:list', () => listRecycle(ctx.recycleDir))
  handle('recycle:restore', (p: RecycleEntry) => restoreRecycleEntry(ctx.recycleDir, p))
  handle('recycle:delete', (p: { currentAbsList: string[] }) => deleteRecycleEntries(ctx.recycleDir, p.currentAbsList))
  handle('recycle:clear', () => clearRecycle(ctx.recycleDir))

  // ---------- 三期：批量跨目录复制/移动 ----------
  handle(
    'objects:batchCopy',
    async (p: { accountId: string; bucket: string; srcKeys: string[]; dstPrefix: string; move: boolean }) => {
      const driver = getDriver(p.accountId)
      const dstPrefix = p.dstPrefix.replace(/^\/+/, '').replace(/\/+$/, '') + '/'
      const results = await runWithConcurrency(p.srcKeys, 4, async (srcKey: string) => {
        const name = srcKey.split('/').pop() ?? srcKey
        const dstKey = dstPrefix + name
        if (dstKey === srcKey) return { srcKey, dstKey, skipped: true as const }
        await driver.copyObject(p.bucket, srcKey, dstKey)
        if (p.move) await driver.deleteObject(p.bucket, srcKey)
        return { srcKey, dstKey, skipped: false as const }
      })
      const ok = results.filter((r) => !r.error && !r.result?.skipped).length
      const skipped = results.filter((r) => r.result?.skipped).length
      const failed = results.filter((r) => r.error).map((r) => `${r.item}: ${errText(r.error)}`)
      return { total: p.srcKeys.length, ok, skipped, failed }
    }
  )

  /** 文件清单导出（三期 6.2.4）：整前缀分页拉取 → CSV（带 BOM，Excel 直开） */
  handle(
    'objects:exportCsv',
    async (p: { accountId: string; bucket: string; prefix: string }) => {
      const win = BrowserWindow.getFocusedWindow()
      const res = await dialog.showSaveDialog(win!, {
        title: '导出文件清单',
        defaultPath: `清单-${p.bucket}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      })
      if (res.canceled || !res.filePath) return { count: 0, savePath: '' }
      const driver = getDriver(p.accountId)
      const lines: string[] = ['key,size(bytes),storageClass,lastModified,mimeType']
      let token: string | undefined
      let count = 0
      do {
        const page = await driver.listObjects(p.bucket, { prefix: p.prefix || undefined, maxKeys: 1000 })
        for (const it of page.items) {
          count++
          lines.push(
            `"${it.key.replace(/"/g, '""')}",${it.size},${it.storageClass ?? ''},${it.lastModified},"${(it.mimeType ?? '').replace(/"/g, '""')}"`
          )
        }
        token = page.nextToken
      } while (token && count < 100000)
      writeFileSync(toLongPath(res.filePath), '\ufeff' + lines.join('\n'), 'utf-8')
      return { count, savePath: res.filePath }
    }
  )

  /** 深度模糊搜索（三期 6.2.4）：整前缀分页拉取 + 子串/通配符匹配（上限保护） */
  handle(
    'objects:deepSearch',
    async (p: { accountId: string; bucket: string; prefix: string; keyword: string; mode: 'substring' | 'wildcard'; maxResults?: number }) => {
      const driver = getDriver(p.accountId)
      const re =
        p.mode === 'wildcard'
          ? wildcardToRegExp(p.keyword)
          : new RegExp(p.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      const kw = p.keyword.toLowerCase()
      const cap = p.maxResults ?? 500
      let token: string | undefined
      let scanned = 0
      const out: ObjectMeta[] = []
      do {
        const page = await driver.listObjects(p.bucket, { prefix: p.prefix || undefined, maxKeys: 1000 })
        for (const it of page.items) {
          scanned++
          const name = p.prefix && it.key.startsWith(p.prefix) ? it.key.slice(p.prefix.length) : it.key
          const hit = p.mode === 'wildcard' ? re.test(name) : name.toLowerCase().includes(kw)
          if (hit && out.length < cap) out.push(it)
        }
        token = page.nextToken
      } while (token && out.length < cap && scanned < 50000)
      return { items: out, scanned, truncated: token !== undefined }
    }
  )

  // ---------- 账号导出/导入（跨设备迁移） ----------
  handle('accounts:export', async (p: { password: string }) => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showSaveDialog(win!, {
      title: '导出存储账号',
      defaultPath: `cloudnexus-accounts-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: '云枢账号包', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return { saved: false, count: 0 }
    const text = buildAccountBundle(p.password)
    writeFileSync(res.filePath, text, 'utf-8')
    return { saved: true, count: listAccounts().length, savePath: res.filePath }
  })

  handle('accounts:import', async (p: { password: string }) => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showOpenDialog(win!, {
      title: '导入存储账号',
      properties: ['openFile'],
      filters: [{ name: '云枢账号包', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return { imported: 0, names: [] as string[] }
    const text = readFileSync(res.filePaths[0], 'utf-8')
    const items = parseAccountBundle(text, p.password)
    const existing = new Set(listAccounts().map((a) => `${a.vendor}:${a.name}`))
    const names: string[] = []
    for (const it of items) {
      let name = it.name
      // 同名账号自动加后缀，避免覆盖既有配置
      if (existing.has(`${it.vendor}:${name}`)) {
        let n = 2
        while (existing.has(`${it.vendor}:${name} (${n})`)) n++
        name = `${name} (${n})`
      }
      createAccount({ name, vendor: it.vendor, credentials: it.credentials, label: it.label, urlTemplate: it.urlTemplate })
      existing.add(`${it.vendor}:${name}`)
      names.push(name)
    }
    return { imported: names.length, names }
  })

  // ---------- 同步 ----------
  const syncEngine = ctx.syncEngine

  handle('sync:list', () => listSyncTasks())
  handle('sync:create', (p) => {
    const task = createSyncTask(p)
    ctx.watcher.syncAll()
    return task
  })
  handle('sync:update', (p: { id: string; patch: Record<string, unknown> }) => {
    updateSyncTask(p.id, p.patch as never)
    ctx.watcher.syncAll()
    return true
  })
  handle('sync:delete', (p: { id: string }) => {
    deleteSyncTask(p.id)
    ctx.watcher.syncAll()
    return true
  })
  handle('sync:run', (p: { id: string; preview?: boolean }) => syncEngine.runTask(p.id, { preview: p.preview }))
  handle('sync:reconcile', (p: { id: string }) => syncEngine.reconcile(p.id))
  handle('sync:logs', (p: { id: string }) => listRunLogs(p.id))
  handle('sync:get', (p: { id: string }) => getSyncTask(p.id))

  // ---------- 设置 / 对话框 ----------
  handle('settings:get', () => getSettings())
  handle('settings:set', (p) => {
    const merged = updateSettings(p)
    ctx.watcher.syncAll()
    void applyProxySettings(merged.proxy)
    return merged
  })

  handle('dialog:pickFiles', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] })
    return res.canceled ? null : res.filePaths
  })

  handle('dialog:pickFolder', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    return res.canceled ? null : res.filePaths[0]
  })

  handle('app:showItem', (p: { path: string }) => {
    shell.showItemInFolder(p.path)
    return true
  })

  handle('app:openPath', (p: { path: string }) => {
    void shell.openPath(p.path)
    return true
  })

  handle('app:getRecycleDir', () => ctx.recycleDir)

  handle('app:version', () => app.getVersion())

  /** 打开外部链接（密钥管理页等官方 URL）：仅允许 http/https，拒绝内网/环回地址 */
  handle('app:openExternal', (p: { url: string }) => {
    let u: URL
    try {
      u = new URL(p.url)
    } catch {
      throw new Error('无效的链接')
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new Error('仅允许 http/https 链接')
    }
    const host = u.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new Error('不允许打开内网地址')
    }
    void shell.openExternal(p.url)
    return true
  })
}
