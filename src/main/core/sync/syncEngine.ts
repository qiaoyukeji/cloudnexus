// 同步引擎：扫描 → 三方对比 → 变更计划 → 执行 → 快照更新（需求 6.5）
// 互斥与失败锁定对齐 rclone bisync：运行中互斥；致命错误锁死任务，全量校对解锁（需求 6.5.1.4）
import { createWriteStream, statSync } from 'fs'
import { copyFile, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { getDriver } from '../drivers/registry'
import { listAllObjects } from '../drivers/listAll'
import { errText, runWithConcurrency, toLongPath } from '../drivers/util'
import { getSettings } from '../store/settings'
import {
  loadSnapshot,
  markRunFinished,
  saveSnapshot,
  setTaskLocked,
  writeRunLog,
  getSyncTask
} from '../store/syncStore'
import type {
  AppSettings,
  ConflictResolve,
  SyncDiffEntry,
  SyncRunSummary,
  SyncTaskConfig
} from '@shared/types'
import { PathFilter } from './filters'
import { threeWayDiff, type RemoteEntry } from './differ'
import { scanLocalDir, type LocalFileEntry } from './scanner'
import { randomUUID } from 'crypto'
import { emitTaskEvent, TASK_CHANNELS } from '../transfer/taskEvents'
import { logger } from '../logging/logger'

function conflictLocalPath(p: string): string {
  const dot = p.lastIndexOf('.')
  const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  // 去掉毫秒分隔点：20261128T101010.123 → 20261128T101010（否则会得到带双点的文件名）
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '').slice(0, 14)
  const base = dot > sep ? p.slice(0, dot) : p
  const ext = dot > sep ? p.slice(dot) : ''
  return `${base}.conflict-${stamp}${ext}`
}

export class SyncEngine {
  private running = new Set<string>()
  /** 运行结束钩子（文件监听服务的 pendingRun 续跑用） */
  onRunFinish: ((taskId: string) => void) | null = null

  constructor(private binDir: string) {}

  isRunning(taskId: string): boolean {
    return this.running.has(taskId)
  }

  /** 清理过期回收站条目（按日期目录名，需求 6.5.4 软删除回收站） */
  async purgeRecycleBin(days: number): Promise<number> {
    if (days <= 0) return 0
    let removed = 0
    let entries: string[] = []
    try {
      entries = await readdir(this.binDir)
    } catch {
      return 0
    }
    const cutoff = Date.now() - days * 86400_000
    for (const name of entries) {
      const t = Date.parse(`${name.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')}T00:00:00Z`)
      if (!isNaN(t) && t < cutoff) {
        try {
          await rm(join(this.binDir, name), { recursive: true, force: true })
          removed++
        } catch {
          // 清理失败不影响主流程
        }
      }
    }
    return removed
  }

  /** 云端全量列举（分页拉取，需求 7.3）；返回 relPath → 元数据 */
  private async listRemoteAll(
    driver: import('@shared/types').IStorageDriver,
    bucket: string,
    prefix: string,
    filter: PathFilter
  ): Promise<Map<string, RemoteEntry>> {
    const result = new Map<string, RemoteEntry>()
    // 统一走 listAllObjects：分页游标必须回传，否则 >1000 对象时会死循环
    await listAllObjects(driver, bucket, {
      prefix,
      onPage: (pageItems) => {
        for (const item of pageItems) {
          if (item.key.endsWith('/')) continue // 目录占位对象
          const rel = prefix && item.key.startsWith(prefix) ? item.key.slice(prefix.length) : item.key
          if (!rel || rel.endsWith('/')) continue
          if (!filter.match(rel)) continue
          result.set(rel, {
            size: item.size,
            mtime: item.lastModified,
            hash: item.contentHash ?? item.etag
          })
        }
      }
    })
    return result
  }

  private scanLocal(task: SyncTaskConfig): Map<string, LocalFileEntry> {
    const filter = new PathFilter({ include: task.includePatterns, exclude: task.excludePatterns })
    return scanLocalDir(task.localDir, filter)
  }

