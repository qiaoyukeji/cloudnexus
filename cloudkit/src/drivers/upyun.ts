// 又拍云驱动 v3：REST 主通道（操作员凭证）+ S3 兜底（空间级凭证），两者任一可用即可工作
// REST：列举/上传(Content-MD5)/并行断点续传/删除/复制/移动/用量
// S3 兜底：列举(ListBuckets 已实测可用)/ListV2 浏览/上传/分片/下载(Range)/外链/碎片管理
import { createReadStream, statSync } from 'fs'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
  UploadPartCommand,
  PutObjectCommand,
  CopyObjectCommand
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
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
  type Throttle
} from '../contracts'
import { isUpyunNotFoundError, UpyunRestClient, type RestListResult } from './upyun/rest'
import { counterStream, errText, mimeFromExt, runWithConcurrency } from '../util'
import { normalizeRemotePrefix } from '../remotePath'
import { deletePrefixRecursive } from '../deleteDirectory'

const S3_HOST = 'https://s3.api.upyun.com'
const UPYUN_CAPS: DriverCaps = {
  batchDelete: false, // 又拍云无批量删除 API → 循环实现
  archiveRestore: false, // 无归档类型
  maxPresignTtl: 604800,
  maxParts: 10000,
  minPartSize: 1024 * 1024, // REST 断点续传分块为 1M 整数倍
  supportsRangeDownload: true
}

export class UpyunDriver implements IStorageDriver {
  readonly caps = UPYUN_CAPS
  private creds: AccountCredentials
  private rest: UpyunRestClient | null = null
  private s3: S3Client | null = null
  private s3Built = false
  private aborts = new Map<string, AbortController>()
  /** 已确认存在的目录（bucket:dir），避免每个文件都发一次 HEAD */
  private ensuredDirs = new Set<string>()

  constructor(creds: AccountCredentials) {
    this.creds = creds
    if (creds.operator && creds.password) {
      this.rest = new UpyunRestClient(creds.operator, creds.password)
    }
  }

  /** S3 兜底客户端：仅当账号填写 S3 访问凭证时可用（懒构建） */
  private s3Client(): S3Client | null {
    if (!this.s3Built) {
      this.s3Built = true
      if (this.creds.accessKeyId && this.creds.accessKeySecret) {
        this.s3 = new S3Client({
          endpoint: this.creds.endpoint ?? S3_HOST,
          region: 'us-east-1',
          forcePathStyle: true,
          credentials: {
            accessKeyId: this.creds.accessKeyId,
            secretAccessKey: this.creds.accessKeySecret
          },
          // S3 兼容服务普遍不支持 CRC64NVME trailing checksum（ErrSignatureDoesNotMatch 踩坑）
          requestChecksumCalculation: 'WHEN_REQUIRED',
          responseChecksumValidation: 'WHEN_REQUIRED'
        })
      }
    }
    return this.s3
  }

  private s3Send<T>(command: unknown, token?: string): Promise<T> {
    const s3 = this.s3Client()
    if (!s3) throw new Error('又拍云：该操作需要 S3 访问凭证（账号中未填写）')
    return (s3 as unknown as { send: (c: unknown, o?: unknown) => Promise<T> }).send(command, {
      abortSignal: this.registerAbort(token)
    })
  }

  private registerAbort(token?: string): AbortSignal | undefined {
    if (!token) return undefined
    const c = new AbortController()
    this.aborts.set(token, c)
    return c.signal
  }

  abortTransfer(token: string): void {
    this.aborts.get(token)?.abort()
    this.aborts.delete(token)
    this.rest?.releaseAbort(token)
  }

  destroy(): void {
    for (const c of this.aborts.values()) c.abort()
    this.aborts.clear()
    this.s3?.destroy()
  }

  private requireRest(): UpyunRestClient {
    if (!this.rest) throw new Error('又拍云：REST 主通道未配置（账号中无操作员凭证），请填写或改用 S3 兜底')
    return this.rest
  }

