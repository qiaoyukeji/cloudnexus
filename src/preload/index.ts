// preload：渲染进程唯一通信入口（contextIsolation 开启）
// 拖拽上传：Electron ≥32 的 File 对象不再携带 path，经 webUtils 解析真实路径
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { isAllowedChannel, isAllowedEvent } from '@shared/ipcChannels'

const api = {
  /**
   * 唯一调用入口：仅放行白名单内的通道。
   * 渲染层若被注入，无法借此调用未登记的主进程能力。
   */
  invoke: (channel: string, payload?: unknown): Promise<unknown> => {
    if (!isAllowedChannel(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道：${channel}`))
    }
    return ipcRenderer.invoke(channel, payload)
  },
  on: (channel: string, cb: (payload: unknown) => void): (() => void) => {
    // 事件通道同样收窄到白名单（主进程 → 渲染层的推送方向）
    if (!isAllowedEvent(channel)) {
      throw new Error(`未授权的事件通道：${channel}`)
    }
    const handler = (_e: unknown, p: unknown): void => cb(p)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  getPathForFile: (file: File): string => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
