// 又拍云原生 REST 客户端（v0.api.upyun.com，操作员认证）
// 认证：Authorization: UpYun <operator>:<base64(md5(METHOD&PATH&DATE&CONTENT-LENGTH&MD5(PASSWORD)))>（已经真实凭证验证）
// 能力：目录列举(iter 分页) / PUT(Content-MD5) / 并行断点续传 / 下载 / 删除 / 复制移动 / 用量
import { createHash } from 'crypto'
import { createReadStream, statSync } from 'fs'
import { open } from 'fs/promises'
import { Readable } from 'stream'
import { counterStream, errText } from '../../util'
import { normalizeRemotePrefix } from '../../remotePath'
import type { Throttle } from '../../contracts'

/**
 * 又拍云「文件或目录不存在」错误码（40400001）。
 *
 * 又拍云是**真实目录树**，目录必须显式创建才存在；这与 OSS/COS/Kodo 的
 * 「前缀是字符串匹配、虚拟目录」语义完全不同。列举一个尚未创建的目录
 * 会返回 404 40400001，而不是空列表 —— 同步任务因此会在列举阶段就失败。
 */
export function isUpyunNotFoundError(e: unknown): boolean {
  const msg = errText(e)
  return /HTTP 404/.test(msg) && /40400001/.test(msg)
}

function md5(s: string): string {
  return createHash('md5').update(s, 'utf-8').digest('hex')
}

export const REST_HOST = 'v0.api.upyun.com'
const END_ITER = 'g2gCZAAEbmV4dGQAA2VvZg'