  /**
   * 列举时遇到「目录尚未创建」返回空结果，而不是让整个同步失败。
   *
   * 又拍云是真实目录树（OSS/COS/Kodo 是虚拟前缀）：列举一个还没建过的目录
   * 会返回 404 40400001。对同步来说「目录不存在」等价于「目录下没有对象」，
   * 应视为空；但桶根 404 说明桶名或凭证有问题，必须继续抛出。
   */
  private async restListDirSafe(
    bucket: string,
    dir: string,
    iter: string | undefined,
    limit: number
  ): Promise<RestListResult | null> {
    try {
      return await this.requireRest().listDir(bucket, dir, iter, limit)
    } catch (e) {
      if (dir && isUpyunNotFoundError(e)) return null
      throw e
    }
  }

  /**
   * 确保 key 的各级父目录存在（上传前调用）。
   * 又拍云 PUT 文件到不存在的目录会失败；逐级 HEAD → 不存在则 POST + folder=true。
   */
  private async restEnsureParentDir(bucket: string, key: string): Promise<void> {
    const slash = key.lastIndexOf('/')
    if (slash < 0) return // 桶根下的文件无需建目录
    const rest = this.requireRest()
    let cur = ''
    for (const seg of key.slice(0, slash).split('/').filter(Boolean)) {
      cur += `${seg}/`
      const cacheKey = `${bucket}:${cur}`
      if (this.ensuredDirs.has(cacheKey)) continue
      if (!(await rest.dirExists(bucket, cur))) {
        try {
          await rest.createFolder(bucket, cur)
        } catch (e) {
          // 并发同步时另一路可能刚建好：复核一次，仍不存在才真失败
          if (!(await rest.dirExists(bucket, cur))) throw e
        }
      }
      this.ensuredDirs.add(cacheKey)
    }
  }

  async listBuckets(): Promise<BucketInfo[]> {
    // 凭证为空间级：优先返回账号中填写的空间名；否则 S3 ListBuckets（已实测可用）
    if (this.creds.bucketName) return [{ name: this.creds.bucketName }]
    const s3 = this.s3Client()
    if (s3) {
      const res = await (s3 as unknown as { send: (c: unknown) => Promise<{ Buckets?: Array<{ Name?: string }> }> }).send(
        new ListBucketsCommand({})
      )
      return (res.Buckets ?? []).map((b) => ({ name: b.Name ?? '' }))
    }
    throw new Error('请在账号中填写「空间名」（控制台 → 云存储 → 空间列表）或 S3 访问凭证')
  }

  /** 默认测试域名：<bucket>.test.upcdn.net（公有读空间直链可用；测试域名有限速与有效期） */
  async getDefaultDomain(bucket: string): Promise<string | undefined> {
    return `${bucket}.test.upcdn.net`
  }

  /**
   * 列举对象（双通道）：
   * - REST 可用：delimiter='/' 单层 listDir；无 delimiter 递归走完整前缀；
   * - 仅 S3：ListObjectsV2（delimiter 单层 / continuation 递归分页）。
   *
   * ⚠️ REST 分支的前缀必须归一化（勿删）：
   *   又拍云 REST 靠「路径是否以 / 结尾」区分目录与文件，且本驱动用
   *   `prefix + 文件名` 拼接返回的 key —— 前缀缺尾斜杠会同时导致：
   *     ① 请求路径 /bucket/docs 被当作文件 → HTTP 404（40400001）
   *     ② 返回的 key 变成 "docsa.txt"（缺分隔符，与真实对象名对不上）
   *   S3 分支是「字符串前缀」语义（"docs" 与 "docs/" 都合法），保持原样不归一化。
   */
  async listObjects(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    const rest = this.rest
    const s3 = this.s3Client()
    // REST 通道的目录前缀统一归一化（桶根为 ''，目录以 / 结尾）
    const restPrefix = normalizeRemotePrefix(opts.prefix ?? '')
    if (opts.delimiter && s3) {
      return this.s3ListSingleLevel(bucket, opts)
    }
    if (opts.delimiter && rest) {
      return this.restListSingleLevel(bucket, restPrefix, opts.maxKeys ?? 500, opts.continuationToken)
    }
    // 递归（同步引擎 / 深度搜索）
    if (rest) return this.restRecursive(bucket, restPrefix)
    if (s3) return this.s3Recursive(bucket, opts)
    throw new Error('又拍云：请在账号中填写操作员凭证或 S3 访问凭证')
  }

