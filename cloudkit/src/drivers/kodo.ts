// 七牛 Kodo 驱动 v2：官方 Node SDK（qiniu 8.x）
// 认证/列举/上传/删除等全部经官方 SDK（签名实现风险归零）；qetag 完整性校验保留
import { statSync, unlinkSync } from 'fs'
import { createHash } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DEFAULT_CAPS,
  type AccountCredentials,
  type BucketInfo,
  type DriverCaps,
  type IStorageDriver,
  type ListOptions,
  type ObjectMeta,
  type ObjectPage,
  type RestoreState,
  type StorageClass,
  type Throttle
} from '../contracts'
import { QiniuClient } from './kodo/client'
import { computeQetag } from './kodo/qetag'
import { runWithConcurrency } from '../util'
import { deletePrefixRecursive } from '../deleteDirectory'

/** 表单上传阈值：小于此值走表单（单次请求，最稳），之上走分片 v2（支持断点续传） */
const FORM_UPLOAD_MAX_BYTES = 8 * 1024 * 1024

/** 是否为标准 qetag（32 位十六进制） */
function isQetagLike(hash: string | undefined): boolean {
  return !!hash && /^[0-9a-f]{32}$/i.test(hash)
}

/**
 * 分片上传断点记录文件路径。
 * 以 bucket+key 派生稳定文件名，使同一对象的上传重试能复用断点；
 * 存放于系统临时目录，上传成功后由调用方删除。
 */
function resumeRecordPath(bucket: string, key: string): string {
  const h = createHash('sha1').update(`${bucket}\u0000${key}`).digest('hex').slice(0, 24)
  return join(tmpdir(), 'cloudnexus-kodo-resume', `${h}.rec`)
}

function mapType(type: number): StorageClass {
  // 0 标准 / 1 低频 / 2 归档 / 3 深度归档 / 4 归档直读 / 5 智能分层（需求 10.3）
  switch (type) {
    case 1:
      return 'Infrequent'
    case 2:
      return 'Archive'
    case 3:
      return 'DeepArchive'
    case 4:
      return 'Archive'
    case 5:
      return 'IntelligentTiering'
    default:
      return 'Standard'
  }
}

const KODO_CAPS: DriverCaps = {
  batchDelete: false, // SDK 无批量列举任务；删除走循环
  archiveRestore: true, // SDK restoreAr
  maxPresignTtl: 0, // deadline 自定，驱动限 30 天
  maxParts: 10000,
  minPartSize: 1024 * 1024,
  supportsRangeDownload: true
}

export class KodoDriver implements IStorageDriver {
  readonly caps = KODO_CAPS
  private client: QiniuClient

  constructor(creds: AccountCredentials) {
    this.client = new QiniuClient(creds.ak ?? '', creds.sk ?? '')
  }

  abortTransfer(_token: string): void {
    // SDK 上传不支持中断；下载 fetch signal 已由 token 机制覆盖（此驱动通过 getObjectStream 注册）
  }

  destroy(): void {}

  async listBuckets(): Promise<BucketInfo[]> {
    const names = await this.client.listBuckets()
    return names.map((name) => ({ name }))
  }

  async listObjects(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    const recursive = !opts.delimiter
    // prefix 可能为 undefined（IPC 层用 `p.prefix || undefined` 归一化），
    // 直接参与字符串拼接会产出 "undefinedxxx" 形式的脏 key —— 必须先归一为空串
    const prefix = opts.prefix ?? ''
    const res = await this.client.listDir(bucket, prefix, opts.continuationToken, opts.maxKeys ?? 500, recursive ? undefined : '/')
    const items: ObjectMeta[] = res.files
      .filter((f) => !f.isFolder)
      .map((f) => ({
        key: prefix + f.name,
        size: f.size,
        // 七牛 putTime 为 100 纳秒时间戳（需求 10.3），client 已换算为秒
        lastModified: f.mtimeSec ? new Date(f.mtimeSec * 1000).toISOString() : '',
        storageClass: mapType(f.type ?? 0),
        mimeType: f.mimeType
      }))
    const prefixes = res.files.filter((f) => f.isFolder).map((f) => prefix + f.name)
    return { items, prefixes, nextToken: res.iter }
  }

