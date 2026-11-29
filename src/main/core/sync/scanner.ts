// 本地目录扫描器（需求 6.5：同步前置；符号链接默认不跟随、隐藏/系统文件可跳过——需求 7.1.3）
//
// 审计 P1-13：原实现全程 readdirSync 递归，大目录会冻结主进程（UI 无响应）。
// 现改为 fs/promises 异步遍历，把主线程让给渲染进程；同时排除自身产生的临时产物
// （`.syncing` 下载临时文件与回收站目录），避免它们被当成用户文件同步上去。
import { opendir, lstat, stat } from 'fs/promises'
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

/** 扫描时必须跳过的目录名（回收站等自身产物） */
const EXCLUDED_DIR_NAMES = new Set(['.cloudnexus-recycle', 'recycle', '.recycle'])
/** 扫描时必须跳过的文件后缀（下载中间产物） */
const EXCLUDED_SUFFIXES = ['.syncing']

function isExcludedName(name: string): boolean {
  if (EXCLUDED_DIR_NAMES.has(name)) return true
  return EXCLUDED_SUFFIXES.some((suf) => name.endsWith(suf))
}

export async function scanLocalDir(
  rootDir: string,
  filter: PathFilter,
  opts?: ScanOptions
): Promise<Map<string, LocalFileEntry>> {
  const followSymlinks = opts?.followSymlinks ?? false
  const skipHidden = opts?.skipHidden ?? true
  const root = toLongPath(rootDir)
  const result = new Map<string, LocalFileEntry>()

  // 迭代式遍历：用显式栈代替递归，避免深目录爆栈；
  // 每层目录单独打开句柄并及时关闭，避免长时间占用文件描述符
  const stack: Array<{ absDir: string; relDir: string }> = [{ absDir: root, relDir: '' }]
  while (stack.length) {
    const cur = stack.pop()!
    if (!filter.canEnterDir(cur.relDir)) continue

    let names: string[]
    try {
      const dir = await opendir(cur.absDir)
      names = []
      for await (const entry of dir) {
        names.push(entry.name)
      }
    } catch {
      continue // 无权限/已消失，跳过该目录
    }

    for (const name of names) {
      if (skipHidden && name.startsWith('.')) continue
      if (isExcludedName(name)) continue
      const abs = join(cur.absDir, name)
      const rel = cur.relDir ? `${cur.relDir}/${name}` : name

      let st: Awaited<ReturnType<typeof lstat>>
      try {
        st = await lstat(abs)
      } catch {
        continue
      }
      const isLink = st.isSymbolicLink()
      if (isLink && !followSymlinks) continue

      // 需要跟随软链时再 stat 一次取目标信息；失败则跳过
      let target = st
      if (isLink) {
        try {
          target = await stat(abs)
        } catch {
          continue
        }
      }

      if (target.isDirectory()) {
        stack.push({ absDir: abs, relDir: rel })
      } else if (target.isFile()) {
        if (!filter.match(rel)) continue
        result.set(rel, { path: rel, size: target.size, mtime: new Date(target.mtimeMs).toISOString() })
      }
      // 其他类型（设备/管道等）跳过
    }
  }

  return result
}
