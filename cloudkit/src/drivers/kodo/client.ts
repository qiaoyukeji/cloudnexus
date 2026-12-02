// 七牛 Kodo 客户端 v2：官方 Node SDK（qiniu 8.x）
// 管理类：BucketManager（stat/listPrefix/delete/copy/restoreAr）；鉴权：SDK generateAccessToken
// 上传：小文件 form_up.putFile；大文件 resume_up.putFileV2（分片 v2）
// 区域：/v4/query 自动探测 → 自定义 Zone（上传/下载域名）
import qiniu from 'qiniu'
import { createReadStream, mkdirSync, statSync } from 'fs'
import { dirname } from 'path'
import { Readable } from 'stream'
import { counterStream, withTimeout } from '../../util'
import { urlsafeBase64 } from './qetag'
import { buildSignedDownloadUrl, isSourceDomain, SRC_DOMAIN_MAX_TTL } from './downloadSign'
import { putTimeToSeconds } from './time'
import type { Throttle } from '../../contracts'

const UC_URL = 'https://uc.qiniuapi.com'
const QUERY_URL = 'https://api.qiniu.com/v4/query'
/** 分片上传超时兜底（30 分钟）：SDK 网络异常不回调时避免任务永久挂起 */
const RESUMABLE_TIMEOUT_MS = 30 * 60 * 1000

export interface RestListResult {
  files: Array<{ name: string; isFolder: boolean; size: number; mtimeSec: number; mimeType?: string; type?: number }>
  iter?: string
}

function sdkCall<T>(run: (done: (err: unknown, body: T, info: { statusCode?: number }) => void) => void): Promise<{ body: T; status: number }> {
  return new Promise((resolve, reject) => {
    run((err, body, info) => {
      if (err) reject(err)
      else resolve({ body, status: (info as { statusCode?: number })?.statusCode ?? 200 })
    })
  })
}

function statSize(localPath: string): number {
  return statSync(localPath).size
}

interface ListResult {
  marker?: string
  items?: Array<{ key: string; hash?: string; fsize: number; mimeType?: string; type?: number; putTime: number }>
  /** 带 delimiter 时返回的公共前缀（即目录），不含 delimiter 时不返回 */
  commonPrefixes?: string[]
}

interface StatResult {
  fsize: number
  hash?: string
  md5?: string
  mimeType?: string
  type: number
  putTime: number
  restoreStatus?: number
}

export class QiniuClient {
  private mac: qiniu.auth.digest.Mac
  private config: qiniu.conf.Config
    private bm: qiniu.rs.BucketManager
  private regions = new Map<string, { up: string; io: string }>()

  constructor(
    private ak: string,
    private sk: string
  ) {
    this.mac = new qiniu.auth.digest.Mac(ak, sk)
    this.config = new qiniu.conf.Config()
    this.bm = new qiniu.rs.BucketManager(this.mac, this.config)
  }

  /** 区域自动探测（需求 10.3：/v4/query），供上传 Zone 与下载 io 域名 */
  async ensureRegion(bucket: string): Promise<{ up: string; io: string; ioSrc?: string }> {
    const cached = this.regions.get(bucket)
    if (cached) return cached
    const url = `${QUERY_URL}?ak=${encodeURIComponent(this.ak)}&bucket=${encodeURIComponent(bucket)}`
    const res = (await (await fetch(url)).json()) as {
      hosts?: Array<{ up?: { domains?: string[] }; io?: { domains?: string[] }; io_src?: { domains?: string[] } }>
    }
    const host = res.hosts?.[0]
    const region = {
      up: host?.up?.domains?.[0] ?? 'up-z0.qiniup.com',
      io: host?.io?.domains?.[0] ?? 'iovip-z0.qiniuio.com',
      // io_src 是空间的源站域名（形如 <bucket>.kodo-cn-east-1.qiniucs.com），
      // 绑定域名证书过期时它是唯一可靠的下载入口
      ioSrc: host?.io_src?.domains?.[0]
    }
    this.regions.set(bucket, region)
    return region
  }

