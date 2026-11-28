// 任务事件广播：main → renderer 进度推送（IPC 推送通道）
type Listener = (channel: string, payload: unknown) => void

let listener: Listener | null = null

export function setTaskEventListener(l: Listener | null): void {
  listener = l
}

export function emitTaskEvent(channel: string, payload: unknown): void {
  try {
    listener?.(channel, payload)
  } catch {
    // 推送失败不影响任务执行
  }
}

export const TASK_CHANNELS = {
  progress: 'task:progress',
  update: 'task:update',
  syncLog: 'sync:log',
  syncDone: 'sync:done',
  syncError: 'sync:error'
} as const
