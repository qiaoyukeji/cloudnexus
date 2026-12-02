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
  jpe: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  heic: 'image/heic',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  jsonl: 'application/json',
  xml: 'application/xml',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  py: 'text/x-python',
  rb: 'text/x-ruby',
  java: 'text/x-java',
  go: 'text/x-go',
  rs: 'text/x-rust',
  c: 'text/x-c',
  h: 'text/x-c',
  cpp: 'text/x-c++',
  hpp: 'text/x-c++',
  cs: 'text/x-csharp',
  php: 'text/x-php',
  sh: 'text/x-sh',
  bat: 'text/x-bat',
  ps1: 'text/x-powershell',
  sql: 'text/x-sql',
  ini: 'text/plain',
  conf: 'text/plain',
  config: 'text/plain',
  cfg: 'text/plain',
  env: 'text/plain',
  properties: 'text/plain',
  toml: 'text/plain',
  gitignore: 'text/plain',
  vue: 'text/plain',
  swift: 'text/x-swift',
  kt: 'text/x-kotlin',
  lua: 'text/x-lua',
  pl: 'text/x-perl',
  r: 'text/x-r',
  dart: 'text/x-dart',
  scala: 'text/x-scala',
  dockerfile: 'text/plain',
  makefile: 'text/plain',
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

/**
 * 上传同名冲突自动重命名：foo.txt -> foo (1).txt
 * 注意：必须始终以「原始 key」为基准递增序号，若拿上一次的候选再算一次，
 * 会产出 "a (1).txt (1)" 这类畸形名称。
 */
export function conflictRenameKey(key: string, seq = 1): string {
  const slash = key.lastIndexOf('/')
  const dir = slash >= 0 ? key.slice(0, slash + 1) : ''
  const name = key.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  return `${dir}${base} (${seq})${ext}`
}

/**
 * 冲突副本命名（双向同步败方，需求 6.5.5.3）：foo.txt -> foo.conflict-20261128T101010.txt
 *
 * 同时兼容 Windows 的反斜杠与 POSIX 的正斜杠路径分隔符。
 */
export function conflictCopyKey(key: string, suffix = 'conflict'): string {
  const dot = key.lastIndexOf('.')
  const sep = Math.max(key.lastIndexOf('\\'), key.lastIndexOf('/'))
  // 去掉毫秒分隔点：20261128T101010.123 → 20261128T101010（否则会得到带双点的文件名）
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '').slice(0, 14)
  const base = dot > sep ? key.slice(0, dot) : key
  const ext = dot > sep ? key.slice(dot) : ''
  return `${base}.${suffix}-${stamp}${ext}`
}

/**
 * 判断错误是否为「对象/空间不存在」。
 * 鉴权失败、网络抖动等错误绝不能被当成「对象不存在」，
 * 否则 upload 冲突探测会把真实故障误判为新对象并触发无谓改名。
 */
export function isNotFoundError(e: unknown): boolean {
  const t = errText(e).toLowerCase()
  // 各 SDK 把结构化信息挂在错误对象上（errText 只取 message，会丢失）：
  //   OSS  ali-oss: Error('Object not exists') + { status: 404, code: 'NoSuchKey', name: 'NoSuchKeyError' }
  //   COS  cos-sdk: code 'NoSuchKey' / statusCode 404
  //   Kodo qiniu:  Error('... no such file or directory')（无结构化字段，走文本兜底）
  //   Upyun:       HTTP 404 + code 40400001（文本兜底）
  // 结构化字段比 message 文本可靠，优先判断；但鉴权/服务端错误必须先排除，
  // 绝不能把真实故障误判成「对象不存在」而触发无谓改名（审计 P1-9）。
  const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {}
  const code = String(o.code ?? '').toLowerCase()
  const name = String(o.name ?? '').toLowerCase()
  const status = Number(o.status ?? o.statusCode ?? 0)

  // 1) 鉴权 / 服务端错误优先排除（结构化 + 文本双通道）
  if (status >= 400 && status !== 404) return false
  if (/\b(403|401|500|502|503|504)\b/.test(t) && !/\b404\b/.test(t)) return false

  // 2) 结构化字段
  if (code === 'nosuchkey' || code === 'nosuchbucket' || name === 'nosuchkeyerror') return true
  if (status === 404) return true

  // 3) 文本兜底（含四家 SDK 的实际措辞）
  return (
    t.includes('nosuchkey') ||
    t.includes('no such key') ||
    t.includes('nosuchbucket') ||
    t.includes('not found') ||
    t.includes('notfound') ||
    /\b404\b/.test(t) ||
    t.includes('does not exist') ||
    t.includes('not exists') || // OSS: 'Object not exists'
    t.includes('no such file') || // Kodo: 'no such file or directory'
    t.includes('no such directory')
  )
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

/**
 * 超时兜底。
 * 部分第三方 SDK 在网络异常时不回调完成事件，若无兜底会让传输任务永久挂起
 * （审计 P0-1 同类问题）。超时后抛出可识别错误，任务转入失败态而非永久运行。
 */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        // 不 unref：等待期间应保持事件循环活跃，避免传输任务被静默搁置
        timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)}s）`)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
