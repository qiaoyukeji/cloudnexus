// 统一共享类型：驱动元数据模型、账号、任务、同步、IPC 契约
// 驱动契约的单一来源在 cloudkit 中间层，本文件只保留应用专属类型并再导出契约。

import type { RestoreState, StorageClass, VendorId } from '../../cloudkit/src/contracts'

// 驱动契约的单一来源在 cloudkit 中间层，此处再导出以保留 @shared/types 的既有导入路径。
// 接新云只需改 cloudkit，不需要动应用类型定义。
export {
  VENDOR_LABELS,
  DEFAULT_CAPS,
  PREVIEW_IMAGE_EXTS,
  PREVIEW_TEXT_EXTS,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_TEXT_MAX_BYTES,
  PREVIEW_TEXT_READ_BYTES,
  previewKindByExt
} from '../../cloudkit/src/contracts'
export type {
  VendorId,
  StorageClass,
  RestoreState,
  ObjectMeta,
  ObjectPage,
  BucketStat,
  BucketInfo,
  DriverCaps,
  Throttle,
  AccountCredentials,
  ListOptions,
  TransferProgressCb,
  IStorageDriver
} from '../../cloudkit/src/contracts'

// ---------- 账号（应用层：凭据密文，明文永不落盘） ----------

export interface Account {
  id: string
  name: string
  vendor: VendorId
  /** 密文（safeStorage 加密后的 base64） */
  credentialsCipher: string
  enabled: boolean
  createdAt: string
  label?: string
  /** 自定义外链域名模板（公有桶直链用，如 https://cdn.example.com/{key}） */
  urlTemplate?: string
}

export interface AccountView extends Omit<Account, 'credentialsCipher'> {
  secretHint: string
}

// ---------- 传输任务 ----------

export type TaskKind = 'upload' | 'download'
export type TaskStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'success'
  | 'failed'
  | 'canceled'
  | 'skipped'

export type ConflictPolicy = 'overwrite' | 'skip' | 'rename'

export interface TransferTask {
  id: string
  kind: TaskKind
  /** 本地文件绝对路径（上传）或目标保存路径（下载） */
  localPath: string
  accountId: string
  bucket: string
  /** 对象 key */
  key: string
  size: number
  transferred: number
  status: TaskStatus
  speedBps?: number
  error?: string
  createdAt: string
  updatedAt: string
  /** 分片/断点续传状态（持久化，需求 6.3.2/6.4.2） */
  checkpoint?: unknown
  conflictPolicy: ConflictPolicy
}

export interface TaskProgressEvent {
  taskId: string
  transferred: number
  speedBps: number
  status?: TaskStatus
  error?: string
}

// ---------- 同步 ----------

export type SyncMode = 'upload' | 'download' | 'bidirectional'
export type SyncTrigger = 'manual' | 'scheduled' | 'watch'

/** 双向同步冲突裁决（需求 6.5.5：全局默认 + 任务级覆盖） */
export type ConflictResolve = 'newer' | 'older' | 'larger' | 'smaller' | 'keep-both' | 'mark'

export interface SyncTaskConfig {
  id: string
  name: string
  localDir: string
  accountId: string
  bucket: string
  /** 云端前缀（如 docs/2024/），空串表示桶根 */
  remotePrefix: string
  mode: SyncMode
  /** 通配符排除规则（需求 6.5.6.1） */
  excludePatterns: string[]
  /** 通配符包含规则；空 = 全部 */
  includePatterns: string[]
  /** 镜像删除（单向模式删除对侧多余文件，高危，默认关） */
  mirrorDelete: boolean
  /** 双向模式删除传播（默认开，强提示） */
  propagateDelete: boolean
  /** 定时同步间隔（分钟，0 = 手动） */
  scheduleMinutes: number
  /** 文件监听自动同步（chokidar 防抖触发） */
  autoWatch: boolean
  /** 任务级冲突裁决覆盖；空 = 用全局默认 */
  conflictResolve?: ConflictResolve
  enabled: boolean
  createdAt: string
}

export type SyncDiffAction = 'upload' | 'download' | 'deleteRemote' | 'deleteLocal' | 'conflict'

export interface SyncDiffEntry {
  path: string
  action: SyncDiffAction
  /** 冲突时：胜负侧提示 */
  detail?: string
  localSize?: number
  remoteSize?: number
  localMtime?: string
  remoteMtime?: string
}

export interface SyncRunLogEntry {
  path: string
  action: SyncDiffAction
  status: 'ok' | 'failed' | 'skipped'
  bytes?: number
  error?: string
  at: string
}

export interface SyncRunSummary {
  startedAt: string
  finishedAt: string
  uploaded: number
  downloaded: number
  deletedRemote: number
  deletedLocal: number
  conflicts: number
  failed: number
  skipped: number
  bytesTransferred: number
}

export interface SyncTaskView extends SyncTaskConfig {
  lastRunAt?: string
  lastSummary?: SyncRunSummary
  locked?: boolean
}

// 驱动接口与预览能力已由 cloudkit 契约提供（见文件顶部再导出）

// ---------- 设置 ----------

export interface AppSettings {
  concurrentFileTasks: number
  uploadPartConcurrency: number
  uploadSpeedLimitKbps: number
  downloadSpeedLimitKbps: number
  multipartThresholdMB: number
  partSizeMB: number
  conflictPolicy: ConflictPolicy
  /** 双向同步冲突裁决全局默认（需求 6.5.5） */
  syncConflictResolve: ConflictResolve
  /** 同步软删除回收站保留天数（0 = 关闭，直接删除） */
  syncRecycleBinDays: number
  /** 文件监听防抖秒数（500ms–10s，需求 7.4.1） */
  watchDebounceSeconds: number
  /** 首次启动功能导览是否已看过 */
  welcomeSeen: boolean
  /** 关闭窗口时最小化到系统托盘（false = 关闭即退出，后台同步/监听随之停止） */
  closeToTray: boolean
  theme: 'light' | 'dark'
  proxy?: string
  logLevel: 'debug' | 'info' | 'warn' | 'error'
}

export const DEFAULT_SETTINGS: AppSettings = {
  concurrentFileTasks: 8,
  uploadPartConcurrency: 3,
  uploadSpeedLimitKbps: 0,
  downloadSpeedLimitKbps: 0,
  multipartThresholdMB: 20,
  partSizeMB: 8,
  conflictPolicy: 'rename',
  syncConflictResolve: 'newer',
  syncRecycleBinDays: 7,
  watchDebounceSeconds: 2,
  welcomeSeen: false,
  closeToTray: true,
  theme: 'light',
  logLevel: 'info'
}

/** 对象预览结果（需求 6.2.5） */
export interface ObjectPreview {
  kind: 'image' | 'text' | 'unsupported'
  size: number
  mimeType?: string
  dataUrl?: string
  text?: string
  encoding?: string
  truncated?: boolean
  restoreState?: RestoreState
  storageClass?: StorageClass
}

/** 批量外链结果 */
export interface BatchUrlItem {
  key: string
  url?: string
  error?: string
}

/** 回收站条目（三期：还原/彻底删除管理） */
export interface RecycleEntry {
  date: string
  runId: string
  relPath: string
  originalAbs: string
  currentAbs: string
  size: number
  mtime: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string }