  /** 空间列表（官方 generateAccessToken 签名：path\n，无 Host 行） */
  async listBuckets(): Promise<string[]> {
    const token = qiniu.util.generateAccessToken(this.mac, `${UC_URL}/buckets`)
    const res = await fetch(`${UC_URL}/buckets`, {
      headers: { Authorization: token }
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`七牛列举空间失败: HTTP ${res.status} ${text.slice(0, 200)}`)
    return JSON.parse(text) as string[]
  }

  /** 列举（listPrefix）：dirPath 为目录前缀；delimiter='/' 返回单层（浏览器），不传则递归平铺（同步/搜索） */
  async listDir(
    bucket: string,
    dirPath: string,
    iter?: string,
    limit = 1000,
    delimiter: string | undefined = '/'
  ): Promise<RestListResult> {
    const opts = {
      prefix: dirPath || undefined,
      marker: iter || undefined,
      limit: Math.min(limit, 1000),
      delimiter
    }
    const { body } = await sdkCall<ListResult>((done) => this.bm.listPrefix(bucket, opts, done))
    const files: RestListResult['files'] = []
    const seen = new Set<string>()
    for (const it of body?.items ?? []) {
      const name = it.key.slice(dirPath.length)
      if (it.key.endsWith('/')) {
        if (!seen.has(name)) {
          seen.add(name)
          files.push({ name, isFolder: true, size: 0, mtimeSec: 0 })
        }
        continue
      }
      if (seen.has(name)) continue
      seen.add(name)
      files.push({
        name,
        isFolder: false,
        size: it.fsize,
        // 七牛 putTime 单位为 100 纳秒 → 换算为秒需除以 1e7（除以 1e4 得到的是毫秒，量纲会差 1000 倍）
        mtimeSec: putTimeToSeconds(it.putTime),
        mimeType: it.mimeType,
        type: it.type
      })
    }
    // 目录信息来自 commonPrefixes（SDK 类型定义：commonPrefixes?: string[]，
    // 「公共前缀的数组，如没有指定 delimiter 参数则不返回」），不解析会导致所有对象平铺、无法进入子目录
    for (const p of body?.commonPrefixes ?? []) {
      const name = dirPath && p.startsWith(dirPath) ? p.slice(dirPath.length) : p
      if (!name || seen.has(name)) continue
      seen.add(name)
      files.push({ name, isFolder: true, size: 0, mtimeSec: 0 })
    }
    return { files, iter: body?.marker || undefined }
  }

  async head(bucket: string, key: string): Promise<{ size: number; dateSec: number; mimeType?: string; hash?: string; md5?: string; type: number; restoreStatus?: number }> {
    const { body, status } = await sdkCall<StatResult>((done) => this.bm.stat(bucket, key, done))
    // 七牛对「对象不存在」返回 612，且 SDK 走 resolve 分支（错误信息塞在 body.error 里）。
    // 若不拦截，下游会把 fsize/mimeType 读成 undefined → 预览静默退化为「不支持预览」。
    if (status >= 400 || (body && typeof body === 'object' && 'error' in body)) {
      const msg = (body as { error?: string } | undefined)?.error ?? `HTTP ${status}`
      throw new Error(`七牛查询对象信息失败: ${msg}`)
    }
    const st = body as unknown as {
      fsize: number
      hash?: string
      md5?: string
      mimeType?: string
      type: number
      putTime: number
      restoreStatus?: number
    }
    return {
      size: st.fsize,
      // putTime 单位为 100 纳秒 → 秒
      dateSec: putTimeToSeconds(st.putTime),
      mimeType: st.mimeType,
      hash: st.hash,
      md5: st.md5,
      type: st.type,
      restoreStatus: st.restoreStatus
    }
  }

  /** 小文件表单上传（SDK form_up）；返回服务端 hash（qetag）供完整性比对 */
  async putFileWithHash(
    bucket: string,
    key: string,
    localPath: string,
    mimeType?: string,
    throttle?: Throttle | null
  ): Promise<string | undefined> {
    statSize(localPath)
    const putPolicy = new qiniu.rs.PutPolicy({ scope: `${bucket}:${key}` })
    const token = putPolicy.uploadToken(this.mac)
    await this.applyUploadZone(bucket)
    const uploader = new qiniu.form_up.FormUploader(this.config)
    const extra = new qiniu.form_up.PutExtra()
    if (mimeType) extra.mimeType = mimeType
    if (throttle) {
      // 限速上传：传经令牌桶包装的流，SDK 不再自行读文件
      const stream = createReadStream(localPath).pipe(throttle.wrapStream())
      const { body } = await sdkCall<{ key?: string; hash?: string }>((done) =>
        uploader.putStream(token, key, stream, extra, done)
      )
      return body?.hash
    }
    const { body } = await sdkCall<{ key?: string; hash?: string }>((done) =>
      uploader.putFile(token, key, localPath, extra, done)
    )
    return body?.hash
  }

  /** 大文件：SDK 分片 v2 上传（putFileV2 + PutExtra.create），resumeRecordFile 实现断点续传 */
  async resumableUpload(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      mimeType?: string
      partSize?: number
      recordFile?: string
      onProgress?: (t: number, total: number) => void
      onCheckpoint?: (cp: unknown) => void
    }
  ): Promise<void> {
    statSize(localPath)
    const putPolicy = new qiniu.rs.PutPolicy({ scope: `${bucket}:${key}` })
    const token = putPolicy.uploadToken(this.mac)
    await this.applyUploadZone(bucket)
    // 断点记录文件由 SDK 直接写入，目录必须先存在
    if (opts?.recordFile) {
      try {
        mkdirSync(dirname(opts.recordFile), { recursive: true })
      } catch {
        /* 目录创建失败时交由 SDK 报错，不在此处吞掉 */
      }
    }
    const uploader = new qiniu.resume_up.ResumeUploader(this.config)
    const partSizeMB = opts?.partSize ? Math.round(opts.partSize / (1024 * 1024)) : undefined
    const extra = qiniu.resume_up.PutExtra.create(
      undefined,
      undefined,
      opts?.mimeType,
      opts?.recordFile,
      opts?.onProgress, // progressCallback（uploadBytes, totalBytes）
      partSizeMB,
      'v2'
    )
    // 超时兜底：SDK 在网络异常时可能不回调完成事件，无兜底会让任务永久挂起
    await withTimeout(
      sdkCall((done) => uploader.putFileV2(token, key, localPath, extra, done)),
      RESUMABLE_TIMEOUT_MS,
      '七牛分片上传'
    )
    opts?.onCheckpoint?.({ recordFile: opts.recordFile })
  }

