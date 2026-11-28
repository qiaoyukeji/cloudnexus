// 三方对比算法（three-way merge，需求 6.5.3，对齐 rclone bisync 语义）
// 以快照为基准，对 本地现状/云端现状/快照 推导变更计划
import type { SyncDiffAction, SyncDiffEntry, SyncMode } from '@shared/types'
import type { LocalFileEntry } from './scanner'

export interface RemoteEntry {
  size: number
  mtime: string
  hash?: string
}

export interface SnapshotEntryLite {
  local?: { size: number; mtime: string }
  remote?: { size: number; mtime: string; hash?: string }
}

export interface DifferOptions {
  mode: SyncMode
  mirrorDelete: boolean
  propagateDelete: boolean
}

type LocalMap = Map<string, LocalFileEntry>
type RemoteMap = Map<string, RemoteEntry>
type SnapshotMap = Map<string, SnapshotEntryLite>

const sameSizeMtime = (a?: { size: number; mtime: string }, b?: { size: number; mtime: string }): boolean =>
  !!a && !!b && a.size === b.size && a.mtime === b.mtime

const sameHash = (a?: string, b?: string): boolean =>
  a !== undefined && b !== undefined && a === b

/**
 * 生成变更计划。
 * 安全规则（需求 6.5.5.5 / 12.3）：快照为空（首次同步）时不产生任何删除动作。
 */
export function threeWayDiff(
  local: LocalMap,
  remote: RemoteMap,
  snapshot: SnapshotMap,
  opts: DifferOptions
): SyncDiffEntry[] {
  const plan: SyncDiffEntry[] = []
  const firstRun = snapshot.size === 0
  const paths = new Set<string>([...local.keys(), ...remote.keys(), ...snapshot.keys()])
  const localChanged = (p: string): boolean => {
    const L = local.get(p)
    const S = snapshot.get(p)?.local
    return !!L && !sameSizeMtime(L, S)
  }
  const remoteChanged = (p: string): boolean => {
    const R = remote.get(p)
    const S = snapshot.get(p)?.remote
    if (!R) return false
    if (!S) return true
    if (sameHash(R.hash, S.hash)) return false
    return !sameSizeMtime(R, S)
  }

  for (const p of paths) {
    const L = local.get(p)
    const R = remote.get(p)
    const S = snapshot.get(p)

    if (L && !R) {
      // 本地有、云端无
      if (S?.remote) {
        // 云端曾有 → 云端在快照后被删除
        if (opts.mode === 'bidirectional') {
          if (opts.propagateDelete && !firstRun) {
            plan.push({ path: p, action: 'deleteLocal', detail: '云端删除传播' })
          } else if (!firstRun) {
            // 传播关闭：云端文件恢复回本地（需求 6.5.4）
            plan.push({ path: p, action: 'download', remoteSize: S.remote.size, remoteMtime: S.remote.mtime, detail: '传播关闭，云端已删除的文件恢复回本地' })
          }
        } else if (opts.mode === 'download') {
          if (opts.mirrorDelete && !firstRun) {
            plan.push({ path: p, action: 'deleteLocal', detail: '镜像删除：本地多余文件' })
          }
          // 否则云端变更不回写，保留本地
        } else {
          // 上传模式：本地为备份源，云端删除 → 重新上传恢复（cloud = local 副本）
          plan.push({ path: p, action: 'upload', localSize: L.size, localMtime: L.mtime, detail: '云端已删除，按备份语义重新上传' })
        }
      } else {
        // 云端从未有：本地新增
        if (opts.mode === 'download') {
          if (opts.mirrorDelete && !firstRun) {
            plan.push({ path: p, action: 'deleteLocal', detail: '镜像删除：本地多余文件' })
          }
          // 下载模式本地新增不上传
        } else {
          plan.push({ action: 'upload', path: p, localSize: L.size, localMtime: L.mtime })
        }
      }
      continue
    }

    if (!L && R) {
      // 本地无、云端有
      if (S?.local) {
        // 本地曾有 → 本地删除
        if (opts.mode === 'bidirectional') {
          if (remoteChanged(p)) {
            plan.push({ path: p, action: 'conflict', detail: '本地已删除而云端已修改' })
          } else if (opts.propagateDelete && !firstRun) {
            plan.push({ path: p, action: 'deleteRemote', detail: '本地删除传播' })
          }
          // 传播关闭：云端保留，不动
        } else if (opts.mode === 'upload') {
          if (opts.mirrorDelete && !firstRun) {
            plan.push({ path: p, action: 'deleteRemote', detail: '镜像删除：云端多余文件' })
          }
          // 否则不动云端
        } else {
          // 下载模式：云端为源，本地删除 → 恢复下载
          plan.push({ path: p, action: 'download', remoteSize: R.size, remoteMtime: R.mtime, detail: '本地已删除，从云端恢复' })
        }
      } else {
        // 本地从未有：云端新增
        if (opts.mode === 'download' || opts.mode === 'bidirectional') {
          plan.push({ path: p, action: 'download', remoteSize: R.size, remoteMtime: R.mtime })
        }
        // 上传模式：云端新增不回写
      }
      continue
    }

    if (L && R) {
      const lc = localChanged(p)
      const rc = remoteChanged(p)
      if (!lc && !rc) continue
      if (lc && rc) {
        if (opts.mode === 'bidirectional') {
          plan.push({
            path: p,
            action: 'conflict',
            localSize: L.size,
            remoteSize: R.size,
            localMtime: L.mtime,
            remoteMtime: R.mtime,
            detail: '双方均已修改'
          })
        } else if (opts.mode === 'upload') {
          plan.push({ path: p, action: 'upload', localSize: L.size, localMtime: L.mtime, detail: '本地修改覆盖云端' })
        } else {
          plan.push({ path: p, action: 'download', remoteSize: R.size, remoteMtime: R.mtime, detail: '云端修改覆盖本地' })
        }
        continue
      }
      if (lc) {
        plan.push({ path: p, action: 'upload', localSize: L.size, localMtime: L.mtime })
      } else {
        if (opts.mode === 'download' || opts.mode === 'bidirectional') {
          plan.push({ path: p, action: 'download', remoteSize: R.size, remoteMtime: R.mtime })
        }
        // 上传模式：云端变更不回写
      }
    }
    // !L && !R：两侧均已删除 → 仅快照清理，无动作
  }
  return plan
}