  /** 全量校对：重建快照基准并解锁（需求 6.5.6.4 / 6.5.1.4） */
  async reconcile(taskId: string): Promise<void> {
    const task = getSyncTask(taskId)
    if (!task) throw new Error('同步任务不存在')
    const driver = getDriver(task.accountId)
    const local = this.scanLocal(task)
    const remote = await this.listRemoteAll(driver, task.bucket, task.remotePrefix, new PathFilter({ include: task.includePatterns, exclude: task.excludePatterns }))
    const entries = this.buildSnapshotEntries(local, remote)
    saveSnapshot(taskId, entries)
    setTaskLocked(taskId, false)
  }

  private buildSnapshotEntries(
    local: Map<string, LocalFileEntry>,
    remote: Map<string, RemoteEntry>
  ): Array<{ path: string; local?: { size: number; mtime: string }; remote?: { size: number; mtime: string; hash?: string } }> {
    const out: Array<{ path: string; local?: { size: number; mtime: string }; remote?: { size: number; mtime: string; hash?: string } }> = []
    const paths = new Set<string>([...local.keys(), ...remote.keys()])
    for (const p of paths) {
      const l = local.get(p)
      const r = remote.get(p)
      out.push({
        path: p,
        local: l ? { size: l.size, mtime: l.mtime } : undefined,
        remote: r ? { size: r.size, mtime: r.mtime, hash: r.hash } : undefined
      })
    }
    return out
  }

  /** 运行同步任务；preview=true 仅返回变更计划不执行（需求 6.5.3） */
  async runTask(
    taskId: string,
    opts?: { preview?: boolean; conflictResolve?: ConflictResolve }
  ): Promise<{ plan: SyncDiffEntry[]; summary?: SyncRunSummary }> {
    const task = getSyncTask(taskId)
    if (!task) throw new Error('同步任务不存在')
    if (task.locked) {
      throw new Error('任务已锁定：快照状态异常，请执行「全量校对」重建基准后重试')
    }
    if (!task.enabled && !opts?.preview) throw new Error('任务已停用')

    // 互斥：「检查 + 占位」必须在入口一次性完成，中间不可有 await。
    // 原实现把检查放在两次 await 之后，并发点击「运行」可同时进入同一任务，破坏快照语义。
    const isPreview = !!opts?.preview
    if (!isPreview) {
      if (this.running.has(taskId)) throw new Error('该同步任务正在运行中（互斥）')
      this.running.add(taskId)
    }

    try {
      const settings = getSettings()
      const driver = getDriver(task.accountId)
      const local = this.scanLocal(task)
      const remote = await this.listRemoteAll(
        driver,
        task.bucket,
        task.remotePrefix,
        new PathFilter({ include: task.includePatterns, exclude: task.excludePatterns })
      )
      const snapshot = loadSnapshot(taskId)
      const plan = threeWayDiff(local, remote, snapshot, {
        mode: task.mode,
        mirrorDelete: task.mirrorDelete,
        propagateDelete: task.propagateDelete
      })

      if (isPreview) return { plan }

      // ---------- 执行 ----------
      const runId = randomUUID()
      const startedAt = new Date().toISOString()
      const summary: SyncRunSummary = {
        startedAt,
        finishedAt: '',
        uploaded: 0,
        downloaded: 0,
        deletedRemote: 0,
        deletedLocal: 0,
        conflicts: 0,
        failed: 0,
        skipped: 0,
        bytesTransferred: 0
      }
      setTaskLocked(taskId, true)
      let fatal = false
      // 冲突裁决：调用方覆盖 > 任务级 > 全局默认（需求 6.5.5）
      const resolve: ConflictResolve =
        opts?.conflictResolve ?? task.conflictResolve ?? settings.syncConflictResolve ?? 'newer'
      try {
        const results = await runWithConcurrency(plan, 2, async (entry) => {
          return this.executeEntry(task, driver, entry, settings, resolve, runId)
        })
        for (const r of results) {
          if (r.error) summary.failed++
          else if (r.result) {
            const { ok, failed, bytes, action } = r.result
            if (!ok) {
              // 必须区分「跳过」与「失败」：原实现一律计入 skipped，导致 UI 的失败数恒为 0
              if (failed) summary.failed++
              else summary.skipped++
            } else {
              switch (action) {
                case 'upload':
                  summary.uploaded++
                  summary.bytesTransferred += bytes ?? 0
                  break
                case 'download':
                  summary.downloaded++
                  summary.bytesTransferred += bytes ?? 0
                  break
                case 'deleteRemote':
                  summary.deletedRemote++
                  break
                case 'deleteLocal':
                  summary.deletedLocal++
                  break
                case 'conflict':
                  summary.conflicts++
                  break
              }
            }
          }
        }
      } catch (e) {
        fatal = true
        logger.error('sync', `同步任务执行异常：${task.name}`, errText(e))
        throw e
      } finally {
        summary.finishedAt = new Date().toISOString()
        try {
          // 重建快照：以执行后的两侧现状为准（自愈式基准更新）
          const localAfter = this.scanLocal(task)
          const remoteAfter = await this.listRemoteAll(
            driver,
            task.bucket,
            task.remotePrefix,
            new PathFilter({ include: task.includePatterns, exclude: task.excludePatterns })
          )
          saveSnapshot(taskId, this.buildSnapshotEntries(localAfter, remoteAfter))
        } catch {
          // 快照重建失败 → 锁定任务（bisync .lst-err 语义）
          fatal = true
        }
        if (fatal) {
          setTaskLocked(taskId, true)
        } else {
          markRunFinished(taskId, summary)
        }
        emitTaskEvent(TASK_CHANNELS.syncDone, { taskId, summary })
        this.onRunFinish?.(taskId)
      }
      return { plan, summary }
    } finally {
      if (!isPreview) this.running.delete(taskId)
    }
  }