function encodePath(p: string): string {
  // 签名与请求均使用 URL 编码后的路径（'/' 保留）
  return p.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

export interface RestListResult {
  files: Array<{ name: string; isFolder: boolean; size: number; mtimeSec: number; mimeType?: string }>
  /** 下一页迭代器；undefined 表示结束 */
  iter?: string
}

export class UpyunRestClient {
  private controllers = new Map<string, AbortController>()

  constructor(
    private operator: string,
    private password: string
  ) {}

  registerAbort(token: string): AbortController {
    const c = new AbortController()
    this.controllers.set(token, c)
    return c
  }

  releaseAbort(token: string): void {
    this.controllers.delete(token)
  }

  /**
   * REST 签名（官方规范，含完整示例）：
   * 签名串 = METHOD & PATH(URL 编码) & DATE(RFC1123) & CONTENT-LENGTH & MD5(PASSWORD)
   * signature = MD5(签名串) → **32 位 hex 小写**（官方示例 03db45e2904663c5c9305a9c6ed62af3）
   * Authorization: UpYun <operator>:<signature>；有效期 30 分钟
   */
  private authHeaders(method: string, rawPath: string, contentLength: number, extra: Record<string, string> = {}): Record<string, string> {
    const date = new Date().toUTCString()
    const path = encodePath(rawPath)
    const signStr = `${method}&${path}&${date}&${contentLength}&${md5(this.password)}`
    const signature = md5(signStr)
    return { Authorization: `UpYun ${this.operator}:${signature}`, Date: date, ...extra }
  }

  private signalFor(token?: string): AbortSignal | undefined {
    if (!token) return undefined
    return this.registerAbort(token).signal
  }

  /**
   * 目录列举（单层）：dirPath 形如 'docs/'（不带桶名，带尾部斜杠）
   *
   * ⚠️ 尾部斜杠是**硬性**要求（勿删）：
   *   又拍云 REST API 用「路径是否以 / 结尾」区分「目录」与「文件」。
   *   GET /bucket/docs  → 被当作文件查找 → HTTP 404（code 40400001 file or directory not found）
   *   GET /bucket/docs/ → 列举目录内容 → 200
   *   用户在同步配置里手填的「云端前缀目录」常常不带尾斜杠（如 "docs"），
   *   而 OSS / COS / Kodo 的 prefix 是纯字符串前缀语义、不会 404 ——
   *   三家语义不一致，必须在本层统一归一化，否则用户填一次就踩一次。
   *
   * 归一化规则：
   *   ''            → ''（桶根，拼成 /bucket/，天然带斜杠）
   *   'docs'        → 'docs/'
   *   'docs/'       → 'docs/'（幂等）
   *   '/docs'       → 'docs/'（去首斜杠）
   */
  async listDir(
    bucket: string,
    dirPath: string,
    iter?: string,
    limit = 1000,
    token?: string
  ): Promise<RestListResult> {
    const path = `/${bucket}/${normalizeRemotePrefix(dirPath)}`
    const headers = this.authHeaders('GET', path, 0, {
      Accept: 'application/json',
      'x-list-limit': String(limit),
      ...(iter ? { 'x-list-iter': iter } : {})
    })
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      headers,
      signal: this.signalFor(token)
    })
    const text = await res.text()
    if (!res.ok) {
      // 带上完整请求路径：40400001 既可能是「目录未创建」，也可能是「桶名/凭证错误」，
      // 报错里没有路径时用户完全无从判断是哪一层目录出了问题。
      throw new Error(`又拍云列举失败: HTTP ${res.status} ${text.slice(0, 200)}（路径：${encodePath(path)}）`)
    }
    const nextIter = res.headers.get('x-list-iter') ?? undefined
    const json = JSON.parse(text) as {
      files?: Array<{ name: string; type: string; length?: number; size?: number; last_modified?: number; mime?: string }>
    }
    const files = (json.files ?? []).map((f) => ({
      name: f.name,
      isFolder: f.type === 'folder',
      size: f.length ?? f.size ?? 0,
      mtimeSec: f.last_modified ?? 0,
      mimeType: f.type === 'folder' ? undefined : f.type
    }))
    return { files, iter: nextIter && nextIter !== END_ITER ? nextIter : undefined }
  }

  /** HEAD 文件信息 */
  async head(
    bucket: string,
    key: string,
    token?: string
  ): Promise<{ size: number; dateSec: number; mimeType?: string; md5?: string }> {
    const path = `/${bucket}/${key.replace(/^\/+/, '')}`
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'HEAD',
      headers: this.authHeaders('HEAD', path, 0),
      signal: this.signalFor(token)
    })
    if (!res.ok) throw new Error(`又拍云 HEAD 失败: HTTP ${res.status}`)
    const h = res.headers
    return {
      size: Number(h.get('x-upyun-file-size') ?? h.get('content-length') ?? 0),
      dateSec: Number(h.get('x-upyun-file-date') ?? 0),
      mimeType: h.get('content-type') ?? undefined,
      md5: h.get('content-md5') ?? undefined
    }
  }

  /**
   * 简单上传：PUT + Content-MD5 服务端完整性校验（需求 6.3.6）；两遍法：先算 MD5 再流式上传。
   *
   * ⚠️ 两个请求头是硬性要求，缺一个都会上传失败（勿删）：
   *   1. `Content-MD5` 必须是 **32 位小写 hex**。又拍云认证文档明确「所有计算的 MD5 值，
   *      格式均是 32 位小写」，示例 `7ac66c0f148de9519b8bd264312c4d64`。
   *      传 base64（24 字符）会被判为 MD5 不匹配 → 400 40000006。
   *      （注意：这与 OSS / AWS S3 的 Content-MD5 用 base64 相反，别照搬。）
   *   2. 必须显式带 `Content-Length`。fetch 以 ReadableStream 为 body 时默认走
   *      `Transfer-Encoding: chunked`，而又拍云**不支持 chunked 上传**
   *      （错误码 40000011）；同时签名串里的 CONTENT_LENGTH 也须与请求头一致。
   */
  async putFile(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      mimeType?: string
      signal?: AbortSignal
      onProgress?: (t: number, total: number) => void
      throttle?: Throttle | null
    }
  ): Promise<void> {
    const size = statSync(localPath).size
    const path = `/${bucket}/${key.replace(/^\/+/, '')}`
    const contentMd5 = await md5FileHex(localPath)
    const counter = counterStream((n) => opts?.onProgress?.(n, size), 300)
    // 上传限速：把文件流经令牌桶包装后再交给 fetch
    const source = createReadStream(localPath).pipe(counter)
    const stream = opts?.throttle ? source.pipe(opts.throttle.wrapStream()) : source
    const headers = this.authHeaders('PUT', path, size, {
      'Content-Type': opts?.mimeType ?? 'application/octet-stream',
      // 见上方说明：又拍云不接受 chunked，且与签名中的 CONTENT_LENGTH 须一致
      'Content-Length': String(size),
      // 32 位小写 hex（不是 base64）
      'Content-MD5': contentMd5
    })
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'PUT',
      headers,
      body: Readable.toWeb(stream) as never,
      // Fetch 规范要求：以 ReadableStream 作为请求体时必须显式声明 duplex:'half'，
      // 否则 undici / Chromium 都会抛「RequestInit: duplex option is required」
      duplex: 'half',
      signal: opts?.signal
    } as unknown as RequestInit)
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`又拍云上传失败: HTTP ${res.status} ${text.slice(0, 200)}`)
    }
    opts?.onProgress?.(size, size)
  }

  /**
   * 并行式断点续传上传（X-Upyun-Multi-Stage: initiate → upload → complete）
   * 分块：1M 整数倍（默认 1M，最大 50M），未完成任务 24h 清理；
   * checkpoint：{ uuid, partSize, fileSize, parts: number[] }（已传分块序号）
   */
  async resumableUpload(
    bucket: string,
    key: string,
    localPath: string,
    opts?: {
      mimeType?: string
      partSize?: number
      checkpoint?: { uuid?: string; partSize?: number; fileSize?: number; parts?: number[] }
      onProgress?: (t: number, total: number) => void
      onCheckpoint?: (cp: unknown) => void
      signal?: AbortSignal
    }
  ): Promise<void> {
    const size = statSync(localPath).size
    const path = `/${bucket}/${key.replace(/^\/+/, '')}`
    const partSize = Math.min(Math.max(opts?.partSize ?? 4 * 1024 * 1024, 1024 * 1024), 50 * 1024 * 1024)
    if (partSize % (1024 * 1024) !== 0) throw new Error('又拍云分块大小必须为 1M 的整数倍')

    // 初始化（204 + X-Upyun-Multi-Uuid）或复用 checkpoint
    let uuid = opts?.checkpoint?.uuid
    const parts: number[] = Array.isArray(opts?.checkpoint?.parts) ? opts!.checkpoint!.parts! : []
    if (!uuid || opts?.checkpoint?.fileSize !== size || opts?.checkpoint?.partSize !== partSize) {
      const headers = this.authHeaders('PUT', path, 0, {
        'X-Upyun-Multi-Stage': 'initiate',
        'X-Upyun-Multi-Length': String(size),
        'X-Upyun-Multi-Part-Size': String(partSize),
        'X-Upyun-Multi-Disorder': 'true',
        ...(opts?.mimeType ? { 'X-Upyun-Multi-Type': opts.mimeType } : {})
      })
      const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
        method: 'PUT',
        headers,
        signal: opts?.signal
      })
      if (!res.ok) {
        const text = await res.text()
        throw new Error(`又拍云断点续传初始化失败: HTTP ${res.status} ${text.slice(0, 200)}`)
      }
      uuid = res.headers.get('x-upyun-multi-uuid') ?? undefined
      if (!uuid) throw new Error('又拍云断点续传初始化未返回 X-Upyun-Multi-Uuid')
      parts.length = 0
      opts?.onCheckpoint?.({ uuid, partSize, fileSize: size, parts: [] })
    }

    const totalParts = Math.ceil(size / partSize)
    const fh = await open(localPath, 'r')
    try {
      for (let i = 0; i < totalParts; i++) {
        if (parts.includes(i)) {
          opts?.onProgress?.(Math.min((i + 1) * partSize, size), size)
          continue
        }
        const start = i * partSize
        const len = Math.min(partSize, size - start)
        const buf = Buffer.alloc(len)
        await fh.read(buf, 0, len, start)
        const headers = this.authHeaders('PUT', path, len, {
          'X-Upyun-Multi-Stage': 'upload',
          'X-Upyun-Multi-Uuid': uuid,
          'X-Upyun-Part-Id': String(i),
          'Content-Type': 'application/octet-stream'
        })
        const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
          method: 'PUT',
          headers,
          body: new Uint8Array(buf),
          signal: opts?.signal
        })
        if (!res.ok) {
          const text = await res.text()
          throw new Error(`又拍云分块上传失败(第${i}块): HTTP ${res.status} ${text.slice(0, 200)}`)
        }
        parts.push(i)
        opts?.onCheckpoint?.({ uuid, partSize, fileSize: size, parts: [...parts] })
        opts?.onProgress?.(Math.min((i + 1) * partSize, size), size)
      }
    } finally {
      await fh.close()
    }

    // 完成（204 = 覆盖同名 / 201 = 新建）
    const doneHeaders = this.authHeaders('PUT', path, 0, {
      'X-Upyun-Multi-Stage': 'complete',
      'X-Upyun-Multi-Uuid': uuid
    })
    const done = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'PUT',
      headers: doneHeaders,
      signal: opts?.signal
    })
    if (!done.ok) {
      const text = await done.text()
      throw new Error(`又拍云断点续传完成失败: HTTP ${done.status} ${text.slice(0, 200)}`)
    }
  }

  /** 下载（REST 文档未承诺 Range：实测支持则返回 206，否则抛错由驱动回退 S3） */
  async getStream(
    bucket: string,
    key: string,
    opts?: { rangeStart?: number; rangeEnd?: number; signal?: AbortSignal; onProgress?: (t: number, total: number) => void }
  ): Promise<{ stream: NodeJS.ReadableStream; status: number; total: number }> {
    const path = `/${bucket}/${key.replace(/^\/+/, '')}`
    const headers = this.authHeaders('GET', path, 0, {
      ...(opts?.rangeStart !== undefined ? { Range: `bytes=${opts.rangeStart}-${opts.rangeEnd ?? ''}` } : {})
    })
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      headers,
      signal: opts?.signal
    })
    if (!res.ok || !res.body) throw new Error(`又拍云下载失败: HTTP ${res.status}`)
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
    return { stream: node, status: res.status, total }
  }

  /** 删除文件 */
  async deleteObject(bucket: string, key: string, token?: string): Promise<void> {
    const path = `/${bucket}/${key.replace(/^\/+/, '')}`
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'DELETE',
      headers: this.authHeaders('DELETE', path, 0),
      signal: this.signalFor(token)
    })
    if (!res.ok) throw new Error(`又拍云删除失败: HTTP ${res.status}`)
  }

  /** 同桶复制（仅文件） */
  async copy(bucket: string, srcKey: string, dstKey: string): Promise<void> {
    const dstPath = `/${bucket}/${dstKey.replace(/^\/+/, '')}`
    const srcUri = encodePath(`/${bucket}/${srcKey.replace(/^\/+/, '')}`)
    const res = await fetch(`https://${REST_HOST}${encodePath(dstPath)}`, {
      method: 'PUT',
      headers: this.authHeaders('PUT', dstPath, 0, {
        'X-Upyun-Copy-Source': srcUri,
        'Content-Length': '0'
      })
    })
    if (!res.ok) throw new Error(`又拍云复制失败: HTTP ${res.status}`)
  }

  /** 空间用量（字节） */
  async usage(bucket: string): Promise<number> {
    const path = `/${bucket}/`
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}?usage`, {
      headers: this.authHeaders('GET', path, 0)
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`又拍云用量查询失败: HTTP ${res.status} ${text.slice(0, 160)}`)
    return Number(text.trim()) || 0
  }

  /**
   * 目录是否存在（HEAD，x-upyun-file-type: folder）。
   * 返回 false 表示该路径尚未创建 —— 又拍云不会像 OSS 那样自动产生虚拟目录。
   */
  async dirExists(bucket: string, dirPath: string): Promise<boolean> {
    const path = `/${bucket}/${normalizeRemotePrefix(dirPath)}`
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'HEAD',
      headers: this.authHeaders('HEAD', path, 0)
    })
    if (res.status === 404) return false
    if (!res.ok) throw new Error(`又拍云检查目录失败: HTTP ${res.status}（路径：${encodePath(path)}）`)
    return res.headers.get('x-upyun-file-type') === 'folder'
  }

  /**
   * 创建目录：POST /<bucket>/<dir>/ + 请求头 folder=true。
   *
   * ⚠️ 必须是 POST + folder=true（官方 REST 文档「创建目录」）。
   * 此前实现用 PUT 且不传 folder 头，实际是「上传一个空文件」而非创建目录，
   * 导致用户在应用里新建的目录并不存在，后续列举直接 40400001。
   */
  async createFolder(bucket: string, dirPath: string): Promise<void> {
    const normalized = normalizeRemotePrefix(dirPath)
    if (!normalized) return // 桶根天然存在，无需创建
    const path = `/${bucket}/${normalized}`
    const res = await fetch(`https://${REST_HOST}${encodePath(path)}`, {
      method: 'POST',
      headers: this.authHeaders('POST', path, 0, { folder: 'true' })
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`又拍云创建目录失败: HTTP ${res.status} ${text.slice(0, 200)}（路径：${encodePath(path)}）`)
    }
  }
}

/**
 * 流式计算文件 MD5，输出 **32 位小写 hex**。
 * 又拍云的 Content-MD5 头与签名里的 MD5 一律用此格式（官方文档明确「32 位小写」）；
 * 与 OSS / AWS S3 要求的 base64 不同，勿改成 digest('base64')。
 */
async function md5FileHex(localPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5')
    const stream = createReadStream(localPath)
    stream.on('data', (c: string | Buffer) => hash.update(c))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}
