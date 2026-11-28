// 渲染层全局类型（Vue）
declare global {
  interface Window {
    api: {
      invoke: (channel: string, payload?: unknown) => Promise<unknown>
      on: (channel: string, cb: (payload: unknown) => void) => () => void
      getPathForFile: (file: File) => string
    }
  }
}

export {}
