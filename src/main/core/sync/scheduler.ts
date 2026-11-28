// 定时同步调度器（需求 6.5.6.2：周期触发 + 睡眠/关机错过后启动补跑一次）
import { errText } from '../drivers/util'
import { listSyncTasks } from '../store/syncStore'
import { emitTaskEvent, TASK_CHANNELS } from '../transfer/taskEvents'
import type { SyncEngine } from './syncEngine'

const TICK_MS = 30_000

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null
  private firing = new Set<string>()

  constructor(private engine: SyncEngine) {}

  start(): void {
    // 启动补跑：错过的周期立即执行一次
    void this.tick()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async tick(): Promise<void> {
    const tasks = listSyncTasks()
    const now = Date.now()
    for (const t of tasks) {
      if (!t.enabled || t.locked || t.scheduleMinutes <= 0) continue
      if (this.engine.isRunning(t.id) || this.firing.has(t.id)) continue
      const last = t.lastRunAt ? Date.parse(t.lastRunAt) : 0
      if (now - last < t.scheduleMinutes * 60_000) continue
      this.firing.add(t.id)
      try {
        await this.engine.runTask(t.id)
      } catch (e) {
        emitTaskEvent(TASK_CHANNELS.syncError, { taskId: t.id, error: errText(e), trigger: 'scheduled' })
      } finally {
        this.firing.delete(t.id)
      }
    }
  }
}
