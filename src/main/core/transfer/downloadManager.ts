// 下载任务管理器：断点续传（.part + checkpoint）、冲突策略、限速、完整性校验（需求 6.4）
import { randomUUID } from 'crypto'
import { createWriteStream } from 'fs'
import { mkdir, rename, stat } from 'fs/promises'
import { getDriver } from '../drivers/registry'
import { errText, toLongPath } from '../drivers/util'
import {
  clearCheckpoint,
  getTask,
  insertTask,
  listTasks,
  saveCheckpoint,
  updateTaskProgress,
  updateTaskStatus
} from '../store/transferTasks'
import { SpeedLimiter } from './speedLimiter'
import type { AppSettings, ConflictPolicy, TaskStatus, TransferTask } from '@shared/types'
import { emitTaskEvent, TASK_CHANNELS } from './taskEvents'

interface PendingInput {
  accountId: string
  bucket: string
  key: string
  savePath: string
  size: number
  conflictPolicy: ConflictPolicy
}

type RequestedAction = 'cancel' | 'pause'

/** 本地文件同名自动重命名：foo.txt -> foo (2).txt */
function localConflictPath(p: string): string {
  const dot = p.lastIndexOf('.')
  const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  const base = dot > sep ? p.slice(0, dot) : p
  const ext = dot > sep ? p.slice(dot) : ''
  for (let n = 1; n < 1000; n++) {
    return `${base} (${n})${ext}`
  }
  return `${base} (${Date.now()})${ext}`
}

export class DownloadManager {
  private running = new Map<string, string>()
  private requested = new Map<string, RequestedAction>()
  private kicking = false

  constructor(private getSettings: () => AppSettings) {}

  enqueue(inputs: PendingInput[]): TransferTask[] {
    const tasks = inputs.map((i) =>
      insertTask({
        kind: 'download',
        accountId: i.accountId,
        bucket: i.bucket,
        key: i.key,
        localPath: i.savePath,
        size: i.size,
        conflictPolicy: i.conflictPolicy
      })
    )
    void this.kick()
    return tasks
  }

  private async kick(): Promise<void> {
    if (this.kicking) return
    this.kicking = true
    try {
      while (this.running.size < this.getSettings().concurrentFileTasks) {
        const pendings = listTasks('download', ['pending'])
        const next = pendings.find((t) => !this.running.has(t.id))
        if (!next) break
        this.runTask(next).catch(() => {})
      }
    } finally {
      this.kicking = false
    }
  }

  private async runTask(task: TransferTask): Promise<void> {
    const token = randomUUID()
    this.running.set(task.id, token)
    try {
      const driver = getDriver(task.accountId)
      const settings = this.getSettings()
      updateTaskStatus(task.id, 'running')
      this.broadcast(getTask(task.id))

      let finalPath = task.localPath
      // 本地冲突策略
      try {
        await stat(toLongPath(finalPath))
        if (task.conflictPolicy === 'skip') {
          updateTaskStatus(task.id, 'skipped')
          return
        }
        if (task.conflictPolicy === 'rename') {
          for (let n = 0; n < 100; n++) {
            const candidate = localConflictPath(finalPath)
            try {
              await stat(toLongPath(candidate))
              finalPath = candidate
            } catch {
              finalPath = candidate
              break
            }
          }
        }
      } catch {
        // 目标不存在，OK
      }
      await mkdir(dirnameSafe(finalPath), { recursive: true })

      // 断点续传：.part 文件 + checkpoint.bytes
      const partPath = `${toLongPath(finalPath)}.part`
      const cp = (getTask(task.id)?.checkpoint ?? null) as { bytes?: number; finalPath?: string } | null
      let done = cp?.bytes ?? 0
      if (cp?.finalPath && cp.finalPath !== finalPath) done = 0 // 重命名后从头
      const usePart = done > 0
      const target = usePart ? partPath : toLongPath(finalPath)
      if (!usePart) done = 0

      const limiter = settings.downloadSpeedLimitKbps > 0 ? new SpeedLimiter(settings.downloadSpeedLimitKbps) : null
      let lastEmit = 0
      let speed = 0
      const stream = await driver.getObjectStream(task.bucket, task.key, {
        rangeStart: usePart ? done : undefined,
        onProgress: (t: number) => {
          const totalDone = done + t
          const now = Date.now()
          if (now - lastEmit > 300) {
            speed = lastEmit ? Math.round((totalDone - prevReported) * 1000 / (now - lastEmit)) : 0
            prevReported = totalDone
            lastEmit = now
            emitTaskEvent(TASK_CHANNELS.progress, {
              taskId: task.id,
              transferred: totalDone,
              speedBps: speed
            })
            updateTaskProgress(task.id, totalDone, JSON.stringify({ bytes: totalDone, finalPath }))
          }
        },
        token
      })
      let prevReported = 0

      const ws = createWriteStream(target, { flags: usePart ? 'append' : 'w' })
      let piped = stream
      if (limiter) piped = stream.pipe(limiter.wrapStream())
      await new Promise<void>((resolve, reject) => {
        piped.on('error', reject)
        ws.on('error', reject)
        ws.on('finish', () => resolve())
        piped.pipe(ws)
      })

      // 完整性：与远端 size 比对（需求 7.2.3）
      let remoteSize = task.size
      if (!remoteSize) {
        try {
          remoteSize = (await driver.headObject(task.bucket, task.key)).size
        } catch {
          remoteSize = 0
        }
      }
      const written = usePart ? done + (await fileSizeOf(target)) : await fileSizeOf(target)
      if (remoteSize > 0 && written !== remoteSize) {
        throw new Error(`下载完整性校验失败：本地 ${written} 字节 ≠ 远端 ${remoteSize} 字节`)
      }
      if (usePart) await rename(partPath, toLongPath(finalPath))
      clearCheckpoint(task.id)
      updateTaskProgress(task.id, written)
      updateTaskStatus(task.id, 'success')
      this.broadcast(getTask(task.id))
    } catch (e) {
      const msg = errText(e)
      const action = this.requested.get(task.id)
      this.requested.delete(task.id)
      if (action === 'pause') updateTaskStatus(task.id, 'paused')
      else if (action === 'cancel' || msg.includes('取消') || msg.includes('AbortError')) {
        updateTaskStatus(task.id, 'canceled')
      } else updateTaskStatus(task.id, 'failed', msg)
      this.broadcast(getTask(task.id))
    } finally {
      this.running.delete(task.id)
      void this.kick()
    }
  }

  private broadcast(task: TransferTask | undefined): void {
    if (task) emitTaskEvent(TASK_CHANNELS.update, task)
  }

  cancel(id: string): void {
    const token = this.running.get(id)
    if (token) {
      this.requested.set(id, 'cancel')
      getDriver(getTask(id)?.accountId ?? '').abortTransfer?.(token)
    } else {
      updateTaskStatus(id, 'canceled')
    }
  }

  pause(id: string): void {
    const token = this.running.get(id)
    if (token) {
      this.requested.set(id, 'pause')
      getDriver(getTask(id)?.accountId ?? '').abortTransfer?.(token)
    } else {
      updateTaskStatus(id, 'paused')
    }
  }

  resume(id: string): void {
    const t = getTask(id)
    if (t && ['paused', 'canceled', 'failed'].includes(t.status)) {
      updateTaskStatus(id, 'pending')
      void this.kick()
    }
  }
}

function dirnameSafe(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return i > 0 ? p.slice(0, i) : '.'
}

async function fileSizeOf(p: string): Promise<number> {
  try {
    return (await stat(p)).size
  } catch {
    return 0
  }
}