  private async s3ListSingleLevel(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    const res = await this.s3Send<{
      Contents?: Array<{ Key?: string; Size?: number; LastModified?: Date; ETag?: string }>
      CommonPrefixes?: Array<{ Prefix?: string }>
      IsTruncated?: boolean
      NextContinuationToken?: string
    }>(
      new ListObjectsV2Command({
        Bucket: bucket,
        MaxKeys: opts.maxKeys ?? 500,
        Prefix: opts.prefix || undefined,
        Delimiter: opts.delimiter ?? undefined,
        ContinuationToken: opts.continuationToken || undefined
      })
    )
    return {
      items: (res.Contents ?? [])
        .filter((o) => o.Key !== undefined && o.Size !== undefined)
        .map((o) => ({
          key: o.Key as string,
          size: o.Size as number,
          lastModified: o.LastModified?.toISOString() ?? '',
          storageClass: 'Standard' as const,
          etag: (o.ETag ?? '').replace(/"/g, '') || undefined
        })),
      prefixes: (res.CommonPrefixes ?? []).map((p) => p.Prefix ?? ''),
      nextToken: res.IsTruncated ? res.NextContinuationToken : undefined
    }
  }

  private async s3Recursive(bucket: string, opts: ListOptions): Promise<ObjectPage> {
    const out: ObjectMeta[] = []
    let token: string | undefined
    let scanned = 0
    do {
      const page = await this.s3ListSingleLevel(bucket, {
        ...opts,
        maxKeys: 1000,
        continuationToken: token,
        delimiter: undefined
      })
      for (const it of page.items) {
        if (scanned >= 50000) break
        scanned++
        out.push(it)
      }
      token = page.nextToken
    } while (token && scanned < 50000)
    return { items: out, prefixes: [], nextToken: undefined }
  }

  /**
   * REST 单层列举（x-list-iter 分页）
   *
   * 又拍云的迭代器语义：请求头 x-list-iter 传入「上一页响应头返回的迭代值」，
   * 响应头 x-list-iter 返回「下一页的起点」。因此返回给上层的 nextToken
   * 必须是**最后一次响应**给出的迭代值——它尚未作为请求参数使用过；
   * 而 continuationToken 则是上一页的 nextToken，必须作为本轮的请求参数透传，
   * 否则「加载更多」永远回到第一页（审计 P1-4）。
   */
  private async restListSingleLevel(
    bucket: string,
    prefix: string,
    maxKeys: number,
    startIter?: string
  ): Promise<ObjectPage> {
    const items: ObjectMeta[] = []
    const prefixes: string[] = []
    let iter: string | undefined = startIter
    let lastIter: string | undefined
    do {
      const r = await this.restListDirSafe(bucket, prefix, iter, Math.min(maxKeys, 1000))
      if (!r) return { items, prefixes, nextToken: undefined } // 目录尚未创建 → 空目录
      for (const f of r.files) {
        if (f.isFolder) prefixes.push(prefix + f.name + '/')
        else
          items.push({
            key: prefix + f.name,
            size: f.size,
            lastModified: f.mtimeSec ? new Date(f.mtimeSec * 1000).toISOString() : '',
            storageClass: 'Standard',
            mimeType: f.mimeType
          })
      }
      // 本次响应的 iter 指向下一页起点
      lastIter = r.iter
      iter = r.iter
    } while (iter && items.length + prefixes.length < maxKeys)
    return { items, prefixes, nextToken: lastIter }
  }

  /** REST 递归列举（同步引擎 / 深度搜索，上限 5 万对象） */
  private async restRecursive(bucket: string, prefix: string): Promise<ObjectPage> {
    const out: ObjectMeta[] = []
    const queue: string[] = [prefix]
    let scanned = 0
    // ⚠️ 遍历目录数也要设上限：scanned 只统计「文件」，若厂商返回的目录列表
    // 里始终只有子目录（异常响应），scanned 永不增长 → 队列无限膨胀 → 内存爆掉。
    // 这里对「已遍历的目录数」同样设限，保证递归必然收敛。
    let visitedDirs = 0
    while (queue.length && scanned < 50000 && visitedDirs < 20000) {
      const dir = queue.shift()!
      visitedDirs++
      let iter: string | undefined
      do {
        const r = await this.restListDirSafe(bucket, dir, iter, 1000)
        if (!r) break // 目录尚未创建 → 跳过这一支
        for (const f of r.files) {
          if (f.isFolder) {
            queue.push(dir + f.name + '/')
            continue
          }
          if (scanned >= 50000) break
          scanned++
          out.push({
            key: dir + f.name,
            size: f.size,
            lastModified: f.mtimeSec ? new Date(f.mtimeSec * 1000).toISOString() : '',
            storageClass: 'Standard',
            mimeType: f.mimeType
          })
        }
        iter = r.iter
      } while (iter && scanned < 50000)
    }
    return { items: out, prefixes: [], nextToken: undefined }
  }

  async headObject(bucket: string, key: string): Promise<ObjectMeta> {
    if (this.rest) {
      const info = await this.rest.head(bucket, key)
      return {
        key,
        size: info.size,
        lastModified: info.dateSec ? new Date(info.dateSec * 1000).toISOString() : '',
        storageClass: 'Standard',
        contentHash: info.md5,
        mimeType: info.mimeType || mimeFromExt(key)
      }
    }
    const res = await this.s3Send<Record<string, unknown>>(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    const r = res as unknown as { ContentLength?: number; LastModified?: Date; ETag?: string; ContentType?: string }
    return {
      key,
      size: r.ContentLength ?? 0,
      lastModified: r.LastModified?.toISOString() ?? '',
      storageClass: 'Standard',
      etag: (r.ETag ?? '').replace(/"/g, '') || undefined,
      mimeType: r.ContentType || mimeFromExt(key)
    }
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; onProgress?: (t: number, total: number) => void; token?: string }
  ): Promise<NodeJS.ReadableStream> {
    const token = opts?.token
    // S3 兜底（支持 Range 断点下载）
    if (this.s3Client()) {
      const res = await this.s3Send<{ Body?: ReadableStream | NodeJS.ReadableStream; ContentLength?: number }>(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          Range: opts?.rangeStart !== undefined ? `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}` : undefined
        }),
        token
      )
      if (!res.Body) throw new Error('又拍云 S3 兜底下载响应无内容')
      const node = (
        typeof (res.Body as { pipe?: unknown }).pipe === 'function'
          ? res.Body
          : (await import('stream')).Readable.fromWeb(res.Body as never)
      ) as NodeJS.ReadableStream
      const out = counterStream((n) =>
        opts?.onProgress?.(n + (opts.rangeStart ?? 0), (opts.rangeStart ?? 0) + (res.ContentLength ?? 0))
      )
      node.pipe(out)
      return out
    }
    // 无 S3 凭证 → REST 全量下载
    const rest = this.requireRest()
    if (opts?.rangeStart) {
      throw new Error('又拍云：断点续传下载需在账号中填写 S3 访问凭证（Range 走 S3 兜底通道）')
    }
    const r = await rest.getStream(bucket, key, { signal: this.registerAbort(token) })
    const out = counterStream((n) => opts?.onProgress?.(n, r.total))
    ;(r.stream as NodeJS.ReadableStream).pipe(out)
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
    const size = statSync(localPath).size
    // REST 优先（Content-MD5 服务端校验）
    if (this.rest) {
      await this.restEnsureParentDir(bucket, key)
      await this.rest.putFile(bucket, key, localPath, {
        mimeType: opts?.mimeType,
        signal: this.registerAbort(opts?.token),
        onProgress: opts?.onProgress,
        throttle: opts?.throttle
      })
      opts?.onProgress?.(size, size)
      return await this.headObject(bucket, key)
    }
    // S3 兜底
    const body = opts?.throttle
      ? (createReadStream(localPath).pipe(opts.throttle.wrapStream()) as never)
      : (createReadStream(localPath) as never)
    await this.s3Send<unknown>(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentLength: size,
        ContentType: opts?.mimeType
      }),
      opts?.token
    )
    opts?.onProgress?.(size, size)
    return await this.headObject(bucket, key)
  }

  async multipartUpload(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      partSize?: number
      mimeType?: string
      checkpoint?: unknown
      onProgress?: (t: number, total: number) => void
      onCheckpoint?: (cp: unknown) => void
      token?: string
    }
  ): Promise<{ meta: ObjectMeta; checkpoint?: unknown }> {
    const size = statSync(localPath).size
    // REST 优先：原生并行断点续传
    if (this.rest) {
      await this.restEnsureParentDir(bucket, key)
      const signal = this.registerAbort(opts?.token)
      await this.rest.resumableUpload(bucket, key, localPath, {
        mimeType: opts?.mimeType,
        partSize: opts?.partSize,
        checkpoint: opts?.checkpoint as { uuid?: string; partSize?: number; fileSize?: number; parts?: number[] } | undefined,
        onProgress: opts?.onProgress,
        onCheckpoint: opts?.onCheckpoint,
        signal
      })
      const meta = await this.headObject(bucket, key)
      return { meta }
    }
    // S3 兜底：分片编排（checkpoint：uploadId + parts）
    const partSize = Math.max(opts?.partSize ?? 8 * 1024 * 1024, this.caps.minPartSize)
    type Cp = { uploadId: string; partSize: number; fileSize: number; parts: Array<{ partNumber: number; etag: string; size: number }> }
    let cp = opts?.checkpoint as Cp | undefined
    if (!cp || cp.partSize !== partSize || cp.fileSize !== size) {
      const init = await this.s3Send<{ UploadId?: string }>(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: opts?.mimeType }),
        opts?.token
      )
      cp = { uploadId: init.UploadId ?? '', partSize, fileSize: size, parts: [] }
      opts?.onCheckpoint?.(cp)
    }
    const totalParts = Math.ceil(size / partSize)
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      const existing = cp.parts.find((p) => p.partNumber === partNumber)
      if (existing) {
        opts?.onProgress?.(Math.min(existing.partNumber * partSize, size), size)
        continue
      }
      const start = (partNumber - 1) * partSize
      const len = Math.min(partSize, size - start)
      const body = createReadStream(localPath, { start, end: start + len - 1 })
      const res = await this.s3Send<{ ETag?: string }>(
        new UploadPartCommand({
          Bucket: bucket,
          Key: key,
          UploadId: cp.uploadId,
          PartNumber: partNumber,
          Body: body,
          ContentLength: len
        }),
        opts?.token
      )
      cp.parts.push({ partNumber, etag: res.ETag ?? '', size: len })
      opts?.onCheckpoint?.(cp)
      opts?.onProgress?.(Math.min(partNumber * partSize, size), size)
    }
    await this.s3Send<unknown>(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: cp.uploadId,
        MultipartUpload: {
          Parts: cp.parts
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }))
        }
      }),
      opts?.token
    )
    const meta = await this.headObject(bucket, key)
    return { meta }
  }

  async copyObject(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    if (this.rest) {
      await this.rest.copy(bucket, srcKey, dstKey)
      return
    }
    await this.s3Send<unknown>(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: dstKey,
        CopySource: `${encodeURIComponent(bucket)}/${encodeURI(srcKey)}`
      })
    )
  }

  async createFolder(bucket: string, key: string): Promise<void> {
    const k = key.endsWith('/') ? key : `${key}/`
    if (this.rest) {
      await this.rest.createFolder(bucket, k)
      return
    }
    await this.s3Send<unknown>(
      new PutObjectCommand({ Bucket: bucket, Key: k, Body: Buffer.alloc(0), ContentLength: 0 })
    )
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    if (this.rest) {
      await this.rest.deleteObject(bucket, key)
      return
    }
    try {
      await this.s3Send<unknown>(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    } catch (e) {
      // 又拍云对不存在的 key 返回非标准响应（SDK 抛 UnknownError）；404 视为已删除
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      if (status === 404) return
      throw e
    }
  }

  /** 批量删除：又拍云无批量 API → 受限并发（4）逐个删除 */
  async deleteObjects(bucket: string, keys: string[]): Promise<void> {
    const results = await runWithConcurrency(keys, 4, async (key) => {
      await this.deleteObject(bucket, key)
      return key
    })
    const failed = results.filter((r) => r.error).map((r) => `${r.item}: ${errText(r.error)}`)
    if (failed.length) throw new Error(`又拍云批量删除部分失败：${failed.slice(0, 5).join('; ')}`)
  }

  /**
   * 删除目录。
   *
   * ⚠️ 又拍云 REST 的目录是**实体**，官方明确「只允许删除空目录，非空目录需先删除里面的文件」，
   * 且子目录本身也是实体，必须一并删掉，父目录才能删成功。
   * 因此这里按 BFS 收集整棵目录树，先删全部文件，再**自底向上**逐级删目录实体。
   * S3 通道是虚拟前缀语义，走通用实现即可。
   */
  async deleteDirectory(bucket: string, key: string): Promise<number> {
    const dir = normalizeRemotePrefix(key)
    if (!dir) throw new Error('拒绝删除桶根目录：请选择具体目录')
    if (!this.rest) return deletePrefixRecursive(this, bucket, dir)

    const tree: Array<{ dir: string; files: string[] }> = []
    const queue: string[] = [dir]
    const visited = new Set<string>()
    let fileCount = 0

    while (queue.length) {
      const current = queue.shift()!
      if (visited.has(current)) continue
      visited.add(current)
      // 目录数保护：异常响应里若只有子目录，scanned 不增长，必须靠目录数收敛
      if (visited.size > 20000) throw new Error('目录层级过多（超过 20000），已取消删除以免部分删除')

      const files: string[] = []
      let iter: string | undefined
      do {
        const page = await this.listObjects(bucket, {
          prefix: current,
          delimiter: '/',
          maxKeys: 1000,
          continuationToken: iter
        })
        // 又拍云列举某目录时，响应里可能夹带一个「目录自身」的占位项：
        //   key === current（size=0、etag=空 md5），它是目录实体而非文件。
        // 若把它当文件删，DELETE /bucket/<dir>/ 会先把目录实体删掉，随后
        // 「删目录实体」阶段对同一路径再删一次 → HTTP 404，整个删除失败，
        // UI 又静默吞错，表现为「点删除没反应」。这里必须先过滤掉这个伪项，
        // 目录实体只在下面的自底向上阶段删一次。
        files.push(...page.items.map((i) => i.key).filter((k) => k !== current))
        for (const p of page.prefixes) if (!visited.has(p)) queue.push(p)
        const next = page.nextToken
        if (!next || next === iter) break
        iter = next
      } while (true)

      if (fileCount + files.length > 50000) {
        throw new Error('目录文件数超过 50000 上限，已取消删除以免部分删除')
      }
      tree.push({ dir: current, files })
      fileCount += files.length
    }

    // 自底向上：先清文件，再删空目录实体（父目录必须在子目录之后删）
    const bottomUp = [...tree].reverse()
    for (const node of bottomUp) {
      if (node.files.length) await this.deleteObjects(bucket, node.files)
    }
    for (const node of bottomUp) {
      try {
        await this.rest.deleteObject(bucket, node.dir)
      } catch (e) {
        // 目录本来就不存在 → 视为已删除；其余错误必须暴露
        if (!isUpyunNotFoundError(e)) throw e
      }
    }
    return fileCount + tree.length
  }

  async generateTemporaryUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    const s3 = this.s3Client()
    if (!s3) {
      throw new Error('临时外链需在账号中填写「S3 AccessKey / SecretKey」（外链走 S3 兜底通道）')
    }
    const ttl = Math.max(60, Math.min(ttlSeconds, this.caps.maxPresignTtl))
    return getSignedUrl(
      s3 as never,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: ttl }
    )
  }

  async getBucketStat(bucket: string): Promise<BucketStat> {
    if (!this.rest) {
      throw new Error('又拍云用量统计需在账号中填写「操作员名 / 操作员密码」（原生 REST ?usage）')
    }
    return { capacityBytes: await this.rest.usage(bucket), asOf: new Date().toISOString() }
  }

  async listMultipartUploads(
    bucket: string
  ): Promise<Array<{ key: string; uploadId: string; initiated?: string }>> {
    const res = await this.s3Send<{
      Uploads?: Array<{ Key?: string; UploadId?: string; Initiated?: Date }>
    }>(new ListMultipartUploadsCommand({ Bucket: bucket }))
    return (res.Uploads ?? []).map((u) => ({
      key: u.Key ?? '',
      uploadId: u.UploadId ?? '',
      initiated: u.Initiated?.toISOString()
    }))
  }

  async abortMultipartUpload(bucket: string, key: string, uploadId: string): Promise<void> {
    await this.s3Send<unknown>(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }))
  }
}
