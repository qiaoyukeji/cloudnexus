// 本地数据库：node:sqlite（Electron 38 内置 Node 22.18+，无原生编译依赖）
// 安全说明：以下 SQL 全部为代码内静态常量，不拼接任何用户输入；运行时数据一律走参数化查询（StatementSync 的 ? 绑定）
import { DatabaseSync } from 'node:sqlite'
import { join } from 'path'

let db: DatabaseSync | null = null

const SCHEMA_STATEMENTS: string[] = [
  `PRAGMA journal_mode=WAL`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    vendor TEXT NOT NULL,
    credentials_cipher TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    label TEXT,
    url_template TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS transfer_tasks (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    local_path TEXT NOT NULL,
    account_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    key TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    transferred INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    conflict_policy TEXT NOT NULL DEFAULT 'rename',
    checkpoint TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sync_tasks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    local_dir TEXT NOT NULL,
    account_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    remote_prefix TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL,
    exclude_patterns TEXT NOT NULL DEFAULT '[]',
    include_patterns TEXT NOT NULL DEFAULT '[]',
    mirror_delete INTEGER NOT NULL DEFAULT 0,
    propagate_delete INTEGER NOT NULL DEFAULT 1,
    schedule_minutes INTEGER NOT NULL DEFAULT 0,
    auto_watch INTEGER NOT NULL DEFAULT 0,
    conflict_resolve TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    locked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_run_at TEXT,
    last_summary TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sync_snapshots (
    task_id TEXT NOT NULL,
    path TEXT NOT NULL,
    side TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime TEXT NOT NULL,
    hash TEXT,
    PRIMARY KEY (task_id, path, side)
  )`,
  `CREATE TABLE IF NOT EXISTS sync_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    path TEXT NOT NULL,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
  bytes INTEGER,
  error TEXT,
  at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_logs_run ON sync_logs(run_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_kind_status ON transfer_tasks(kind, status)`
]

/**
 * 当前 schema 版本（审计 P2-6）。
 * 结构变更时 +1，并在 MIGRATIONS 中补齐对应升级步骤。
 * 版本号存于 SQLite 的 user_version PRAGMA，不额外建表。
 */
const SCHEMA_VERSION = 1

/**
 * 版本化迁移步骤：每个步骤把库从 to-1 升到 to。
 * 步骤内部必须幂等（旧库可能已含目标列），以便在既有用户库上安全重放。
 */
const MIGRATIONS: Array<{ to: number; up: () => void }> = [
  {
    to: 1,
    up: () => {
      // v1：后补的历史列（旧版本库缺失）
      addColumn('accounts', 'url_template', 'url_template TEXT')
      addColumn('sync_tasks', 'schedule_minutes', 'schedule_minutes INTEGER NOT NULL DEFAULT 0')
      addColumn('sync_tasks', 'auto_watch', 'auto_watch INTEGER NOT NULL DEFAULT 0')
      addColumn('sync_tasks', 'conflict_resolve', 'conflict_resolve TEXT')
    }
  }
]

export function initDb(dir: string): void {
  db = new DatabaseSync(join(dir, 'cloudstore.db'))
  for (const sql of SCHEMA_STATEMENTS) {
    db.prepare(sql).run()
  }
  migrate()
}

/** 读取库当前的 schema 版本（从未设置过时为 0） */
function currentVersion(): number {
  if (!db) return 0
  const row = db.prepare('PRAGMA user_version').get() as unknown as { user_version?: number } | undefined
  return Number(row?.user_version ?? 0)
}

/** 写入 schema 版本（PRAGMA 赋值不支持参数绑定，此处仅写入内部常量整数） */
function setVersion(v: number): void {
  if (!db) return
  db.prepare(`PRAGMA user_version = ${Math.trunc(v)}`).run()
}

/** 旧库升级：按版本号逐步执行迁移，步骤在事务中完成 */
function migrate(): void {
  if (!db) return
  let v = currentVersion()
  const steps = MIGRATIONS.filter((m) => m.to > v).sort((a, b) => a.to - b.to)
  for (const step of steps) {
    withTransaction(() => step.up())
    setVersion(step.to)
    v = step.to
  }
}

/** 缺失列补齐（静态列名，参数化执行） */
function addColumn(table: string, col: string, ddl: string): void {
  if (!db) return
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(
    (r) => r.name
  )
  if (!cols.includes(col)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run()
}

/** 事务嵌套深度：0 表示当前不在事务中 */
let txDepth = 0

/**
 * 事务包装（审计 P2-6）。
 * node:sqlite 不支持嵌套 BEGIN，内层调用直接并入外层事务。
 */
export function withTransaction<T>(fn: () => T): T {
  const d = getDb()
  if (txDepth > 0) {
    txDepth++
    try {
      return fn()
    } finally {
      txDepth--
    }
  }
  d.exec('BEGIN')
  txDepth = 1
  try {
    const result = fn()
    d.exec('COMMIT')
    return result
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* 回滚失败时保留原始异常 */
    }
    throw e
  } finally {
    txDepth = 0
  }
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('database not initialized')
  return db
}

export function nowIso(): string {
  return new Date().toISOString()
}
