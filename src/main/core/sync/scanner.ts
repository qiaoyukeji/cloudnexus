// 本地目录扫描器（需求 6.5：同步前置；符号链接默认不跟随、隐藏/系统文件可配跳过——需求 7.1.3）
import { readdirSync, statSync, lstatSync } from 'fs'
import { join } from 'path'
import { toLongPath } from '../drivers/util'
import type { PathFilter } from './filters'

export interface LocalFileEntry {
  /** 相对路径（正斜杠，不含前导 ./） */
  path: string
  size: number
  /** Windows FILETIME 精度的本地 mtime（ISO） */
  mtime: string
}

export interface ScanOptions {
  followSymlinks?: boolean // 默认 false
  skipHidden?: boolean // 默认 true
}

export function scanLocalDir(rootDir: string, filter: PathFilter, opts?: ScanOptions): Map<string, LocalFileEntry> {
  const followSymlinks = opts?.followSymlinks ?? false
  const skipHidden = opts?.skipHidden ?? true
  const root = toLongPath(rootDir)
  const result = new Map<string, LocalFileEntry>()

  const walk = (absDir: string, relDir: string): void => {
    if (!filter.canEnterDir(relDir)) return
    let entries: string[]
    try {
      entries = readdirSync(absDir)
    } catch {
      return // 无权限/已消失，跳过并记录（由上层日志处理）
    }
    for (const name of entries) {
      if (skipHidden && name.startsWith('.')) continue
      const abs = join(absDir, name)
      const rel = relDir ? `${relDir}/${name}` : name
      let st
      try {
        st = followSymlinks ? statSync(abs) : lstatSync(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink() && !followSymlinks) continue
      if (st.isDirectory()) {
        walk(abs, rel)
      } else if (st.isFile()) {
        if (!filter.match(rel)) continue
        result.set(rel, { path: rel, size: st.size, mtime: new Date(st.mtimeMs).toISOString() })
      }
      // 其他类型（设备/管道等）跳过
    }
  }

  walk(root, '')
  return result
}