  /** 上传前按 /v4/query 结果设置 Zone（上传与 io 域名） */
  private async applyUploadZone(bucket: string): Promise<void> {
    const { up, io } = await this.ensureRegion(bucket)
    this.config.zone = new qiniu.conf.Zone([up], [up], io, 'rs.qbox.me', 'rsf.qbox.me', 'api.qiniu.com')
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await sdkCall((done) => this.bm.delete(bucket, key, done))
  }

  /** 创建目录：表单上传 0 字节对象（key 以 / 结尾） */
  async createFolder(bucket: string, dirPath: string): Promise<void> {
    const key = dirPath.endsWith('/') ? dirPath : `${dirPath}/`
    const putPolicy = new qiniu.rs.PutPolicy({ scope: `${bucket}:${key}` })
    const token = putPolicy.uploadToken(this.mac)
    await this.applyUploadZone(bucket)
    const uploader = new qiniu.form_up.FormUploader(this.config)
    await sdkCall((done) => uploader.put(token, key, Buffer.alloc(0), new qiniu.form_up.PutExtra(), done))
  }

  async copy(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    await sdkCall((done) => this.bm.copy(bucket, srcKey, bucket, dstKey, { force: true }, done))
  }

  /** 归档取回（SDK restoreAr，entry = EncodedEntryURI） */
  async restoreAr(bucket: string, key: string, days: number): Promise<void> {
    await sdkCall((done) => this.bm.restoreAr(urlsafeBase64(`${bucket}:${key}`), days, done))
  }

