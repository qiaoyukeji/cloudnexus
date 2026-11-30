// 打包工具链的公共辅助：定位本机可用的 Electron 二进制与 Windows SDK。
//
// 存在的意义：electron-builder 默认从 GitHub 下载 Electron（151MB）与
// winCodeSign / windows-kits-bundle 工具包，国内网络必然超时。
// 本模块改为优先复用本机缓存与已装 SDK，让打包全程离线可跑。

import { existsSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/**
 * 定位本机可用的 Electron 发行包。
 * 优先用 zip 缓存（走解压、不触发 emptyDir），
 * 其次用 node_modules 里已解压的 dist 目录。
 * @param {string} root 项目根目录
 * @returns {string | null} 传给 electron-builder 的 -c.electronDist 值
 */
export function findLocalElectronDist(root) {
  // 1) electron 的 zip 缓存（文件名里的版本是 Electron 自身版本，与应用版本无关）
  const cacheRoot = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'electron', 'Cache')
    : join(homedir(), '.cache', 'electron')
  if (existsSync(cacheRoot)) {
    const hits = []
    for (const dir of readdirSync(cacheRoot)) {
      const sub = join(cacheRoot, dir)
      if (!existsSync(sub) || !statSync(sub).isDirectory()) continue
      for (const name of readdirSync(sub)) {
        if (/^electron-v\d+\.\d+\.\d+-win32-x64\.zip$/.test(name)) hits.push(join(sub, name))
      }
    }
    if (hits.length) return hits.sort().pop() ?? null
  }

  // 2) 已解压的发行包（node_modules 里就有）
  const local = join(root, 'node_modules', 'electron', 'dist')
  if (existsSync(join(local, 'electron.exe'))) return local

  return null
}

/**
 * 定位 Windows SDK 的工具目录（含 makeappx.exe / signtool.exe）。
 * @param {string} [hint] 手工指定的目录，优先于自动探测
 * @returns {string | null}
 */
export function findWindowsSdkPath(hint) {
  if (hint) {
    return existsSync(join(hint, 'makeappx.exe')) ? hint : null
  }
  const roots = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files\\Windows Kits\\10\\bin'
  ]
  const found = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const ver of readdirSync(root)) {
      const x64 = join(root, ver, 'x64')
      if (existsSync(join(x64, 'makeappx.exe'))) found.push({ ver, path: x64 })
    }
  }
  if (!found.length) return null
  // 取版本号最大的一个
  found.sort((a, b) => b.ver.localeCompare(a.ver, undefined, { numeric: true }))
  return found[0].path
}

/** 国内网络下 builder-binaries（NSIS 等）走镜像 */
export const BUILDER_BINARIES_MIRROR =
  process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
  'https://npmmirror.com/mirrors/electron-builder-binaries/'
