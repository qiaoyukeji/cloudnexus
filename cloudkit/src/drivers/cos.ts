// 腾讯云 COS 驱动（官方 SDK cos-nodejs-sdk-v5，回调式 API 统一包 Promise）
// 能力清单依据需求文档 V1.2 第 10.2 节：列举/批量删除 ≤1000、分片 ≤10000 片 1MB–5GB、CRC64 服务端返回、restore 分档
import COS from 'cos-nodejs-sdk-v5'
import { createReadStream, statSync } from 'fs'
import { createHash, createHmac } from 'crypto'
import {
  DEFAULT_CAPS,
  type AccountCredentials,
  type BucketInfo,
  type BucketStat,
  type DriverCaps,
  type IStorageDriver,
  type ListOptions,
  type ObjectMeta,
  type ObjectPage,
  type RestoreState,
  type StorageClass,
  type Throttle
} from '../contracts'
import { errText } from '../util'
import { deletePrefixRecursive } from '../deleteDirectory'

function mapStorageClass(s?: string): StorageClass {
  const v = (s ?? '').toUpperCase()
  if (v.includes('ARCHIVE_DEEP') || v === 'DEEP_ARCHIVE') return 'DeepArchive'
  if (v === 'ARCHIVE') return 'Archive'
  if (v.includes('IA')) return 'Infrequent'
  if (v.includes('INTELLIGENT')) return 'IntelligentTiering'
  if (v === '' || v.includes('STANDARD')) return 'Standard'
  return 'Unknown'
}

type CosCallback<T> = (err: unknown, data: T) => void

/** COS SDK 返回的可读流（PassThrough），额外暴露 destroy/destroyed */
type CosStream = NodeJS.ReadableStream & {
  destroy?: (error?: Error) => void
  destroyed?: boolean
}

/**
 * COS SDK 工厂：默认用官方 SDK；单测可注入替身以断言调用参数。
 * 注入点只为把「putObject 必须带 Body」这条 SDK 契约锁进测试，生产路径行为不变。
 */
export type CosSdkFactory = (opts: { SecretId?: string; SecretKey?: string }) => unknown

export class CosDriver implements IStorageDriver {
  readonly caps: DriverCaps = { ...DEFAULT_CAPS, archiveRestore: true, maxPresignTtl: 0 }
  private creds: AccountCredentials
  private cos: COS
  /** bucket -> region 缓存（来自 getService；账号未填 Region 时依赖此缓存） */
  private regionCache = new Map<string, string>()

  constructor(creds: AccountCredentials, sdkFactory?: CosSdkFactory) {
    this.creds = creds
    const factory: CosSdkFactory = sdkFactory ?? ((o) => new COS(o as never))
    this.cos = factory({
      SecretId: creds.secretId,
      SecretKey: creds.secretKey
    }) as COS
  }

