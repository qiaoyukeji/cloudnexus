// 应用图标路径解析（窗口图标 + 托盘图标共用）
import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

/**
 * 应用图标文件路径。
 *
 * 打包后应用代码位于 app.asar 内，而 nativeImage 的图像解码器走的是原生文件读取，
 * **读不了 asar 虚拟路径** —— 直接指向 app.asar 里的图片会得到空图（托盘无图标、窗口无图标）。
 * 因此 electron-builder 用 extraResources 把图标复制一份到 resources/ 下（asar 外），运行时优先取它。
 *
 * 候选顺序：resources（打包态）→ app 目录（开发态）→ cwd（兜底）
 */
export function appIconPath(): string {
  const candidates = [
    join(process.resourcesPath, 'icon.png'),
    join(app.getAppPath(), 'build', 'icon.png'),
    join(process.cwd(), 'build', 'icon.png')
  ]
  return candidates.find((p) => existsSync(p)) ?? candidates[1]
}
