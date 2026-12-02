// qetag：七牛对象内容 hash 算法（公开规范），用于上传完整性校验与秒传评估（需求 10.3）
// 规则：≤4MB → 0x16 前缀 + SHA1(内容)；>4MB → 0x96 前缀 + SHA1(各 4MB 分块 SHA1 的拼接)
import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { stat } from 'fs/promises'

const BLOCK_SIZE = 4 * 1024 * 1024

function urlsafe(b: Buffer): string {
  return b.toString('base64').replace(/\//g, '_').replace(/\+/g, '-')
}

export async function computeQetag(filePath: string): Promise<string> {
  const st = await stat(filePath)
  if (st.size <= BLOCK_SIZE) {
    const buf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      const stream = createReadStream(filePath)
      stream.on('data', (c: string | Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      stream.on('end', () => resolve(Buffer.concat(chunks)))
      stream.on('error', reject)
    })
    const sha = createHash('sha1').update(buf).digest()
    return urlsafe(Buffer.concat([Buffer.from([0x16]), sha]))
  }
  const blockShas: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    let rest = Buffer.alloc(0)
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => {
      let data = Buffer.concat([rest, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      while (data.length >= BLOCK_SIZE) {
        blockShas.push(createHash('sha1').update(data.subarray(0, BLOCK_SIZE)).digest())
        data = data.subarray(BLOCK_SIZE)
      }
      rest = data
    })
    stream.on('end', () => {
      if (rest.length) blockShas.push(createHash('sha1').update(rest).digest())
      resolve()
    })
    stream.on('error', reject)
  })
  const finalSha = createHash('sha1').update(Buffer.concat(blockShas)).digest()
  return urlsafe(Buffer.concat([Buffer.from([0x96]), finalSha]))
}

export function urlsafeBase64(s: string | Buffer): string {
  return (typeof s === 'string' ? Buffer.from(s, 'utf-8') : s)
    .toString('base64')
    .replace(/\//g, '_')
    .replace(/\+/g, '-')
}