  private call<T>(fn: string, params: Record<string, unknown>, token?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const sdk = this.cos as unknown as Record<string, (p: Record<string, unknown>, cb: CosCallback<T>) => void>
      const method = sdk[fn]
      if (typeof method !== 'function') {
        reject(new Error(`COS SDK 不支持方法: ${fn}`))
        return
      }
      try {
        method.call(this.cos, params, (err, data) => (err ? reject(err) : resolve(data)))
      } catch (e) {
        reject(e)
      }
      if (token) this.aborts.set(token, () => reject(new Error('任务已取消')))
    })
  }

  private aborts = new Map<string, (reason?: unknown) => void>()

  abortTransfer(token: string): void {
    // cos-nodejs-sdk-v5 支持按 taskId 取消（sliceUploadFile onTaskReady 返回）；
    // 驱动层退化为标记：上传循环内检查 reject
    this.aborts.get(token)?.(new Error('任务已取消'))
    this.aborts.delete(token)
  }

  destroy(): void {
    this.aborts.clear()
  }

  private regionFor(bucket: string): string {
    const cached = this.regionCache.get(bucket)
    // 用 || 而非 ??：账号表单留空保存的是空字符串，?? 不会回落到 regionCache，
    // 会导致「Region 留空 = 自动获取」的实际行为与文档不符，所有 COS 操作全部失败。
    const r = (this.creds.region || cached || '').trim()
    if (!r) {
      throw new Error(`缺少 Bucket ${bucket} 的地域信息：请先加载 Bucket 列表，或在账号中填写 Region`)
    }
    return r
  }

  async listBuckets(): Promise<BucketInfo[]> {
    const data = await this.call<{
      Buckets?: Array<{ Name: string; Location?: string; CreationDate?: string }>
    }>('getService', {})
    const buckets = (data.Buckets ?? []).map((b) => {
      const region = (b.Location ?? '').replace(/\.cos\..*$/, '')
      return { name: b.Name, region, creationDate: b.CreationDate }
    })
    for (const b of buckets) if (b.region) this.regionCache.set(b.name, b.region)
    return buckets
  }

  async listObjects(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    const params: Record<string, unknown> = {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      MaxKeys: opts.maxKeys ?? 500
    }
    if (opts.prefix) params.Prefix = opts.prefix
    if (opts.delimiter !== undefined) params.Delimiter = opts.delimiter
    if (opts.continuationToken) params.Marker = opts.continuationToken
    const data = await this.call<{
      Contents?: Array<{ Key: string; Size: number; LastModified?: string; ETag?: string; StorageClass?: string }>
      CommonPrefixes?: Array<{ Prefix: string }>
      IsTruncated?: boolean | string
      NextMarker?: string
    }>('getBucket', params)
    const items: ObjectMeta[] = (data.Contents ?? []).map((o) => ({
      key: o.Key,
      size: Number(o.Size),
      lastModified: o.LastModified ? new Date(o.LastModified).toISOString() : '',
      storageClass: mapStorageClass(o.StorageClass),
      etag: (o.ETag ?? '').replace(/"/g, '') || undefined
    }))
    const truncated = data.IsTruncated === true || data.IsTruncated === 'true'
    return { items, prefixes: (data.CommonPrefixes ?? []).map((p) => p.Prefix), nextToken: truncated ? data.NextMarker : undefined }
  }

  async headObject(bucket: string, key: string): Promise<ObjectMeta> {
    const data = await this.call<{ headers: Record<string, string> }>('headObject', {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key
    })
    const h = data.headers ?? {}
    const restore = h['x-cos-restore']
    const restoreState: RestoreState = restore
      ? String(restore).includes('ongoing-request="true"')
        ? 'Restoring'
        : 'Restored'
      : 'None'
    return {
      key,
      size: Number(h['content-length']),
      lastModified: h['last-modified'] ? new Date(h['last-modified']).toISOString() : '',
      storageClass: mapStorageClass(h['x-cos-storage-class']),
      etag: (h.etag ?? '').replace(/"/g, '') || undefined,
      contentHash: h['x-cos-hash-crc64ecma'],
      mimeType: h['content-type'],
      restoreState
    }
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; onProgress?: (t: number, total: number) => void; token?: string }
  ): Promise<NodeJS.ReadableStream> {
    const params: Record<string, unknown> = {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key
    }
    // COS SDK 只透传 params.Headers，params.Range 会被忽略 → 断点续传必须放进 Headers
    const headers: Record<string, string> = {}
    if (opts?.rangeStart !== undefined) {
      headers.Range = `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}`
    }
    // 复用 SDK 内置的下载进度（loaded/total/speed），比自己数字节更准
    if (opts?.onProgress) {
      const cb = opts.onProgress
      params.onProgress = (pd: { loaded?: number; total?: number }) => {
        if (pd?.loaded !== undefined) cb(pd.loaded, pd.total ?? 0)
      }
    }
    params.Headers = headers

    // 必须用 SDK 的 getObjectStream（base.js:2205 置 ReturnStream=true 并【同步】返回 PassThrough）。
    // 沿用 getObject + Output 的写法会让回调等到整包写完才触发：数据在 await 返回前就被
    // counterStream 的 data 监听器消费丢弃 → 落地 0 字节，且写入流永不 finish → 任务永久挂起。
    const sdk = this.cos as unknown as {
      getObjectStream: (p: Record<string, unknown>, cb: (err: unknown) => void) => CosStream
    }
    let stream: CosStream | null = null
    let pendingError: Error | null = null
    stream = sdk.getObjectStream.call(this.cos, params, (err) => {
      if (!err) return
      const e = err instanceof Error ? err : new Error(String(err))
      if (stream) stream.destroy?.(e)
      else pendingError = e
    })
    // SDK 出错时也会直接向流 emit('error')：兜底监听，避免无下游监听器时变成未捕获异常
    stream.on('error', () => {
      /* 真实错误已由 SDK 回调与下游管道共同处理 */
    })
    if (pendingError) stream.destroy?.(pendingError)
    return stream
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
    const params: Record<string, unknown> = {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key,
      onProgress: (pd: { loaded?: number; total?: number }) => {
        if (pd?.loaded !== undefined) opts?.onProgress?.(pd.loaded, pd.total ?? size)
      }
    }
    // ⚠️ COS SDK 的 putObject **只认 Body，不认 FilePath**（勿改成 FilePath，勿删）：
    //   SDK 的 util.getFileSize(api, params, cb) 对「除 sliceUploadFile 外的所有接口」
    //   强制要求 params.Body，缺失即在发起请求前直接回调
    //   Error('missing param Body')（code/message 均为 "missing param Body"）。
    //   FilePath 只有 sliceUploadFile（分片上传）支持 —— 传给 putObject 会被静默忽略，
    //   表现为「文件浏览器上传」与「同步上传」全部失败（阿里云/七牛自己读文件，故不受影响）。
    //   限速包装后仍是流，只需多套一层 wrap，不影响 Body 的合法性。
    const source = createReadStream(localPath)
    params.Body = opts?.throttle ? source.pipe(opts.throttle.wrapStream()) : source
    // 必须显式给 Content-Length，否则会退化为 chunked 传输（且 SDK 无法算出 size）
    params.ContentLength = size
    if (opts?.mimeType) params.ContentType = opts.mimeType
    if (opts?.headers) params.Headers = opts.headers
    await this.call<unknown>('putObject', params)
    opts?.onProgress?.(size, size)
    const meta = await this.headObject(bucket, key)
    return meta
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
    const params: Record<string, unknown> = {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key,
      FilePath: localPath,
      partSize: Math.max(1, Math.round((opts?.partSize ?? 8 * 1024 * 1024) / (1024 * 1024))),
      Async: false,
      onProgress: (pd: { loaded?: number; total?: number }) => {
        if (pd?.loaded !== undefined) opts?.onProgress?.(pd.loaded, pd.total ?? size)
      }
    }
    if (opts?.mimeType) params.ContentType = opts.mimeType
    if (opts?.checkpoint) params.checkpoint = opts.checkpoint
    await this.call<unknown>('sliceUploadFile', params)
    const meta = await this.headObject(bucket, key)
    return { meta }
  }

  async copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    const region = this.regionFor(bucket)
    await this.call<unknown>('putObjectCopy', {
      Bucket: bucket,
      Region: region,
      Key: dstKey,
      CopySource: `${bucket}.cos.${region}.myqcloud.com/${encodeURI(srcKey)}`
    })
  }

  async createFolder(bucket: string, key: string): Promise<void> {
    const k = key.endsWith('/') ? key : `${key}/`
    await this.call<unknown>('putObject', {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: k,
      Body: Buffer.alloc(0)
    })
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.call<unknown>('deleteObject', { Bucket: bucket, Region: this.regionFor(bucket), Key: key })
  }

  /** 批量删除：deleteMultipleObject 单次 ≤1000（需求 10.2） */
  async deleteObjects(bucket: string, keys: string[]): Promise<void> {
    const region = this.regionFor(bucket)
    for (let i = 0; i < keys.length; i += 1000) {
      await this.call<unknown>('deleteMultipleObject', {
        Bucket: bucket,
        Region: region,
        Objects: keys.slice(i, i + 1000).map((k) => ({ Key: k })),
        Quiet: true
      })
    }
  }

  /** 删除目录：COS 目录是虚拟前缀，列举前缀下全部对象后删除 */
  async deleteDirectory(bucket: string, key: string): Promise<number> {
    return deletePrefixRecursive(this, bucket, key)
  }

  async generateTemporaryUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    // 永久密钥签名无固定上限（需求 10.2）；ttl=0 表示不签名（公有读直链）
    const ttl = Math.max(60, Math.floor(ttlSeconds))
    const data = await this.call<{ Url: string }>('getObjectUrl', {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key,
      Sign: true,
      Expires: ttl
    })
    return data.Url
  }

  async restoreArchiveObject(bucket: string, key: string, days: number): Promise<void> {
    await this.call<unknown>('restoreObject', {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key,
      RestoreOutput: { Days: days, CASJobParameters: { Tier: 'Standard' } }
    })
  }

  async getRestoreState(bucket: string, key: string): Promise<RestoreState> {
    return (await this.headObject(bucket, key)).restoreState ?? 'None'
  }

  /** 默认公网域名：<bucket>.cos.<region>.myqcloud.com（需求：Bucket 绑定域名自动对应） */
  async getDefaultDomain(bucket: string): Promise<string | undefined> {
    return `${bucket}.cos.${this.regionFor(bucket)}.myqcloud.com`
  }

  /**
   * Bucket 统计（三期 6.6.4）：经云监控 GetMonitorData（TC3-HMAC-SHA256 签名）。
   * 指标：StdStorage/ObjectNumber/IaStorage/ArchiveStorage/DeepArchiveStorage/IntelligentTieringStorage，
   * 维度 Bucket；容量=各存储层之和（StdStorage 等单位 MB）。
   * 文档：https://cloud.tencent.com/document/product/248/13655
   */
  async getBucketStat(bucket: string): Promise<BucketStat> {
    const region = this.regionFor(bucket)
    const secretId = this.creds.secretId ?? ''
    const secretKey = this.creds.secretKey ?? ''
    const ts = Math.floor(Date.now() / 1000)
    const date = new Date(ts * 1000).toISOString().slice(0, 10)

    const body = JSON.stringify({
      Namespace: 'QCE/COS',
      'MetricName.0': 'StdStorage',
      'MetricName.1': 'ObjectNumber',
      'MetricName.2': 'IaStorage',
      'MetricName.3': 'ArchiveStorage',
      'MetricName.4': 'DeepArchiveStorage',
      'MetricName.5': 'IntelligentTieringStorage',
      Period: 86400,
      StartTime: new Date((ts - 7 * 86400) * 1000).toISOString(),
      EndTime: new Date(ts * 1000).toISOString(),
      'Dimensions.0.Name': 'Bucket',
      'Dimensions.0.Value': bucket
    })

    const service = 'monitor'
    const host = 'monitor.tencentcloudapi.com'
    const contentType = 'application/json; charset=utf-8'
    const hashedPayload = createHash('sha256').update(body, 'utf-8').digest('hex')
    const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:getmonitordata\n`
    const signedHeaders = 'content-type;host;x-tc-action'
    const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`
    const stringToSign = `TC3-HMAC-SHA256\n${ts}\n${date}/${service}/tc3_request\n${createHash('sha256')
      .update(canonicalRequest, 'utf-8')
      .digest('hex')}`
    const hmac = (key: Buffer | string, data: string): Buffer =>
      createHmac('sha256', key).update(data, 'utf-8').digest()
    const kDate = hmac(`TC3${secretKey}`, date)
    const kSigning = hmac(hmac(hmac(kDate, service), 'tc3_request'), stringToSign)
    const signature = kSigning.toString('hex')

    const res = await fetch(`https://${host}/`, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        Host: host,
        'X-TC-Action': 'GetMonitorData',
        'X-TC-Version': '2018-07-24',
        'X-TC-Timestamp': String(ts),
        'X-TC-Region': region,
        Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${date}/${service}/tc3_request, SignedHeaders=${signedHeaders}, Signature=${signature}`
      },
      body
    })
    const json = (await res.json()) as {
      Response?: {
        Error?: { Code: string; Message: string }
        DataPoints?: Array<{ MetricName?: string; Values?: number[]; Sum?: number[] }>
      }
    }
    if (json.Response?.Error) {
      throw new Error(`云监控查询失败：${json.Response.Error.Code} ${json.Response.Error.Message}`)
    }
    const points = json.Response?.DataPoints ?? []
    const lastOf = (name: string): number | undefined => {
      const dp = points.find((d) => d.MetricName === name)
      const arr = dp?.Values ?? dp?.Sum
      return arr && arr.length ? arr[arr.length - 1] : undefined
    }
    // StdStorage 等单位 MB → 字节；对象数单位：个
    const storageMB = ['StdStorage', 'IaStorage', 'ArchiveStorage', 'DeepArchiveStorage', 'IntelligentTieringStorage']
      .map((m) => lastOf(m))
      .filter((v): v is number => typeof v === 'number')
    const objectCount = lastOf('ObjectNumber')
    if (!storageMB.length && objectCount === undefined) {
      throw new Error('云监控暂无该 Bucket 的监控数据（新桶或指标未采集），稍后再试')
    }
    return {
      capacityBytes: storageMB.length ? Math.round(storageMB.reduce((s, v) => s + v, 0) * 1024 * 1024) : undefined,
      objectCount: objectCount ?? undefined,
      asOf: new Date().toISOString()
    }
  }

  /**
   * 列举未完成的分块上传任务（审计 P1-5）。
   * COS 的 ListMultipartUploads 通过 key-marker + upload-id-marker 分页。
   */
  async listMultipartUploads(
    bucket: string
  ): Promise<Array<{ key: string; uploadId: string; initiated?: string }>> {
    const out: Array<{ key: string; uploadId: string; initiated?: string }> = []
    let keyMarker = ''
    let uploadIdMarker = ''
    for (let guard = 0; guard < 50; guard++) {
      const params: Record<string, unknown> = {
        Bucket: bucket,
        Region: this.regionFor(bucket),
        Prefix: '',
        MaxUploads: 1000
      }
      if (keyMarker) params.KeyMarker = keyMarker
      if (uploadIdMarker) params.UploadIdMarker = uploadIdMarker
      const data = await this.call<{
        ListMultipartUploadsResult?: {
          Upload?: Array<{ Key?: string; UploadId?: string; Initiated?: string }>
          IsTruncated?: boolean | string
          NextKeyMarker?: string
          NextUploadIdMarker?: string
        }
      }>('multipartList', params)
      const res = data.ListMultipartUploadsResult ?? {}
      for (const u of res.Upload ?? []) {
        out.push({ key: u.Key ?? '', uploadId: u.UploadId ?? '', initiated: u.Initiated })
      }
      const truncated = res.IsTruncated === true || res.IsTruncated === 'true'
      if (!truncated || !res.NextKeyMarker) break
      keyMarker = res.NextKeyMarker
      uploadIdMarker = res.NextUploadIdMarker ?? ''
    }
    return out
  }

  /** 中止未完成的分块上传任务，释放已上传分块占用的存储 */
  async abortMultipartUpload(bucket: string, key: string, uploadId: string): Promise<void> {
    await this.call<unknown>('multipartAbort', {
      Bucket: bucket,
      Region: this.regionFor(bucket),
      Key: key,
      UploadId: uploadId
    })
  }
}
