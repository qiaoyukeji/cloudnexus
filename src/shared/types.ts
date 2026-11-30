// 统一共享类型：驱动元数据模型、账号、任务、同步、IPC 契约
// 对应需求文档 V1.2 第 8.2/8.3 节
import type { Transform } from 'stream'

export type VendorId = 'oss' | 'cos' | 'kodo' | 'upyun'

export const VENDOR_LABELS: Record<VendorId, string> = {
  oss: '阿里云 OSS',
  cos: '腾讯云 COS',
  kodo: '七牛云 Kodo',
  upyun: '又拍云'
}

/** 统一存储类型枚举（驱动负责映射，见需求 8.2） */
export type StorageClass =
  | 'Standard'
  | 'Infrequent'
  | 'Archive'
  | 'DeepArchive'
  | 'IntelligentTiering'
  | 'Unknown'

/** 归档恢复状态 */
export type RestoreState = 'None' | 'Restoring' | 'Restored'

/** 统一对象元数据模型 —— 同步引擎唯一对比依据（需求 8.2） */
export interface ObjectMeta {
  key: string
  size: number
  /** UTC ISO 字符串；七牛取 putTime */
  lastModified: string
  storageClass: StorageClass
  etag?: string
  /** 该厂商最强校验值（CRC64 / MD5 / qetag），可为空 */
  contentHash?: string
  mimeType?: string
  restoreState?: RestoreState
}

export interface ObjectPage {
  items: ObjectMeta[]
  /** 目录占位（虚拟目录） */
  prefixes: string[]
  nextToken?: string
}

export interface BucketStat {
  capacityBytes?: number
  objectCount?: number
  /** 数据更新时间（各厂商统计接口延迟不同，需求 6.6.4） */
  asOf?: string
}

export interface BucketInfo {
  name: string
  region?: string
  creationDate?: string
}

/** 驱动能力开关（又拍云 batchDelete=false、archiveRestore=false 等，需求 8.4） */
export interface DriverCaps {
  batchDelete: boolean
  archiveRestore: boolean
  /** 临时外链最大有效期（秒），0 表示无固定上限 */
  maxPresignTtl: number
  maxParts: number
  minPartSize: number
  supportsRangeDownload: boolean
}

/**
 * 上传限速器（审计 P1-1）。
 *
 * 驱动层只依赖这一结构，不耦合 transfer 层的具体实现：
 * 把待上传的数据流交给 wrapStream() 包装后传给 SDK，即可按令牌桶节奏放行。
 */
export interface Throttle {
  /** 返回一个对输入流做限速包装的可读流 */
  wrapStream(): Transform
}

/** 鉴权信息（per-vendor） */
export interface AccountCredentials {
  vendor: VendorId
  // OSS
  accessKeyId?: string
  accessKeySecret?: string
  region?: string
  // COS
  secretId?: string
  secretKey?: string
  // Kodo
  ak?: string
  sk?: string
  // Upyun S3
  operator?: string
  password?: string
  /** 空间名/Bucket：S3 凭证为空间级时必填（如又拍云 S3 访问凭证） */
  bucketName?: string
  /** 又拍云/通用 S3 端点覆盖 */
  endpoint?: string
}

export interface Account {
  id: string
  name: string
  vendor: VendorId
  /** 密文（safeStorage 加密后的 base64），明文永不落盘 */
  credentialsCipher: string
  enabled: boolean
  createdAt: string
  label?: string
  /** 自定义外链域名模板（公有桶直链用，如 https://cdn.example.com/{key}） */
  urlTemplate?: string
}

