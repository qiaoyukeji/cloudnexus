import type { IpcResult } from '@shared/types'

export async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const res = (await window.api.invoke(channel, payload)) as IpcResult<T>
  if (!res.ok) throw new Error(res.error)
  return res.data
}

export function subscribe(channel: string, cb: (payload: unknown) => void): () => void {
  return window.api.on(channel, cb)
}

export function fmtSize(n?: number): string {
  if (n === undefined || n === null) return '-'
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(1)} ${units[i]}`
}

export function fmtSpeed(bps?: number): string {
  if (!bps) return '-'
  return `${fmtSize(bps)}/s`
}

export function fmtTime(iso?: string): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false })
}