  /** 查询空间绑定的下载域名（UC 管理 API：GET /v2/domains?tbl=<bucket>），带缓存 */
  private domainCache = new Map<string, string[]>()
  async listBucketDomains(bucket: string): Promise<string[]> {
    const cached = this.domainCache.get(bucket)
    if (cached) return cached
    const url = `${UC_URL}/v2/domains?tbl=${encodeURIComponent(bucket)}`
    const token = qiniu.util.generateAccessToken(this.mac, url)
    const res = await fetch(url, { headers: { Authorization: token } })
    const text = await res.text()
    if (!res.ok) throw new Error(`七牛下载域名查询失败: HTTP ${res.status} ${text.slice(0, 160)}`)
    const json = JSON.parse(text) as unknown
    if (!Array.isArray(json)) return []
    const domains = json
      .map((d) => (typeof d === 'string' ? d : ((d as { domain?: string; Domain?: string })?.domain ?? (d as { Domain?: string })?.Domain ?? '')))
      .filter(Boolean)
    this.domainCache.set(bucket, domains)
    return domains
  }

  /**
   * 解析可用的下载域名（审计 P1-17）。
   *
   * 回退链：空间绑定域名 → 空间源站域名(io_src) → 七牛 io 域名。
   * 绑定域名缺失时，源站域名同样支持私有空间鉴权（+ token），
   * 因此「未绑定域名就完全无法下载」的问题得以缓解。
   *
   * 注意：up 域名是上传端点，不支持 GET 下载，故不纳入下载回退链。
   */
  private async resolveDownloadDomains(bucket: string): Promise<string[]> {
    const out: string[] = []
    const push = (d?: string): void => {
      if (d && !out.includes(d)) out.push(d)
    }
    for (const d of await this.listBucketDomains(bucket)) push(d)
    try {
      const { io, ioSrc } = await this.ensureRegion(bucket)
      push(ioSrc)
      push(io)
    } catch {
      /* 区域探测失败时仅用绑定域名 */
    }
    return out
  }

  /**
   * 签名有效期自适应（审计 P1-17）。
   *
   * 固定 1 小时会在传输大文件途中过期，导致下载中断。
   * 按文件大小与保守速率下限估算所需时长，并留 1.5 倍余量与 5 分钟缓冲。
   */
  private adaptiveTtl(sizeBytes: number, ttlSeconds: number, ttlMax: number): number {
    const MIN_RATE_BPS = 100 * 1024 // 保守速率下限：100 KB/s
    const need = sizeBytes > 0 ? Math.ceil((sizeBytes / MIN_RATE_BPS) * 1.5) + 300 : 0
    const requested = Math.max(60, ttlSeconds)
    const cap = ttlMax > 0 ? ttlMax : 30 * 86400
    return Math.min(Math.max(requested, need), cap)
  }

  /** 默认下载域名：空间绑定域名优先，其次七牛源站域名 */
  async getDefaultDomain(bucket: string): Promise<string | undefined> {
    const domains = await this.resolveDownloadDomains(bucket)
    return domains[0]
  }

  /**
   * 私有下载链接（需求 10.3：e + HmacSHA1，协议规定算法）。
   *
   * 签名算法对齐官方 SDK 的 privateDownloadUrl：
   *   token = urlsafe_base64(HMAC-SHA1(secretKey, `<path>?e=<deadline>`))
   * 注意 qiniu.util.hmacSha1 的参数顺序是 (data, key)。
   */
  async downloadUrl(
    bucket: string,
    key: string,
    ttlSeconds: number,
    ttlMax: number,
    sizeBytes?: number
  ): Promise<string> {
    const urls = await this.downloadUrlChain(bucket, key, ttlSeconds, ttlMax, sizeBytes)
    if (!urls.length) {
      throw new Error('该空间没有可用的下载域名：请检查七牛控制台的空间绑定，或确认网络可达七牛源站域名')
    }
    return urls[0]
  }

