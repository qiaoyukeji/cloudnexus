// preload：渲染进程唯一通信入口（contextIsolation 开启）
// 拖拽上传：Electron ≥32 的 File 对象不再携带 path，经 webUtils 解析真实路径
import { contextBridge, ipcRenderer, webUtils } from 'electron'

const api = {
  invoke: (channel: string, payload?: unknown): Promise<unknown> => ipcRenderer.invoke(channel, payload),
  on: (channel: string, cb: (payload: unknown) => void): (() => void) => {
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
