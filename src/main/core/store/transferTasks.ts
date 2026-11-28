// 传输任务持久化（需求 6.3.7 / 6.4.4：队列持久化，重启可恢复；分片 checkpoint 持久化）
import { randomUUID } from 'crypto'
import { getDb, nowIso } from './db'
import type { ConflictPolicy, TaskKind, TaskStatus, TransferTask } from '@shared/types'

type SQLVal = string | number | bigint | Uint8Array | null

interface TaskRow {
  id: string
  kind: TaskKind
  local_path: string
  account_id: string
  bucket: string
  key: string
  size: number
  transferred: number
  status: TaskStatus
  error: string | null
  conflict_policy: ConflictPolicy
  checkpoint: string | null
  created_at: string
  updated_at: string
}

function rowToTask(r: TaskRow): TransferTask {
  return {
    id: r.id,
    kind: r.kind,
    localPath: r.local_path,
    accountId: r.account_id,
    bucket: r.bucket,
    key: r.key,
    size: r.size,
    transferred: r.transferred,
    status: r.status,
    error: r.error ?? undefined,
    conflictPolicy: r.conflict_policy,
    checkpoint: r.checkpoint ? JSON.parse(r.checkpoint) : undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function insertTask(t: {
  kind: TaskKind
  localPath: string
  accountId: string
  bucket: string
  key: string
  size: number
  conflictPolicy: ConflictPolicy
}): TransferTask {
  const id = randomUUID()
  const now = nowIso()
  getDb()
    .prepare(
      `INSERT INTO transfer_tasks (id, kind, local_path, account_id, bucket, key, size, transferred, status, conflict_policy, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,0,'pending',?,?,?)`
    )
    .run(id, t.kind, t.localPath, t.accountId, t.bucket, t.key, t.size, t.conflictPolicy, now, now)
  return { id, ...t, transferred: 0, status: 'pending', createdAt: now, updatedAt: now }
}

export function getTask(id: string): TransferTask | undefined {
  const r = getDb().prepare('SELECT * FROM transfer_tasks WHERE id = ?').get(id) as unknown as
    | TaskRow
    | undefined
  return r ? rowToTask(r) : undefined
}

export function listTasks(kind?: TaskKind, statuses?: TaskStatus[]): TransferTask[] {
  const conds: string[] = []
  const vals: SQLVal[] = []
  if (kind) {
    conds.push('kind = ?')
    vals.push(kind)
  }
  if (statuses?.length) {
    conds.push(`status IN (${statuses.map(() => '?').join(',')})`)
    vals.push(...statuses)
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const rows = getDb()
    .prepare(`SELECT * FROM transfer_tasks ${where} ORDER BY created_at DESC LIMIT 500`)
    .all(...vals) as unknown as TaskRow[]
  return rows.map(rowToTask)
}

export function updateTaskStatus(id: string, status: TaskStatus, error?: string): void {
  const vals: SQLVal[] = [status, error ?? null, nowIso(), id]
  getDb()
    .prepare('UPDATE transfer_tasks SET status = ?, error = ?, updated_at = ? WHERE id = ?')
    .run(...vals)
}

export function updateTaskProgress(id: string, transferred: number, checkpointJson?: string): void {
  const vals: SQLVal[] = [transferred, checkpointJson ?? null, nowIso(), id]
  getDb()
    .prepare('UPDATE transfer_tasks SET transferred = ?, checkpoint = COALESCE(?, checkpoint), updated_at = ? WHERE id = ?')
    .run(...vals)
}

export function saveCheckpoint(id: string, checkpoint: unknown): void {
  const vals: SQLVal[] = [JSON.stringify(checkpoint), nowIso(), id]
  getDb()
    .prepare('UPDATE transfer_tasks SET checkpoint = ?, updated_at = ? WHERE id = ?')
    .run(...vals)
}

export function clearCheckpoint(id: string): void {
  getDb().prepare('UPDATE transfer_tasks SET checkpoint = NULL WHERE id = ?').run(id)
}

/** 应用重启后：把上次中断的任务重新置为 pending（带 checkpoint 续传，需求 7.2.2） */
export function recoverInterrupted(): void {
  getDb()
    .prepare("UPDATE transfer_tasks SET status = 'pending', updated_at = ? WHERE status IN ('running','paused')")
    .run(nowIso())
}

export function removeTasks(ids: string[]): void {
  const st = getDb().prepare('DELETE FROM transfer_tasks WHERE id = ?')
  for (const id of ids) st.run(id)
}