  /**
   * 生成按优先级排列的候选下载链接（绑定域名 → 源站域名 → io → up）。
   *
   * 两个关键约束（均为实测踩坑）：
   * 1. 签名串必须是**完整下载 URL**（协议 + 域名 + 路径 + ?e=），签 path 会 401；
   * 2. 源站域名（*.qiniucs.com）对 `e` 的未来偏移有上限，超过约 5 分钟会返回
   *    403 RequestExpiresTooSkewed，因此源站域名单独使用较短有效期。
   *
   * 绑定域名的 TLS 证书可能过期或配置错误（实测遇到 decode.ac.cn / gitnote.cn 证书过期），
   * 此时必须能自动回退到下一个候选域名，否则预览/下载会整体失败。
   */
  private async downloadUrlChain(
    bucket: string,
    key: string,
    ttlSeconds: number,
    ttlMax: number,
    sizeBytes?: number
  ): Promise<string[]> {
    const domains = await this.resolveDownloadDomains(bucket)
    const out: string[] = []
    for (const d of domains) {
      const ttl = isSourceDomain(d)
        ? Math.min(SRC_DOMAIN_MAX_TTL, ttlSeconds)
        : this.adaptiveTtl(sizeBytes ?? 0, ttlSeconds, ttlMax)
      const deadline = Math.floor(Date.now() / 1000) + ttl
      out.push(buildSignedDownloadUrl({ ak: this.ak, sk: this.sk, host: d, key, deadline }))
    }
    return out
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; signal?: AbortSignal; onProgress?: (t: number, total: number) => void }
  ): Promise<NodeJS.ReadableStream> {
    // 先取文件大小用于自适应签名有效期；取不到时按 0 处理（走最小 TTL）
    let size = 0
    try {
      const st = await this.head(bucket, key)
      size = st.size
    } catch {
      /* 忽略：签名仍可用，只是有效期按最小值算 */
    }
    const urls = await this.downloadUrlChain(bucket, key, 3600, 30 * 86400, size)
    if (!urls.length) {
      throw new Error('该空间没有可用的下载域名：请检查七牛控制台的空间绑定，或确认网络可达七牛源站域名')
    }
    const headers: Record<string, string> = {}
    if (opts?.rangeStart !== undefined) {
      headers.Range = `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}`
    }
    // 绑定域名的证书可能过期（实测 decode.ac.cn / gitnote.cn 证书已过期），
    // 网络层失败时自动回退到下一个候选域名（源站域名 → io 域名）
    let lastErr: unknown = null
    let certExpired = false
    for (const base of urls) {
      let res: Response
      try {
        res = await fetch(base, { headers, signal: opts?.signal })
      } catch (e) {
        lastErr = e
        const cause = (e as { cause?: { code?: string; message?: string } }).cause
        const msg = `${(cause?.code ?? '')} ${(cause?.message ?? (e as Error).message ?? '')}`.toLowerCase()
        if (msg.includes('cert') || msg.includes('ssl') || msg.includes('tls')) certExpired = true
        continue
      }
      if (!res.ok || !res.body) {
        const bodyText = await res.text().catch(() => '')
        lastErr = new Error(`七牛下载失败: HTTP ${res.status} ${bodyText.slice(0, 160)}`)
        continue
      }
      const total = Number(res.headers.get('content-length') ?? 0)
      const node = Readable.fromWeb(res.body as never)
      if (opts?.onProgress) {
        const cb = opts.onProgress
        let count = 0
        node.on('data', (c: Buffer) => {
          count += c.length
          cb(count, total)
        })
      }
      return node
    }
    if (certExpired) {
      throw new Error(
        '七牛下载失败：空间绑定域名的 HTTPS 证书已过期或无效。请在七牛控制台为该空间更换绑定域名 / 续期 SSL 证书后重试。' +
          `（技术细节：${lastErr instanceof Error ? lastErr.message : String(lastErr)}）`
      )
    }
    throw new Error(
      `七牛下载失败（已尝试 ${urls.length} 个域名）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
    )
  }
}
