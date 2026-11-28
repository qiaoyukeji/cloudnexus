// 同步回收站服务（需求 6.5.4 软删除回收站的三期管理能力：列表/还原/彻底删除/清空）
// 目录结构：<binDir>/<yyyyMMdd>/<runId>/<相对路径>，manifest.json 记录原始绝对路径
import { mkdir, readFile, readdir, rename, rm, stat, copyFile, unlink } from 'fs/promises'
import { isAbsolute, join, dirname, relative, resolve } from 'path'
import { toLongPath } from '../drivers/util'

export interface RecycleEntry {
  date: string
  runId: string
  relPath: string
  originalAbs: string
  currentAbs: string
  size: number
  mtime: string
}

interface ManifestItem {
  relPath: string
  originalAbs: string
}

/**
 * 回收站内路径拼接（审计 P2-5）。
 * 原实现用字符串前缀比较，recycle 与 recycleEvil 这类同前缀兄弟目录可被绕过；
 * 这里改为规范化后的相对路径判定，必须严格位于 binDir 之内。
 */
function safeJoin(binDir: string, ...parts: string[]): string {
  const root = resolve(binDir)
  const p = resolve(join(root, ...parts))
  const rel = relative(root, p)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('路径越界')
  return p
}

/** 判断目标是否严格位于目录内部 */
function isInside(rootDir: string, target: string): boolean {
  const root = resolve(rootDir)
  const rel = relative(root, resolve(target))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 列出回收站全部条目 */
export async function listRecycle(binDir: string): Promise<RecycleEntry[]> {
  const out: RecycleEntry[] = []
  let dates: string[] = []
  try {
    dates = await readdir(binDir)
  } catch {
    return out
  }
  for (const date of dates) {
    let runIds: string[] = []
    try {
      runIds = await readdir(join(binDir, date))
    } catch {
      continue
    }
    for (const runId of runIds) {
      const manifestPath = join(binDir, date, runId, 'manifest.json')
      let items: ManifestItem[] = []
      try {
        items = JSON.parse(await readFile(manifestPath, 'utf-8')) as ManifestItem[]
      } catch {
        continue
      }
      for (const item of items) {
        const currentAbs = safeJoin(binDir, date, runId, item.relPath.replace(/\//g, '\\'))
        let size = 0
        let mtime = ''
        try {
          const st = await stat(currentAbs)
          size = st.size
          mtime = st.mtime.toISOString()
        } catch {
          continue // 物理文件已被清理
        }
        out.push({ date, runId, relPath: item.relPath, originalAbs: item.originalAbs, currentAbs, size, mtime })
      }
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1))
}

/** 还原到原始路径；占用时自动加后缀 */
export async function restoreRecycleEntry(binDir: string, entry: RecycleEntry): Promise<string> {
  const currentAbs = safeJoin(binDir, entry.date, entry.runId, entry.relPath.replace(/\//g, '\\'))
  let dest = toLongPath(entry.originalAbs)
  try {
    await stat(dest)
    // 目标已占用 → 复制语义后缀
    const dot = dest.lastIndexOf('.')
    const sep = Math.max(dest.lastIndexOf('\\'), dest.lastIndexOf('/'))
    const base = dot > sep ? dest.slice(0, dot) : dest
    const ext = dot > sep ? dest.slice(dot) : ''
    dest = `${base} (还原)${ext}`
  } catch {
    // 目标不存在，直接还原
  }
  await mkdir(dirname(dest), { recursive: true })
  try {
    await rename(currentAbs, dest)
  } catch {
    await copyFile(currentAbs, dest)
    await unlink(currentAbs)
  }
  await cleanupEmptyDirs(binDir, dirname(currentAbs))
  return dest
}

/** 彻底删除条目（必须位于回收站目录内） */
export async function deleteRecycleEntries(binDir: string, currentAbsList: string[]): Promise<void> {
  for (const abs of currentAbsList) {
    if (!isInside(binDir, abs)) throw new Error('路径越界：仅允许删除回收站内文件')
    await rm(resolve(abs), { force: true })
  }
}

/** 清空回收站 */
export async function clearRecycle(binDir: string): Promise<void> {
  await rm(binDir, { recursive: true, force: true })
  await mkdir(binDir, { recursive: true })
}

/** 自底向上清理空目录（最多到 binDir 为止） */
async function cleanupEmptyDirs(binDir: string, dir: string): Promise<void> {
  let cur = dir
  const root = binDir
  for (let i = 0; i < 10; i++) {
    if (cur.length <= root.length) return
    try {
      const rest = await readdir(cur)
      if (rest.length > 0) return
      await rm(cur, { force: true })
    } catch {
      return
    }
    cur = dirname(cur)
  }
}
