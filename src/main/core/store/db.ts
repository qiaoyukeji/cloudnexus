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

export function initDb(dir: string): void {
  db = new DatabaseSync(join(dir, 'cloudstore.db'))
  for (const sql of SCHEMA_STATEMENTS) {
    db.prepare(sql).run()
  }
  migrate()
}

/** 旧库升级：缺失列补齐（静态列名，参数化执行） */
function migrate(): void {
  if (!db) return
  const columns = (table: string): string[] =>
    (db!.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((r) => r.name)
  const addColumn = (table: string, col: string, ddl: string): void => {
    if (!columns(table).includes(col)) db!.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run()
  }
  addColumn('accounts', 'url_template', 'url_template TEXT')
  addColumn('sync_tasks', 'schedule_minutes', 'schedule_minutes INTEGER NOT NULL DEFAULT 0')
  addColumn('sync_tasks', 'auto_watch', 'auto_watch INTEGER NOT NULL DEFAULT 0')
  addColumn('sync_tasks', 'conflict_resolve', 'conflict_resolve TEXT')
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('database not initialized')
  return db
}

export function nowIso(): string {
  return new Date().toISOString()
}