  private async executeEntry(
    task: SyncTaskConfig,
    driver: import('@shared/types').IStorageDriver,
    entry: SyncDiffEntry,
    settings: AppSettings,
    conflictResolve: ConflictResolve,
    runId: string
  ): Promise<{ ok: boolean; failed?: boolean; bytes?: number; action: SyncDiffEntry['action'] }> {
    const log = (status: 'ok' | 'failed' | 'skipped', bytes?: number, error?: string): void => {
      writeRunLog(runId, task.id, { ...entry, status, bytes, error })
      emitTaskEvent(TASK_CHANNELS.syncLog, { taskId: task.id, runId, entry: { ...entry, status, error } })
    }
    const remoteKey = task.remotePrefix + entry.path
    const localAbs = join(toLongPath(task.localDir), entry.path.replace(/\//g, '\\'))

    try {
      switch (entry.action) {
        case 'upload': {
          await this.uploadOne(driver, settings, task.bucket, remoteKey, localAbs)
          log('ok', entry.localSize)
          return { ok: true, bytes: entry.localSize, action: 'upload' }
        }
        case 'download': {
          await mkdir(localAbs.substring(0, localAbs.lastIndexOf('\\')), { recursive: true })
          await this.downloadOne(driver, task.bucket, remoteKey, localAbs)
          log('ok', entry.remoteSize)
          return { ok: true, bytes: entry.remoteSize, action: 'download' }
        }
        case 'deleteRemote': {
          await driver.deleteObject(task.bucket, remoteKey)
          log('ok')
          return { ok: true, action: 'deleteRemote' }
        }
        case 'deleteLocal': {
          await this.deleteLocalWithBin(localAbs, runId, entry.path)
          log('ok', undefined, entry.detail)
          return { ok: true, action: 'deleteLocal' }
        }
        case 'conflict': {
          if (conflictResolve === 'mark') {
            log('skipped', undefined, '冲突待人工处理')
            return { ok: false, action: 'conflict' }
          }
          // 冲突裁决矩阵（需求 6.5.5.2/6.5.5.3）：胜者为正文，败方另存 .conflict-时间戳 副本，不丢数据
          const localTime = entry.localMtime ? Date.parse(entry.localMtime) : 0
          const remoteTime = entry.remoteMtime ? Date.parse(entry.remoteMtime) : 0
          const localSize = entry.localSize ?? 0
          const remoteSize = entry.remoteSize ?? 0
          const WINNER_LABEL: Record<string, string> = {
            newer: '较新',
            older: '较旧',
            larger: '较大',
            smaller: '较小'
          }
          if (conflictResolve === 'keep-both') {
            // 保留双方：本地正文不动，云端版本另存本地副本
            await this.downloadOne(driver, task.bucket, remoteKey, conflictLocalPath(localAbs))
            log('ok', entry.remoteSize, '冲突保留双方：云端版本已存为本地副本')
            return { ok: true, action: 'conflict' }
          }
          let localWins: boolean
          switch (conflictResolve) {
            case 'older':
              localWins = localTime <= remoteTime
              break
            case 'larger':
              localWins = localSize >= remoteSize
              break
            case 'smaller':
              localWins = localSize <= remoteSize
              break
            default:
              localWins = localTime >= remoteTime
          }
          const label = WINNER_LABEL[conflictResolve] ?? '较新'
          if (localWins) {
            // 云端败方先下载为本地冲突副本，再上传本地正文覆盖
            await this.downloadOne(driver, task.bucket, remoteKey, conflictLocalPath(localAbs))
            await this.uploadOne(driver, settings, task.bucket, remoteKey, localAbs)
            log('ok', entry.localSize, `冲突：保留本地${label}版本，云端版本已存副本`)
          } else {
            // 本地败方先另存副本，再下载云端正文覆盖
            await copyFile(localAbs, conflictLocalPath(localAbs))
            await this.downloadOne(driver, task.bucket, remoteKey, localAbs)
            log('ok', entry.remoteSize, `冲突：保留云端${label}版本，本地版本已存副本`)
          }
          return { ok: true, action: 'conflict' }
        }
        default:
          return { ok: false, action: entry.action }
      }
    } catch (e) {
      log('failed', undefined, errText(e))
      // 标记为「失败」而非「跳过」：否则统计里的失败数恒为 0，运维看不到真实故障
      return { ok: false, failed: true, action: entry.action }
    }
  }

  /** 本地删除 → 软删除回收站（需求 6.5.4：保留 N 天可恢复；0 天直接删除）；manifest 记录原始路径供还原 */
  private async deleteLocalWithBin(localAbs: string, runId: string, relPath: string): Promise<void> {
    const days = getSettings().syncRecycleBinDays
    const abs = toLongPath(localAbs)
    if (days <= 0) {
      await unlink(abs)
      return
    }
    const dateDir = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const runDir = join(this.binDir, dateDir, runId)
    const binPath = toLongPath(join(runDir, relPath.replace(/\//g, '\\')))
    await mkdir(binPath.substring(0, binPath.lastIndexOf('\\')), { recursive: true })
    try {
      await rename(abs, binPath)
    } catch {
      // 跨盘符 rename 失败 → 复制后删除
      await copyFile(abs, binPath)
      await unlink(abs)
    }
    // manifest 记录原始绝对路径（回收站还原依赖）
    const manifestPath = join(runDir, 'manifest.json')
    let items: Array<{ relPath: string; originalAbs: string }> = []
    try {
      items = JSON.parse(await readFile(manifestPath, 'utf-8')) as Array<{ relPath: string; originalAbs: string }>
    } catch {
      items = []
    }
    items.push({ relPath, originalAbs: localAbs })
    await writeFile(manifestPath, JSON.stringify(items, null, 2), 'utf-8')
  }

  private async uploadOne(
    driver: import('@shared/types').IStorageDriver,
    settings: AppSettings,
    bucket: string,
    key: string,
    localPath: string
  ): Promise<void> {
    const size = statSync(localPath).size
    const threshold = settings.multipartThresholdMB * 1024 * 1024
    if (size >= threshold && driver.multipartUpload) {
      await driver.multipartUpload(bucket, key, localPath, {
        partSize: Math.max(settings.partSizeMB * 1024 * 1024, driver.caps.minPartSize)
      })
    } else {
      await driver.putObject(bucket, key, localPath)
    }
  }

  private async downloadOne(
    driver: import('@shared/types').IStorageDriver,
    bucket: string,
    key: string,
    destPath: string
  ): Promise<void> {
    const tmp = `${destPath}.syncing`
    const stream = await driver.getObjectStream(bucket, key)
    await pipeline(stream as never, createWriteStream(toLongPath(tmp)))
    // 完整性校验：落地字节数必须与远端一致才允许覆盖本地文件。
    // 否则远端返回空内容（如驱动缺陷）时，会把本地文件替换成 0 字节造成数据损坏。
    try {
      const head = await driver.headObject(bucket, key)
      const written = statSync(toLongPath(tmp)).size
      if (head.size > 0 && written !== head.size) {
        throw new Error(`同步下载校验失败：落地 ${written} 字节 ≠ 远端 ${head.size} 字节`)
      }
    } catch (e) {
      await rm(toLongPath(tmp), { force: true }).catch(() => {})
      throw e
    }
    await rename(toLongPath(tmp), toLongPath(destPath))
  }
}