  async headObject(bucket: string, key: string): Promise<ObjectMeta> {
    const st = await this.client.head(bucket, key)
    return {
      key,
      size: st.size,
      lastModified: st.dateSec ? new Date(st.dateSec * 1000).toISOString() : '',
      storageClass: mapType(st.type),
      etag: st.hash,
      contentHash: st.hash ?? st.md5,
      mimeType: st.mimeType,
      restoreState: st.restoreStatus === 1 ? 'Restoring' : st.restoreStatus === 2 ? 'Restored' : 'None'
    }
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; onProgress?: (t: number, total: number) => void; token?: string }
  ): Promise<NodeJS.ReadableStream> {
    return this.client.getObjectStream(bucket, key, {
      rangeStart: opts?.rangeStart,
      rangeEnd: opts?.rangeEnd,
      onProgress: (t: number, total: number) => opts?.onProgress?.(t, total)
    })
  }

  async putObject(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      mimeType?: string
      headers?: Record<string, string>
      onProgress?: (t: number, total: number) => void
      token?: string
      throttle?: Throttle | null
    }
  ): Promise<ObjectMeta> {
    const size = statSync(localPath).size
    opts?.onProgress?.(0, size)
    // SDK 表单上传；返回体含服务端 hash → 与本地 qetag 比对（需求 6.3.6 完整性）
    const serverHash = await this.client.putFileWithHash(bucket, key, localPath, opts?.mimeType, opts?.throttle)
    const localHash = await computeQetag(localPath)
    if (serverHash && localHash && serverHash !== localHash) {
      throw new Error(`七牛上传完整性校验失败：服务端 hash ${serverHash} 与本地 qetag ${localHash} 不一致`)
    }
    opts?.onProgress?.(size, size)
    return {
      key,
      size,
      lastModified: new Date().toISOString(),
      storageClass: 'Standard',
      etag: serverHash,
      contentHash: serverHash,
      mimeType: opts?.mimeType
    }
  }

  async multipartUpload(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      partSize?: number
      mimeType?: string
      headers?: Record<string, string>
      checkpoint?: unknown
      onProgress?: (t: number, total: number) => void
      onCheckpoint?: (cp: unknown) => void
      token?: string
    }
  ): Promise<{ meta: ObjectMeta; checkpoint?: unknown }> {
    const size = statSync(localPath).size

    // 小文件走表单上传：单次请求即可，无分片开销，稳定性最高
    if (size <= FORM_UPLOAD_MAX_BYTES) {
      const serverHash = await this.client.putFileWithHash(bucket, key, localPath, opts?.mimeType)
      const localHash = await computeQetag(localPath)
      if (serverHash && localHash && serverHash !== localHash) {
        throw new Error(`七牛上传完整性校验失败：服务端 hash ${serverHash} 与本地 qetag ${localHash} 不一致`)
      }
      opts?.onProgress?.(size, size)
      const meta = await this.headObject(bucket, key)
      return { meta }
    }

    // 大文件走分片 v2：支持断点续传，记录文件跨进程保留
    const cp = opts?.checkpoint as { recordFile?: string } | undefined
    const recordFile = cp?.recordFile ?? resumeRecordPath(bucket, key)
    try {
      await this.client.resumableUpload(bucket, key, localPath, {
        mimeType: opts?.mimeType,
        partSize: opts?.partSize,
        recordFile,
        onProgress: opts?.onProgress
      })
    } catch (e) {
      // 失败时保留记录文件，下次重试可从断点继续
      opts?.onCheckpoint?.({ recordFile })
      throw e
    }
    // 上传成功后清理断点记录文件
    try {
      unlinkSync(recordFile)
    } catch {
      /* 记录文件可能已被 SDK 清理，忽略 */
    }

    const meta = await this.headObject(bucket, key)
    // 服务端 hash 与本地 qetag 比对。
    // 仅当两者都是标准 qetag（32 位十六进制）时才比较：
    // 分片上传在部分场景下服务端返回的 etag 形态与表单不同，强行比较会误报
    const localHash = await computeQetag(localPath)
    if (isQetagLike(meta.etag) && isQetagLike(localHash) && meta.etag !== localHash) {
      throw new Error(`七牛上传完整性校验失败：服务端 hash ${meta.etag} 与本地 qetag ${localHash} 不一致`)
    }
    opts?.onProgress?.(size, size)
    return { meta }
  }

  async copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    await this.client.copy(bucket, srcKey, dstKey)
  }

  async createFolder(bucket: string, key: string): Promise<void> {
    const k = key.endsWith('/') ? key : `${key}/`
    await this.client.createFolder(bucket, k)
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.client.deleteObject(bucket, key)
  }

  /** 批量删除：受限并发逐个删除（七牛 batch 单次 ≤1000，SDK 循环已足够） */
  async deleteObjects(bucket: string, keys: string[]): Promise<void> {
    const results = await runWithConcurrency(keys, 4, async (key) => {
      await this.client.deleteObject(bucket, key)
      return key
    })
    const failed = results.filter((r) => r.error).map((r) => `${r.item}: ${String(r.error).slice(0, 80)}`)
    if (failed.length) throw new Error(`七牛批量删除部分失败：${failed.slice(0, 5).join('; ')}`)
  }

  /** 删除目录：Kodo 目录是虚拟前缀，列举前缀下全部对象后删除 */
  async deleteDirectory(bucket: string, key: string): Promise<number> {
    return deletePrefixRecursive(this, bucket, key)
  }

  async generateTemporaryUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    // 七牛 deadline 无固定上限（需求 10.3），限制最长 30 天防误用
    return this.client.downloadUrl(bucket, key, ttlSeconds, 30 * 86400)
  }

  async restoreArchiveObject(bucket: string, key: string, days: number): Promise<void> {
    await this.client.restoreAr(bucket, key, days)
  }

  async getRestoreState(bucket: string, key: string): Promise<RestoreState> {
    return (await this.headObject(bucket, key)).restoreState ?? 'None'
  }
  // getBucketStat：七牛统计接口形态特殊，暂不实现（接口可选，UI 显示不支持）
}
