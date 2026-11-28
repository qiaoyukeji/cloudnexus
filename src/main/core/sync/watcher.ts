// 文件监听自动同步（需求 6.5.6.2 / 7.4：chokidar + 防抖合批 + 溢出降级全量校对）
import chokidar from 'chokidar'
import { relative } from 'path'
import { getSettings } from '../store/settings'
import { listSyncTasks } from '../store/syncStore'
import { errText } from '../drivers/util'
import { emitTaskEvent, TASK_CHANNELS } from '../transfer/taskEvents'
import { PathFilter } from './filters'
import type { SyncEngine } from './syncEngine'
import type { SyncTaskConfig } from '@shared/types'

/** 单个防抖窗口内事件数上限：超出触发全量校对兜底（需求 7.4.3） */
const OVERFLOW_THRESHOLD = 2000

export class SyncWatcher {
  private watchers = new Map<string, chokidar.FSWatcher>()
  private timers = new Map<string, NodeJS.Timeout>()
  private eventCount = new Map<string, number>()
  private pendingRun = new Set<string>()
  private firing = new Set<string>()

  constructor(private engine: SyncEngine) {}

  /** 按当前任务配置对齐监听器（任务创建/更新/删除后调用） */
  syncAll(): void {
    const tasks = listSyncTasks()
    const wanted = new Set(tasks.filter((t) => t.enabled && t.autoWatch).map((t) => t.id))
    for (const id of [...this.watchers.keys()]) {
      if (!wanted.has(id)) this.stop(id)
    }
    for (const t of tasks) {
      if (wanted.has(t.id)) this.ensure(t)
    }
    // 运行结束后续跑 pending（监听期间同步占用时的事件不丢，需求 7.4.3）
    this.engine.onRunFinish = (id) => {
      if (this.pendingRun.has(id)) {
        this.pendingRun.delete(id)
        setTimeout(() => this.fire(id), 1500)
      }
    }
  }

  private ensure(task: SyncTaskConfig): void {
    if (this.watchers.has(task.id)) return
    const filter = new PathFilter({ include: task.includePatterns, exclude: task.excludePatterns })
    const root = task.localDir
    const watcher = chokidar.watch(root, {
      ignoreInitial: true,
      ignored: (p: string, st?: { isDirectory(): boolean }) => {
        const rel = relative(root, p).replace(/\\/g, '/')
        if (!rel) return false
        if (st?.isDirectory()) return !filter.canEnterDir(rel)
        return !filter.match(rel)
      },
      awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 }
    })
    const onEvent = (): void => this.onEvent(task.id)
    watcher
      .on('add', onEvent)
      .on('change', onEvent)
      .on('unlink', onEvent)
      .on('addDir', onEvent)
      .on('unlinkDir', onEvent)
      .on('error', () => {
        // 监听错误不中断；周期同步/全量校对兜底
      })
    this.watchers.set(task.id, watcher)
    this.eventCount.set(task.id, 0)
  }

  private onEvent(id: string): void {
    this.eventCount.set(id, (this.eventCount.get(id) ?? 0) + 1)
    const prev = this.timers.get(id)
    if (prev) clearTimeout(prev)
    this.timers.set(
      id,
      setTimeout(
        () => {
          const n = this.eventCount.get(id) ?? 0
          this.eventCount.set(id, 0)
          if (n > OVERFLOW_THRESHOLD) {
            // 溢出：跳过本次增量，重建对比基准
            void this.engine
              .reconcile(id)
              .catch((e) => emitTaskEvent(TASK_CHANNELS.syncError, { taskId: id, error: errText(e), trigger: 'watch' }))
            return
          }
          this.fire(id)
        },
        Math.max(0.5, getSettings().watchDebounceSeconds) * 1000
      )
    )
  }

  private fire(id: string): void {
    if (this.firing.has(id) || this.engine.isRunning(id)) {
      this.pendingRun.add(id)
      return
    }
    this.firing.add(id)
    this.engine
      .runTask(id)
      .catch((e) => {
        const msg = errText(e)
        if (msg.includes('正在运行')) this.pendingRun.add(id)
        else emitTaskEvent(TASK_CHANNELS.syncError, { taskId: id, error: msg, trigger: 'watch' })
      })
      .finally(() => {
        this.firing.delete(id)
      })
  }

  stop(id: string): void {
    const w = this.watchers.get(id)
    if (w) void w.close()
    this.watchers.delete(id)
    const t = this.timers.get(id)
    if (t) clearTimeout(t)
    this.timers.delete(id)
  }

  stopAll(): void {
    for (const id of [...this.watchers.keys()]) this.stop(id)
  }
}
