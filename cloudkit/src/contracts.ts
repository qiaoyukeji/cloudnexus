/**
 * CloudKit 契约层 —— 多云对象存储对接的中间层协议
 *
 * 本文件不依赖 Electron / Vue / 任何应用状态，可被任意 Node 程序直接复用。
 * 应用层（cloudnexus）通过 src/shared/types.ts 再导出这些类型，保持单一来源。
 */
import type { Transform } from 'stream'

/** 厂商标识。接入新厂商时在此扩展，并在 registry 注册对应工厂即可。 */
export type VendorId = 'oss' | 'cos' | 'kodo' | 'upyun'

export const VENDOR_LABELS: Record<VendorId, string> = {
  oss: '阿里云 OSS',
  cos: '腾讯云 COS',
  kodo: '七牛云 Kodo',
  upyun: '又拍云'
}

/** 统一存储类型（驱动负责把厂商值映射到此枚举） */
export type StorageClass =
  | 'Standard'
  | 'Infrequent'
  | 'Archive'
  | 'DeepArchive'
  | 'IntelligentTiering'
  | 'Unknown'

export type RestoreState = 'None' | 'Restoring' | 'Restored'

/**
 * 统一对象元数据 —— 同步引擎唯一对比依据。
 * 所有厂商差异必须在驱动映射层收敛，上层不得感知厂商。
 */
export interface ObjectMeta {
  key: string
  size: number
  /** UTC ISO 字符串；七牛 putTime 为 100ns 时间戳，需转换 */
  lastModified: string
  storageClass: StorageClass
  etag?: string
  /** 该厂商最强校验值（CRC64 / MD5 / qetag） */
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
  /** 数据更新时间（各厂商统计接口延迟不同） */
  asOf?: string
}

export interface BucketInfo {
  name: string
  region?: string
  creationDate?: string
}

/** 驱动能力开关：上层据此做能力降级展示，不假装支持 */
export interface DriverCaps {
  batchDelete: boolean
  archiveRestore: boolean
  /** 临时外链最大有效期（秒），0 = 无固定上限 */
  maxPresignTtl: number
  maxParts: number
  minPartSize: number
  supportsRangeDownload: boolean
}

/**
 * 上传限速器接口。
 * 驱动只依赖此结构，不耦合限速器的具体实现 —— 外部程序可自行实现。
 */
export interface Throttle {
  wrapStream(): Transform
}

/** 鉴权信息（per-vendor）。凭据由使用方注入，中间层不负责解密与持久化。 */
export interface AccountCredentials {
  vendor: VendorId
  accessKeyId?: string
  accessKeySecret?: string
  region?: string
  secretId?: string
  secretKey?: string
  ak?: string
  sk?: string
  operator?: string
  password?: string
  /** 空间名 / Bucket：S3 凭证为空间级时必填 */
  bucketName?: string
  /** 又拍云 / 通用 S3 端点覆盖 */
  endpoint?: string
}

export interface ListOptions {
  prefix?: string
  delimiter?: string
  maxKeys?: number
  continuationToken?: string
}

export interface TransferProgressCb {
  (transferred: number, total: number): void
}

/** 存储驱动原子能力接口：接新云只需实现此接口 */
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
      throttle?: Throttle | null
    }
  ): Promise<ObjectMeta>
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
      throttle?: Throttle | null
    }
  ): Promise<{ meta: ObjectMeta; checkpoint?: unknown }>
  abortTransfer?(token: string): void
  getDefaultDomain?(bucket: string): Promise<string | undefined>
  copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void>
  createFolder(bucket: string, key: string): Promise<void>
  deleteObject(bucket: string, key: string): Promise<void>
  deleteObjects(bucket: string, keys: string[]): Promise<void>
  /**
   * 删除整个目录（key 必须以 / 结尾），返回实际删除的对象数。
   *
   * 厂商语义差异在驱动内收敛：
   *   · OSS / COS / Kodo：目录是虚拟前缀，删掉前缀下所有对象即可；
   *   · 又拍云 REST：目录是实体且只允许删空目录，必须自底向上删文件与子目录；
   *   · 又拍云 S3 通道：虚拟前缀语义，与前三家一致。
   * 桶根（空 key）必须被拒绝，避免误删整个桶。
   */
  deleteDirectory(bucket: string, key: string): Promise<number>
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

export const PREVIEW_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const PREVIEW_TEXT_MAX_BYTES = 20 * 1024 * 1024
export const PREVIEW_TEXT_READ_BYTES = 64 * 1024

export function previewKindByExt(key: string): 'image' | 'text' | null {
  const dot = key.lastIndexOf('.')
  if (dot < 0) return null
  const ext = key.slice(dot + 1).toLowerCase()
  if ((PREVIEW_IMAGE_EXTS as readonly string[]).includes(ext)) return 'image'
  if ((PREVIEW_TEXT_EXTS as readonly string[]).includes(ext)) return 'text'
  return null
}
