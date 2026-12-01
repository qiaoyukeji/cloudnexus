// 同步任务配置 / 快照 / 运行日志持久化（需求 6.5.1.3 / 6.5.6.3）
import { randomUUID } from 'crypto'
import { getDb, nowIso, withTransaction } from './db'
import { normalizeRemotePrefix } from '@shared/remotePath'
import type { SyncDiffEntry, SyncMode, SyncRunLogEntry, SyncRunSummary, SyncTaskConfig, SyncTaskView } from '@shared/types'

interface SyncTaskRow {
  id: string
  name: string
  local_dir: string
  account_id: string
  bucket: string
  remote_prefix: string
  mode: SyncMode
  exclude_patterns: string
  include_patterns: string
  mirror_delete: number
  propagate_delete: number
  schedule_minutes: number
  auto_watch: number
  conflict_resolve: string | null
  enabled: number
  locked: number
  created_at: string
  last_run_at: string | null
  last_summary: string | null
}

function rowToConfig(r: SyncTaskRow): SyncTaskConfig {
  return {
    id: r.id,
    name: r.name,
    localDir: r.local_dir,
    accountId: r.account_id,
    bucket: r.bucket,
    // 归一化：用户手填的前缀可能缺尾部斜杠，又拍云等厂商会因此 404 / 落点错位。
    // 在读取层统一修正，保证下游（列举、上传、rel 计算）拿到一致的目录语义。
    remotePrefix: normalizeRemotePrefix(r.remote_prefix),
    mode: r.mode,
    excludePatterns: JSON.parse(r.exclude_patterns) as string[],
    includePatterns: JSON.parse(r.include_patterns) as string[],
    mirrorDelete: r.mirror_delete === 1,
    propagateDelete: r.propagate_delete === 1,
    scheduleMinutes: r.schedule_minutes ?? 0,
    autoWatch: r.auto_watch === 1,
    conflictResolve: (r.conflict_resolve as SyncTaskConfig['conflictResolve']) ?? undefined,
    enabled: r.enabled === 1,
    createdAt: r.created_at
  }
}

export function listSyncTasks(): SyncTaskView[] {
  const rows = getDb()
    .prepare('SELECT * FROM sync_tasks ORDER BY created_at DESC')
    .all() as unknown as SyncTaskRow[]
  return rows.map((r) => {
    const cfg = rowToConfig(r)
    return {
      ...cfg,
      lastRunAt: r.last_run_at ?? undefined,
      lastSummary: r.last_summary ? (JSON.parse(r.last_summary) as SyncRunSummary) : undefined,
      locked: r.locked === 1
    }
  })
}

export function getSyncTask(id: string): SyncTaskView | undefined {
  return listSyncTasks().find((t) => t.id === id)
}

export function createSyncTask(input: Omit<SyncTaskConfig, 'id' | 'createdAt'>): SyncTaskConfig {
  const id = randomUUID()
  const now = nowIso()
  getDb()
    .prepare(
      `INSERT INTO sync_tasks (id, name, local_dir, account_id, bucket, remote_prefix, mode,
        exclude_patterns, include_patterns, mirror_delete, propagate_delete,
        schedule_minutes, auto_watch, conflict_resolve, enabled, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`
    )
    .run(
      id,
      input.name,
      input.localDir,
      input.accountId,
      input.bucket,
      normalizeRemotePrefix(input.remotePrefix),
      input.mode,
      JSON.stringify(input.excludePatterns),
      JSON.stringify(input.includePatterns),
      input.mirrorDelete ? 1 : 0,
      input.propagateDelete ? 1 : 0,
      input.scheduleMinutes ?? 0,
      input.autoWatch ? 1 : 0,
      input.conflictResolve ?? null,
      now
    )
  return { ...input, id, createdAt: now }
}

export function updateSyncTask(id: string, patch: Partial<SyncTaskConfig>): void {
  const sets: string[] = []
  const vals: Array<string | number | null> = []
  const map: Array<[keyof SyncTaskConfig, string, (v: unknown) => string | number | null]> = [
    ['name', 'name = ?', (v) => v as string],
    ['localDir', 'local_dir = ?', (v) => v as string],
    ['accountId', 'account_id = ?', (v) => v as string],
    ['bucket', 'bucket = ?', (v) => v as string],
    ['remotePrefix', 'remote_prefix = ?', (v) => normalizeRemotePrefix(v as string)],
    ['mode', 'mode = ?', (v) => v as string],
    ['excludePatterns', 'exclude_patterns = ?', (v) => JSON.stringify(v)],
    ['includePatterns', 'include_patterns = ?', (v) => JSON.stringify(v)],
    ['mirrorDelete', 'mirror_delete = ?', (v) => (v ? 1 : 0)],
    ['propagateDelete', 'propagate_delete = ?', (v) => (v ? 1 : 0)],
    ['scheduleMinutes', 'schedule_minutes = ?', (v) => Number(v) || 0],
    ['autoWatch', 'auto_watch = ?', (v) => (v ? 1 : 0)],
    ['conflictResolve', 'conflict_resolve = ?', (v) => (v as string) ?? null],
    ['enabled', 'enabled = ?', (v) => (v ? 1 : 0)]
  ]
  for (const [key, sql, conv] of map) {
    if (patch[key] !== undefined) {
      sets.push(sql)
      vals.push(conv(patch[key]))
    }
  }
  if (!sets.length) return
  vals.push(id)
  getDb()
    .prepare(`UPDATE sync_tasks SET ${sets.join(', ')} WHERE id = ?`)
    .run(...vals)
}

