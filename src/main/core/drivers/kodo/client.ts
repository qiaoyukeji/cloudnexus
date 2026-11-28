// 七牛 Kodo 客户端 v2：官方 Node SDK（qiniu 8.x）
// 管理类：BucketManager（stat/listPrefix/delete/copy/restoreAr）；鉴权：SDK generateAccessToken
// 上传：小文件 form_up.putFile；大文件 resume_up.putFileV2（分片 v2）
// 区域：/v4/query 自动探测 → 自定义 Zone（上传/下载域名）
import qiniu from 'qiniu'
import { createReadStream, statSync } from 'fs'
import { Readable } from 'stream'
import { counterStream } from '../util'
import { urlsafeBase64 } from './qetag'
import { putTimeToSeconds } from './time'

const UC_URL = 'https://uc.qiniuapi.com'
const QUERY_URL = 'https://api.qiniu.com/v4/query'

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
  async ensureRegion(bucket: string): Promise<{ up: string; io: string }> {
    const cached = this.regions.get(bucket)
    if (cached) return cached
    const url = `${QUERY_URL}?ak=${encodeURIComponent(this.ak)}&bucket=${encodeURIComponent(bucket)}`
    const res = (await (await fetch(url)).json()) as {
      hosts?: Array<{ up?: { domains?: string[] }; io?: { domains?: string[] } }>
    }
    const host = res.hosts?.[0]
    const region = {
      up: host?.up?.domains?.[0] ?? 'up-z0.qiniup.com',
      io: host?.io?.domains?.[0] ?? 'iovip-z0.qiniuio.com'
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
    const { body } = await sdkCall<StatResult>((done) => this.bm.stat(bucket, key, done))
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
    mimeType?: string
  ): Promise<string | undefined> {
    statSize(localPath)
    const putPolicy = new qiniu.rs.PutPolicy({ scope: `${bucket}:${key}` })
    const token = putPolicy.uploadToken(this.mac)
    await this.applyUploadZone(bucket)
    const uploader = new qiniu.form_up.FormUploader(this.config)
    const extra = new qiniu.form_up.PutExtra()
    if (mimeType) extra.mimeType = mimeType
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
    await sdkCall((done) => uploader.putFileV2(token, key, localPath, extra, done))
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

  /** 默认下载域名：空间绑定的第一个域名（七牛自动查询） */
  async getDefaultDomain(bucket: string): Promise<string | undefined> {
    const domains = await this.listBucketDomains(bucket)
    return domains[0]
  }

  /** 私有下载链接（需求 10.3：e + HmacSHA1，协议规定算法）：域名取空间绑定的下载域名 */
  async downloadUrl(bucket: string, key: string, ttlSeconds: number, ttlMax: number): Promise<string> {
    const domains = await this.listBucketDomains(bucket)
    if (!domains.length) {
      throw new Error('该空间未绑定下载域名：请在七牛控制台绑定域名后重试（或使用临时外链以外的方式分发）')
    }
    const escKey = key.split('/').map((s) => encodeURIComponent(s)).join('/')
    const path = `/${escKey}`
    const deadline = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(ttlSeconds, ttlMax > 0 ? ttlMax : 30 * 86400))
    // 私有下载凭证为七牛协议强制算法（HMAC-SHA1），复用官方 SDK 内置原语计算
    const signStr = `${path}?e=${deadline}\n`
    const sign = urlsafeBase64(qiniu.util.hmacSha1(this.sk, signStr))
    return `https://${domains[0]}${path}?e=${deadline}&token=${this.ak}:${sign}`
  }

  async getObjectStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; signal?: AbortSignal; onProgress?: (t: number, total: number) => void }
  ): Promise<NodeJS.ReadableStream> {
    const base = await this.downloadUrl(bucket, key, 3600, 30 * 86400)
    const headers: Record<string, string> = {}
    if (opts?.rangeStart !== undefined) {
      headers.Range = `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}`
    }
    const res = await fetch(base, { headers, signal: opts?.signal })
    if (!res.ok || !res.body) {
      const bodyText = await res.text().catch(() => '')
      throw new Error(`七牛下载失败: HTTP ${res.status} ${bodyText.slice(0, 160)}`)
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
}
