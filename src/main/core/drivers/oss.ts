// 阿里云 OSS 驱动（官方 SDK ali-oss）
// 能力清单依据需求文档 V1.2 第 10.1 节：分片 ≤10000/单片 100KB–5GB、CRC64 仅服务端返回、V4 预签名 ≤7 天、RestoreObject 归档/冷归档
import OSS from 'ali-oss'
import { createReadStream, statSync } from 'fs'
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
} from '@shared/types'
import { counterStream, errText } from './util'

function normalizeRegion(region?: string): string {
  const r = (region ?? '').trim()
  if (!r) throw new Error('阿里云 OSS 需要填写 Region（如 cn-hangzhou）')
  return r.startsWith('oss-') ? r : `oss-${r}`
}

function mapStorageClass(s?: string): StorageClass {
  switch ((s ?? '').toLowerCase()) {
    case 'ia':
      return 'Infrequent'
    case 'archive':
      return 'Archive'
    case 'coldarchive':
      return 'DeepArchive'
    case 'deepcoldarchive':
      return 'DeepArchive'
    case 'standard':
    case '':
      return 'Standard'
    default:
      return 'Unknown'
  }
}

function stripQuotes(s?: string): string | undefined {
  return s ? s.replace(/"/g, '') : undefined
}

export class OssDriver implements IStorageDriver {
  readonly caps: DriverCaps = { ...DEFAULT_CAPS, archiveRestore: true, maxPresignTtl: 604800 }
  private creds: AccountCredentials
  private aborts = new Map<string, () => void>()
  /** bucket -> region 缓存（来自 listBuckets） */
  private bucketRegions = new Map<string, string>()

  constructor(creds: AccountCredentials) {
    this.creds = creds
  }

  /** 每次调用创建独立 client（ali-oss cancel() 作用于整个实例，独立实例才能按任务取消） */
  private client(bucket?: string, token?: string): OSS {
    // 区域：Bucket 缓存优先（GetBucketInfo 反查），其次账号 Region
    let region: string
    if (bucket && this.bucketRegions.has(bucket)) {
      region = `oss-${this.bucketRegions.get(bucket)}`
    } else {
      region = normalizeRegion(this.creds.region)
    }
    const c = new OSS({
      region,
      accessKeyId: this.creds.accessKeyId,
      accessKeySecret: this.creds.accessKeySecret,
      bucket,
      authorizedMaxExpiration: 604800
    } as never)
    if (token) this.aborts.set(token, () => (c as unknown as { cancel(): void }).cancel())
    return c
  }

  /** 按名称反查 Bucket 实际区域并缓存（解决多区域账号的 301 端点重定向） */
  private async ensureBucketRegion(bucket: string): Promise<void> {
    if (!bucket || this.bucketRegions.has(bucket)) return
    try {
      const base = this.client()
      const info = await (base as unknown as {
        getBucketInfo(name: string): Promise<{ location?: string }>
      }).getBucketInfo(bucket)
      const loc = String(info.location ?? '')
        .replace(/^oss-/, '')
        .replace(/\.aliyuncs\.com$/, '')
      if (loc) this.bucketRegions.set(bucket, loc)
    } catch {
      // 反查失败 → 保持账号 Region（后续操作可能 301，错误信息已含指引）
    }
  }

  abortTransfer(token: string): void {
    this.aborts.get(token)?.()
    this.aborts.delete(token)
  }

  destroy(): void {
    this.aborts.clear()
  }

  async listBuckets(): Promise<BucketInfo[]> {
    const res = (await this.client().listBuckets({})) as unknown as {
      buckets: Array<{ name: string; region?: string; creationDate?: string | Date }>
    }
    return (res.buckets ?? []).map((b) => {
      const region = String(b.region ?? '').replace(/^oss-/, '') || undefined
      if (region && b.name) this.bucketRegions.set(b.name, region)
      return {
        name: b.name,
        region,
        creationDate: b.creationDate ? new Date(b.creationDate).toISOString() : undefined
      }
    })
  }

  /** 默认公网域名：<bucket>.<region>.aliyuncs.com（需求：Bucket 绑定域名自动对应） */
  async getDefaultDomain(bucket: string): Promise<string | undefined> {
    const region = this.bucketRegions.get(bucket) ?? normalizeRegion(this.creds.region).replace(/^oss-/, '')
    return `${bucket}.${region}.aliyuncs.com`
  }

  async listObjects(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    await this.ensureBucketRegion(bucket)
    const q: Record<string, unknown> = { 'max-keys': opts.maxKeys ?? 500 }
    if (opts.prefix) q.prefix = opts.prefix
    if (opts.delimiter !== undefined) q.delimiter = opts.delimiter
    if (opts.continuationToken) q['continuation-token'] = opts.continuationToken
    const res = (await this.client(bucket).listV2(q as never)) as unknown as {
      objects?: Array<{
        name: string
        size: number
        etag?: string
        lastModified?: Date
        mimeType?: string
        type?: string
        storageClass?: string
      }>
      prefixes?: string[]
      isTruncated?: boolean
      nextContinuationToken?: string
      nextMarker?: string
    }
    const items: ObjectMeta[] = (res.objects ?? []).map((o) => ({
      key: o.name,
      size: Number(o.size),
      lastModified: o.lastModified ? new Date(o.lastModified).toISOString() : '',
      storageClass: mapStorageClass(o.storageClass ?? o.type),
      etag: stripQuotes(o.etag),
      mimeType: o.mimeType
    }))
    const nextToken = res.isTruncated ? res.nextContinuationToken ?? res.nextMarker : undefined
    return { items, prefixes: res.prefixes ?? [], nextToken }
  }

  async headObject(bucket: string, key: string): Promise<ObjectMeta> {
    await this.ensureBucketRegion(bucket)
    const res = (await this.client(bucket).head(key)) as unknown as { headers: Record<string, string> }
    const h = res.headers
    const restore = h['x-oss-restore']
    const restoreState: RestoreState = restore
      ? String(restore).includes('ongoing-request="true"')
        ? 'Restoring'
        : 'Restored'
      : 'None'
    return {
      key,
      size: Number(h['content-length']),
      lastModified: new Date(h['last-modified']).toISOString(),
      storageClass: mapStorageClass(h['x-oss-storage-class']),
      etag: stripQuotes(h.etag),
      contentHash: h['x-oss-hash-crc64ecma'],
      mimeType: h['content-type'],
      restoreState
    }
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; onProgress?: (t: number, total: number) => void; token?: string }
  ): Promise<NodeJS.ReadableStream> {
    await this.ensureBucketRegion(bucket)
    const headers: Record<string, string> = {}
    if (opts?.rangeStart !== undefined) {
      headers.Range = `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}`
    }
    const res = (await this.client(bucket, opts?.token).getStream(key, { headers } as never)) as unknown as {
      stream: NodeJS.ReadableStream
      headers: Record<string, string>
    }
    const out = counterStream((n) => opts?.onProgress?.(n, Number(res.headers['content-length'] ?? 0)))
    ;(res.stream as NodeJS.ReadableStream).pipe(out)
    return out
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
    await this.ensureBucketRegion(bucket)
    const size = statSync(localPath).size
    opts?.onProgress?.(0, size)
    const client = this.client(bucket, opts?.token)
    let res: { res: { headers: Record<string, string> } }
    if (opts?.throttle) {
      // 限速上传：改传经令牌桶包装的流，SDK 不再自行读文件。
      // 需显式带上 Content-Length，否则会退化为 chunked 传输
      const body = createReadStream(localPath).pipe(opts.throttle.wrapStream())
      res = (await client.put(key, body as never, {
        mime: opts?.mimeType,
        headers: { ...(opts?.headers ?? {}), 'Content-Length': String(size) }
      } as never)) as unknown as { res: { headers: Record<string, string> } }
    } else {
      res = (await client.put(key, localPath, {
        mime: opts?.mimeType,
        headers: opts?.headers
      } as never)) as unknown as { res: { headers: Record<string, string> } }
    }
    opts?.onProgress?.(size, size)
    const h = res.res?.headers ?? {}
    return {
      key,
      size,
      lastModified: new Date().toISOString(),
      storageClass: mapStorageClass(h['x-oss-storage-class']),
      etag: stripQuotes(h.etag),
      contentHash: h['x-oss-hash-crc64ecma']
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
    await this.ensureBucketRegion(bucket)
    const size = statSync(localPath).size
    const res = (await this.client(bucket, opts?.token).multipartUpload(key, localPath, {
      partSize: opts?.partSize,
      mime: opts?.mimeType,
      headers: opts?.headers,
      checkpoint: opts?.checkpoint,
      progress: (pct: number, cp: unknown) => {
        if (cp && opts?.onCheckpoint) opts.onCheckpoint(cp)
        opts?.onProgress?.(Math.round(pct * size), size)
      }
    } as never)) as unknown as { res?: { headers: Record<string, string> } }
    const meta = await this.headObject(bucket, key)
    return { meta }
  }

  async copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    await this.ensureBucketRegion(bucket)
    await this.client(bucket).copy(dstKey, srcKey)
  }

  async createFolder(bucket: string, key: string): Promise<void> {
    await this.ensureBucketRegion(bucket)
    const k = key.endsWith('/') ? key : `${key}/`
    await this.client(bucket).put(k, Buffer.alloc(0))
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.ensureBucketRegion(bucket)
    await this.client(bucket).delete(key)
  }

  /** 批量删除：按厂商上限 1000/批分批（需求 10.1） */
  async deleteObjects(bucket: string, keys: string[]): Promise<void> {
    await this.ensureBucketRegion(bucket)
    const c = this.client(bucket)
    for (let i = 0; i < keys.length; i += 1000) {
      await (c as unknown as { deleteMulti(keys: string[], o?: unknown): Promise<unknown> }).deleteMulti(
        keys.slice(i, i + 1000),
        { quiet: true }
      )
    }
  }

  async generateTemporaryUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    await this.ensureBucketRegion(bucket)
    const ttl = Math.max(60, Math.min(ttlSeconds, this.caps.maxPresignTtl))
    return this.client(bucket).signatureUrl(key, { expires: ttl })
  }

  async restoreArchiveObject(bucket: string, key: string, days: number): Promise<void> {
    await this.ensureBucketRegion(bucket)
    const head = await this.headObject(bucket, key)
    const opts: Record<string, unknown> =
      head.storageClass === 'Archive'
        ? { type: 'Archive', Days: days }
        : head.storageClass === 'DeepArchive'
          ? { type: 'ColdArchive', Days: days, JobParameters: { Tier: 'Standard' } }
          : { Days: days }
    await (this.client(bucket) as unknown as { restore(name: string, o?: unknown): Promise<unknown> }).restore(
      key,
      opts
    )
  }

  async getRestoreState(bucket: string, key: string): Promise<RestoreState> {
    await this.ensureBucketRegion(bucket)
    return (await this.headObject(bucket, key)).restoreState ?? 'None'
  }

  async getBucketStat(bucket: string): Promise<{ capacityBytes?: number; objectCount?: number; asOf?: string }> {
    const c = this.client(bucket)
    if (typeof (c as unknown as Record<string, unknown>).getBucketStat !== 'function') return {}
    try {
      const res = (await (c as unknown as { getBucketStat(): Promise<{ stat?: { Storage?: number; ObjectCount?: number } }> }).getBucketStat()) as {
        stat?: { Storage?: number; ObjectCount?: number }
      }
      return {
        capacityBytes: res.stat?.Storage ? Number(res.stat.Storage) : undefined,
        objectCount: res.stat?.ObjectCount ? Number(res.stat.ObjectCount) : undefined,
        asOf: new Date().toISOString()
      }
    } catch (e) {
      throw new Error(`获取 Bucket 统计失败（接口有限频，延迟可能超 1 小时）: ${errText(e)}`)
    }
  }

  /**
   * 列举未完成的分片上传任务（审计 P1-5）。
   * OSS 的 ListMultipartUploads 通过 marker 分页，这里循环拉全量。
   */
  async listMultipartUploads(
    bucket: string
  ): Promise<Array<{ key: string; uploadId: string; initiated?: string }>> {
    await this.ensureBucketRegion(bucket)
    const c = this.client(bucket) as unknown as {
      listUploads(q: Record<string, unknown>): Promise<{
        uploads?: Array<{ name?: string; uploadId?: string; initiated?: string }>
        nextKeyMarker?: string
        nextUploadIdMarker?: string
        isTruncated?: boolean
      }>
    }
    const out: Array<{ key: string; uploadId: string; initiated?: string }> = []
    let keyMarker = ''
    let uploadIdMarker = ''
    for (let guard = 0; guard < 50; guard++) {
      const q: Record<string, unknown> = { 'max-uploads': 1000 }
      if (keyMarker) q['key-marker'] = keyMarker
      if (uploadIdMarker) q['upload-id-marker'] = uploadIdMarker
      const res = await c.listUploads(q)
      for (const u of res.uploads ?? []) {
        out.push({ key: u.name ?? '', uploadId: u.uploadId ?? '', initiated: u.initiated })
      }
      if (!res.isTruncated || !res.nextKeyMarker) break
      keyMarker = res.nextKeyMarker
      uploadIdMarker = res.nextUploadIdMarker ?? ''
    }
    return out
  }

  /** 中止未完成的分片上传任务，释放已上传分片占用的存储 */
  async abortMultipartUpload(bucket: string, key: string, uploadId: string): Promise<void> {
    await this.ensureBucketRegion(bucket)
    // ali-oss 的 abortMultipartUpload 为位置参数签名 (name, uploadId, options)
    await this.client(bucket).abortMultipartUpload(key, uploadId)
  }
}