export interface AccountView extends Omit<Account, 'credentialsCipher'> {
  /** 脱敏显示 */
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

// ---------- 驱动接口 ----------

export interface ListOptions {
  prefix?: string
  delimiter?: string
  maxKeys?: number
  continuationToken?: string
}

/** 分片上传进度回调 */
export interface TransferProgressCb {
  (transferred: number, total: number): void
}

/**
 * IStorageDriver —— 原子能力接口（需求 8.3）
 * 全部方法由各厂商驱动实现；同步引擎只消费 ObjectMeta。
 */
export interface IStorageDriver {
  readonly caps: DriverCaps
  listBuckets(): Promise<BucketInfo[]>
  listObjects(bucket: string, opts: ListOptions): Promise<ObjectPage>
  headObject(bucket: string, key: string): Promise<ObjectMeta>
  getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; onProgress?: TransferProgressCb; token?: string }
  ): Promise<NodeJS.ReadableStream>
  putObject(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      mimeType?: string
      headers?: Record<string, string>
      onProgress?: TransferProgressCb
      token?: string
      /** 上传限速器：驱动层把待上传的数据流经此包装后交给 SDK（审计 P1-1） */
      throttle?: Throttle | null
    }
  ): Promise<ObjectMeta>
  /** 分片上传（≥大文件阈值）；支持 checkpoint 断点续传（需求 6.3.2） */
  multipartUpload(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      partSize?: number
      mimeType?: string
      headers?: Record<string, string>
      checkpoint?: unknown
      onProgress?: TransferProgressCb
      onCheckpoint?: (cp: unknown) => void
      token?: string
      /** 上传限速器（审计 P1-1） */
      throttle?: Throttle | null
    }
  ): Promise<{ meta: ObjectMeta; checkpoint?: unknown }>
  /** 取消进行中的传输（按 token 标识一次调用；尽力而为） */
  abortTransfer?(token: string): void
  /** 获取空间的默认/绑定下载域名（用于直链拼接）；无则返回 undefined */
  getDefaultDomain?(bucket: string): Promise<string | undefined>
  copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void>
  createFolder(bucket: string, key: string): Promise<void>
  deleteObject(bucket: string, key: string): Promise<void>
  /** 批量删除；驱动内按厂商上限分批（又拍云退化为受限并发逐个删除） */
  deleteObjects(bucket: string, keys: string[]): Promise<void>
  /** 临时外链（需求 6.6.1：公有桶直链/签名、私有桶签名，统一抽象） */
  generateTemporaryUrl(bucket: string, key: string, ttlSeconds: number): Promise<string>
  listMultipartUploads?(bucket: string): Promise<Array<{ key: string; uploadId: string; initiated?: string }>>
  abortMultipartUpload?(bucket: string, key: string, uploadId: string): Promise<void>
  restoreArchiveObject?(bucket: string, key: string, days: number): Promise<void>
  getRestoreState?(bucket: string, key: string): Promise<RestoreState>
  getBucketStat?(bucket: string): Promise<BucketStat>
  destroy?(): void
}

export const DEFAULT_CAPS: DriverCaps = {
  batchDelete: true,
  archiveRestore: false,
  maxPresignTtl: 604800,
  maxParts: 10000,
  minPartSize: 1024 * 1024,
  supportsRangeDownload: true
}

// ---------- 预览能力（主进程与渲染进程共用同一份口径，避免文案与实现漂移） ----------

/** 可预览的图片扩展名 */
export const PREVIEW_IMAGE_EXTS = [
  'jpg', 'jpeg', 'jpe', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'avif', 'heic'
] as const

/** 可预览的文本扩展名 */
export const PREVIEW_TEXT_EXTS = [
  'txt', 'log', 'md', 'markdown', 'json', 'jsonl', 'xml', 'yml', 'yaml', 'csv', 'tsv',
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'rb', 'java', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cs', 'php',
  'sh', 'bat', 'ps1', 'sql', 'ini', 'conf', 'config', 'cfg', 'env', 'properties', 'toml',
  'gitignore', 'vue', 'swift', 'kt', 'lua', 'pl', 'r', 'dart', 'scala', 'dockerfile', 'makefile'
] as const

/** 预览体积上限 */
export const PREVIEW_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const PREVIEW_TEXT_MAX_BYTES = 20 * 1024 * 1024
/** 文本预览仅取前 64KB */
export const PREVIEW_TEXT_READ_BYTES = 64 * 1024

/** 按扩展名判断是否属于可预览类型（忽略大小写） */
export function previewKindByExt(key: string): 'image' | 'text' | null {
  const dot = key.lastIndexOf('.')
  if (dot < 0) return null
  const ext = key.slice(dot + 1).toLowerCase()
  if ((PREVIEW_IMAGE_EXTS as readonly string[]).includes(ext)) return 'image'
  if ((PREVIEW_TEXT_EXTS as readonly string[]).includes(ext)) return 'text'
  return null
}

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
