// 下载任务管理器：断点续传（.part + checkpoint）、冲突策略、限速、完整性校验（需求 6.4）
import { randomUUID } from 'crypto'
import { createWriteStream } from 'fs'
import { mkdir, rename, rm, stat } from 'fs/promises'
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
import { planResume, writtenBytes } from './resume'
import { logger } from '../logging/logger'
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

/** 本地文件同名自动重命名：foo.txt -> foo (2).txt（序号由调用方递增，基准名保持不变） */
function localConflictPath(p: string, seq: number): string {
  const dot = p.lastIndexOf('.')
  const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  const base = dot > sep ? p.slice(0, dot) : p
  const ext = dot > sep ? p.slice(dot) : ''
  return `${base} (${seq})${ext}`
}

export class DownloadManager {
  private running = new Map<string, string>()
  private requested = new Map<string, RequestedAction>()
  private kicking = false
  /** 全局共享令牌桶：限速应是「总速率」，每任务各建一份会让 N 并发变成 N 倍速 */
  private limiter: SpeedLimiter | null = null
  private limiterKbps = 0

  constructor(private getSettings: () => AppSettings) {}

  private getLimiter(kbps: number): SpeedLimiter | null {
    if (kbps <= 0) {
      this.limiter = null
      this.limiterKbps = 0
      return null
    }
    if (!this.limiter || this.limiterKbps !== kbps) {
      this.limiter = new SpeedLimiter(kbps)
      this.limiterKbps = kbps
    }
    return this.limiter
  }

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
          // 递增序号找出第一个不存在的候选名（原实现永远只产出 "(1)"，且会把已存在的名字继续用下去）
          let candidate = ''
          for (let n = 1; n < 1000; n++) {
            candidate = localConflictPath(finalPath, n)
            try {
              await stat(toLongPath(candidate))
            } catch {
              break // 找到了空闲名
            }
          }
          finalPath = candidate
        }
      } catch {
        // 目标不存在，OK
      }
      await mkdir(dirnameSafe(finalPath), { recursive: true })

      // 断点续传：以 .part 文件的【实际大小】为唯一基准。
      // 原实现用 checkpoint.bytes（因 300ms 上报节流而偏小）作基准，既会让 Range 起点
      // 与 append 位置错位写出损坏文件，又让「written = done + 文件大小」的校验恒不成立。
      const partPath = `${toLongPath(finalPath)}.part`
      const cp = (getTask(task.id)?.checkpoint ?? null) as { bytes?: number; finalPath?: string } | null
      let partBytes = await fileSizeOf(partPath)
      if (cp?.finalPath && cp.finalPath !== finalPath) {
        // 目标路径已变更（重命名策略）：旧的 .part 不再适用，丢弃重来
        try {
          await rm(partPath, { force: true })
        } catch {
          /* 忽略删除失败 */
        }
        partBytes = 0
      }
      const plan = planResume(partBytes, task.size)
      if (plan.stale) {
        // 远端对象比 .part 还小（远端被替换成了更小的文件）→ 丢弃分片，从头来
        try {
          await rm(partPath, { force: true })
        } catch {
          /* 忽略删除失败 */
        }
      }
      const usePart = plan.usePart
      const target = usePart ? partPath : toLongPath(finalPath)
      const done = usePart ? (plan.rangeStart ?? 0) : 0

      const limiter = this.getLimiter(settings.downloadSpeedLimitKbps)
      let lastEmit = 0
      let speed = 0
      // 必须在 await 之前声明：驱动在 await 期间就可能回调 onProgress，
      // 声明在 await 之后会触发 TDZ（Cannot access 'prevReported' before initialization）
      let prevReported = 0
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
      // written 直接取目标文件实际大小（不再叠加 checkpoint，避免重复累加）
      const written = writtenBytes(await fileSizeOf(target))
      if (remoteSize > 0 && written !== remoteSize) {
        // 远端对象被替换成更小文件时，.part 会比远端大 → 丢弃分片，下次从头来
        if (usePart && written > remoteSize) {
          try {
            await rm(partPath, { force: true })
          } catch {
            /* 忽略删除失败 */
          }
        }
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
      } else {
        logger.error('download', `下载失败：${task.key}`, msg)
        updateTaskStatus(task.id, 'failed', msg)
      }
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
