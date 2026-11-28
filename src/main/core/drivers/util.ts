// 驱动层公共工具
import { PassThrough } from 'stream'

/** 进度节流包装流：统计字节数并按间隔回调 */
export function counterStream(onBytes?: (bytes: number) => void, intervalMs = 200): PassThrough {
  const pt = new PassThrough()
  let count = 0
  let last = 0
  pt.on('data', (chunk: Buffer) => {
    count += chunk.length
    const now = Date.now()
    if (onBytes && now - last >= intervalMs) {
      last = now
      onBytes(count)
    }
  })
  pt.on('end', () => onBytes?.(count))
  return pt
}

/** 读取完整流为 Buffer（预览用，需控制对象大小） */
export async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of stream as AsyncIterable<unknown>) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array))
  }
  return Buffer.concat(chunks)
}

/**
 * CRC64（阿里/腾讯响应头 x-oss-hash-crc64ecma / x-cos-hash-crc64ecma 同算法）
 * 依据阿里云官方文档：crcmod.mkCrcFun(0x142F0E1EBA9EA3693, initCrc=0, xorOut=0xffffffffffffffff, rev=True)
 * crcmod 在 xorOut≠0 时对初值与结尾同时异或 → 等效 CRC-64/XZ：
 * 反射多项式 0xC96C5795D7870F42、初始寄存器全 1、结尾异或全 1。
 * 标准校验值：'123456789' → 0x995DC9BBDF1939FA
 */
const CRC64_POLY = 0xc96c5795d7870f42n
const CRC64_XOROUT = (1n << 64n) - 1n

const CRC64_TABLE: bigint[] = (() => {
  const table: bigint[] = []
  for (let i = 0; i < 256; i++) {
    let c = BigInt(i)
    for (let k = 0; k < 8; k++) {
      c = c & 1n ? (c >> 1n) ^ CRC64_POLY : c >> 1n
    }
    table.push(c)
  }
  return table
})()

/** 流式更新寄存器（不含结尾异或）；初始寄存器为 CRC64_INIT */
export const CRC64_INIT = (1n << 64n) - 1n

export function crc64Update(prev: bigint, data: Buffer): bigint {
  let crc = prev
  for (const byte of data) {
    crc = CRC64_TABLE[Number((crc ^ BigInt(byte)) & 0xffn)] ^ (crc >> 8n)
  }
  return crc
}

/** 单次计算（含结尾异或，与厂商响应头同值） */
export function crc64ecma(data: Buffer): bigint {
  return crc64Update(CRC64_INIT, data) ^ CRC64_XOROUT
}

/** 将 bigint CRC 转为厂商响应头同格式的十进制字符串 */
export function crc64ToString(crc: bigint): string {
  return crc.toString(10)
}

/** 扩展名 → MIME 推断（厂商 HEAD 不返回 Content-Type 时的兜底，如又拍云 S3 模式） */
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  xml: 'application/xml',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
  pdf: 'application/pdf'
}

export function mimeFromExt(key: string): string | undefined {
  const dot = key.lastIndexOf('.')
  if (dot < 0) return undefined
  const ext = key.slice(dot + 1).toLowerCase()
  return EXT_MIME[ext]
}

/** Windows 长路径（>240 字符）启用 \\?\ 前缀（需求 7.1.2） */
export function toLongPath(p: string): string {
  if (p.length > 240 && !p.startsWith('\\\\?\\') && /^[a-zA-Z]:\\/.test(p)) {
    return `\\\\?\\${p}`
  }
  return p
}

/** 有界并发执行（保持顺序返回结果） */
export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<Array<{ item: T; result?: R; error?: unknown }>> {
  const results: Array<{ item: T; result?: R; error?: unknown }> = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const idx = next++
      if (idx >= items.length) return
      try {
        results[idx] = { item: items[idx], result: await fn(items[idx], idx) }
      } catch (error) {
        results[idx] = { item: items[idx], error }
      }
    }
  })
  await Promise.all(workers)
  return results
}

/** 上传同名冲突自动重命名：foo.txt -> foo (2).txt */
export function conflictRenameKey(key: string): string {
  const slash = key.lastIndexOf('/')
  const dir = slash >= 0 ? key.slice(0, slash + 1) : ''
  const name = key.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 1; n < 1000; n++) {
    const candidate = `${dir}${base} (${n})${ext}`
    return candidate // 由调用方在覆盖确认逻辑里再检查，这里返回首个候选
  }
  return `${dir}${base} (${Date.now()})${ext}`
}

/** 冲突副本命名（双向同步败方，需求 6.5.5.3）：foo.txt -> foo.conflict-20261128T101010.txt */
export function conflictCopyKey(key: string, suffix = 'conflict'): string {
  const slash = key.lastIndexOf('/')
  const dir = slash >= 0 ? key.slice(0, slash + 1) : ''
  const name = key.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  return `${dir}${base}.${suffix}-${stamp}${ext}`
}

/** 把任意 error 转成可展示信息（避免把凭据等对象序列化进日志，需求 7.5.2） */
export function errText(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  try {
    return JSON.stringify(e).slice(0, 500)
  } catch {
    return String(e)
  }
}
