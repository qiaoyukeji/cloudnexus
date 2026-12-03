// 上传任务管理器：队列调度、并发控制、冲突策略、分片断点续传、进度广播（需求 6.3）
import { randomUUID } from 'crypto'
import { statSync } from 'fs'
import { dirname } from 'path'
import { getDriver } from '../drivers/registry'
import { conflictRenameKey, errText, isNotFoundError, mimeFromExt } from '../drivers/util'
import {
  clearCheckpoint,
  getTask,
  insertTask,
  listTasks,
  saveCheckpoint,
  updateTaskProgress,
  updateTaskStatus
} from '../store/transferTasks'
import type { AppSettings, ConflictPolicy, TaskStatus, TransferTask } from '@shared/types'
import { emitTaskEvent, TASK_CHANNELS } from './taskEvents'
import { logger } from '../logging/logger'
import { SpeedLimiter } from './speedLimiter'

interface PendingInput {
  accountId: string
  bucket: string
  key: string
  localPath: string
  conflictPolicy: ConflictPolicy
}

type RequestedAction = 'cancel' | 'pause'

export class UploadManager {
  private running = new Map<string, string>() // taskId -> token
  private requested = new Map<string, RequestedAction>()
  private kicking = false
  /** 全局共享令牌桶：上传限速应是「总速率」，每任务各建一份会让 N 并发变成 N 倍速 */
  private limiter: SpeedLimiter | null = null
  private limiterKbps = 0

  constructor(private getSettings: () => AppSettings) {}

  /** 取全局上传限速器；kbps<=0 表示不限速 */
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
    const tasks = inputs.map((i) => {
      let size = 0
      try {
        size = statSync(i.localPath).size
      } catch {
        size = 0
      }
      return insertTask({ kind: 'upload', ...i, size })
    })
    void this.kick()
    return tasks
  }

  private async kick(): Promise<void> {
    if (this.kicking) return
    this.kicking = true
    try {
      while (this.running.size < this.getSettings().concurrentFileTasks) {
        const pendings = listTasks('upload', ['pending'])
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
    const setStatus = (s: TaskStatus, error?: string) => {
      updateTaskStatus(task.id, s, error)
      this.broadcast(getTask(task.id))
    }
    try {
      updateTaskStatus(task.id, 'running')
      this.broadcast(getTask(task.id))
      const driver = getDriver(task.accountId)
      const settings = this.getSettings()

      // 冲突策略解析（需求 6.3.4）
      let key = task.key
      let exists = true
      let seq = 0
      for (let attempt = 0; attempt < 100 && exists; attempt++) {
        let headError: unknown = null
        try {
          await driver.headObject(task.bucket, key)
        } catch (e) {
          headError = e
        }
        if (!headError) {
          exists = true
        } else if (isNotFoundError(headError)) {
          exists = false
        } else {
          // 鉴权失败 / 网络抖动等不能当作「对象不存在」，直接失败，避免误判后无谓改名
          throw headError
        }
        if (!exists) break
        if (task.conflictPolicy === 'skip') {
          setStatus('skipped')
          return
        }
        if (task.conflictPolicy === 'rename') {
          // 序号递增且始终以原始 key 为基准
          seq += 1
          key = conflictRenameKey(task.key, seq)
        } else {
          break // overwrite
        }
      }

      const size = statSync(task.localPath).size
      const threshold = settings.multipartThresholdMB * 1024 * 1024
      let transferred = 0
      let lastEmit = 0
      let speed = 0
      const onProgress = (t: number, _total: number) => {
        const now = Date.now()
        if (now - lastEmit > 300) {
          speed = lastEmit && now > lastEmit ? Math.round(((t - transferred) * 1000) / (now - lastEmit)) : speed
          lastEmit = now
          transferred = t
          emitTaskEvent(TASK_CHANNELS.progress, { taskId: task.id, transferred: t, speedBps: speed })
          updateTaskProgress(task.id, t)
        }
      }

      let meta
      // 上传限速（审计 P1-1）：全局共享令牌桶，由驱动层对上传数据流做节流
      const throttle = this.getLimiter(settings.uploadSpeedLimitKbps)
      // 按扩展名推断 Content-Type：驱动层依赖调用方传 mimeType，不传则云端存成
      // application/octet-stream（又拍云 REST 写死兜底）。读取侧的扩展名兜底在 ipc.ts。
      const mimeType = mimeFromExt(key)
      if (size >= threshold && driver.multipartUpload) {
        const partSize = Math.max(settings.partSizeMB * 1024 * 1024, driver.caps.minPartSize)
        const resumed = getTask(task.id)?.checkpoint
        const res = await driver.multipartUpload(task.bucket, key, task.localPath, {
          partSize,
          mimeType,
          checkpoint: resumed,
          onProgress,
          onCheckpoint: (cp: unknown) => saveCheckpoint(task.id, cp),
          token,
          throttle
        })
        meta = res.meta
      } else {
        meta = await driver.putObject(task.bucket, key, task.localPath, { mimeType, onProgress, token, throttle })
      }
      clearCheckpoint(task.id)
      updateTaskProgress(task.id, size)
      setStatus('success')
    } catch (e) {
      const msg = errText(e)
      const action = this.requested.get(task.id)
      this.requested.delete(task.id)
      if (action === 'pause') setStatus('paused')
      else if (action === 'cancel' || msg.includes('取消') || msg.includes('abort') || msg.includes('AbortError')) {
        setStatus('canceled')
      } else {
        logger.error('upload', `上传失败：${task.key}`, msg)
        setStatus('failed', msg)
      }
    } finally {
      this.running.delete(task.id)
      void this.kick()
    }
  }

  private broadcast(task: TransferTask | undefined): void {
    if (task) emitTaskEvent(TASK_CHANNELS.update, task)
  }

  /** 取消/暂停进行中的任务：中断当前请求（checkpoint 保留，可续传） */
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
    if (t && (t.status === 'paused' || t.status === 'canceled' || t.status === 'failed')) {
      updateTaskStatus(id, 'pending')
      void this.kick()
    }
  }

  retry(id: string): void {
    this.resume(id)
  }
}

export const dirnameOf = dirname