export function deleteSyncTask(id: string): void {
  const db = getDb()
  db.prepare('DELETE FROM sync_tasks WHERE id = ?').run(id)
  db.prepare('DELETE FROM sync_snapshots WHERE task_id = ?').run(id)
  db.prepare('DELETE FROM sync_logs WHERE task_id = ?').run(id)
}

/** 任务互斥与失败锁定（需求 6.5.1.4，对齐 rclone bisync） */
export function setTaskLocked(id: string, locked: boolean): void {
  getDb().prepare('UPDATE sync_tasks SET locked = ? WHERE id = ?').run(locked ? 1 : 0, id)
}

export function markRunFinished(id: string, summary: SyncRunSummary): void {
  getDb()
    .prepare('UPDATE sync_tasks SET last_run_at = ?, last_summary = ?, locked = 0 WHERE id = ?')
    .run(nowIso(), JSON.stringify(summary), id)
}

// ---------- 快照 ----------

export interface SnapshotEntry {
  path: string
  local?: { size: number; mtime: string }
  remote?: { size: number; mtime: string; hash?: string }
}

export function loadSnapshot(taskId: string): Map<string, SnapshotEntry> {
  const rows = getDb()
    .prepare('SELECT * FROM sync_snapshots WHERE task_id = ?')
    .all(taskId) as unknown as Array<{
    path: string
    side: string
    size: number
    mtime: string
    hash: string | null
  }>
  const map = new Map<string, SnapshotEntry>()
  for (const r of rows) {
    const e = map.get(r.path) ?? { path: r.path }
    if (r.side === 'local') e.local = { size: r.size, mtime: r.mtime }
    else e.remote = { size: r.size, mtime: r.mtime, hash: r.hash ?? undefined }
    map.set(r.path, e)
  }
  return map
}

export function saveSnapshot(taskId: string, entries: Iterable<SnapshotEntry>): void {
  // 审计 P2-6：整体删除 + 逐条插入必须在一个事务内，
  // 否则中途失败会留下「快照被清空但只写了一半」的损坏状态
  withTransaction(() => {
    const db = getDb()
    db.prepare('DELETE FROM sync_snapshots WHERE task_id = ?').run(taskId)
    const st = db.prepare(
      'INSERT OR REPLACE INTO sync_snapshots (task_id, path, side, size, mtime, hash) VALUES (?,?,?,?,?,?)'
    )
    for (const e of entries) {
      if (e.local) st.run(taskId, e.path, 'local', e.local.size, e.local.mtime, null)
      if (e.remote) st.run(taskId, e.path, 'remote', e.remote.size, e.remote.mtime, e.remote.hash ?? null)
    }
  })
}

// ---------- 运行日志 ----------

export function writeRunLog(runId: string, taskId: string, entry: SyncDiffEntry & { status: string; bytes?: number; error?: string }): void {
  getDb()
    .prepare(
      'INSERT INTO sync_logs (run_id, task_id, path, action, status, bytes, error, at) VALUES (?,?,?,?,?,?,?,?)'
    )
    .run(runId, taskId, entry.path, entry.action, entry.status, entry.bytes ?? null, entry.error ?? null, nowIso())
}

export function listRunLogs(taskId: string, limit = 200): Array<SyncRunLogEntry & { runId: string }> {
  const rows = getDb()
    .prepare(
      'SELECT run_id, path, action, status, bytes, error, at FROM sync_logs WHERE task_id = ? ORDER BY id DESC LIMIT ?'
    )
    .all(taskId, limit) as unknown as Array<{
    run_id: string
    path: string
    action: string
    status: string
    bytes: number | null
    error: string | null
    at: string
  }>
  return rows.map((r) => ({
    runId: r.run_id,
    path: r.path,
    action: r.action as SyncRunLogEntry['action'],
    status: r.status as SyncRunLogEntry['status'],
    bytes: r.bytes ?? undefined,
    error: r.error ?? undefined,
    at: r.at
  }))
}
