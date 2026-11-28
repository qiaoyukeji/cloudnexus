// qetag 与 CRC64-ECMA 单元测试
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'crypto'
import { writeFile, mkdir } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { computeQetag } from '../src/main/core/drivers/kodo/qetag'
import { crc64ecma, crc64Update, CRC64_INIT } from '../src/main/core/drivers/util'

async function tmpFile(bytes: Buffer): Promise<string> {
  const dir = join(tmpdir(), `csa-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await mkdir(dir, { recursive: true })
  const p = join(dir, 'f.bin')
  await writeFile(p, bytes)
  return p
}

function urlsafe(b: Buffer): string {
  return b.toString('base64').replace(/\//g, '_').replace(/\+/g, '-')
}

test('qetag 小文件（≤4MB）：0x16 + SHA1', async () => {
  const content = Buffer.from('hello qiniu')
  const p = await tmpFile(content)
  const expected = urlsafe(Buffer.concat([Buffer.from([0x16]), createHash('sha1').update(content).digest()]))
  assert.equal(await computeQetag(p), expected)
})

test('qetag 空文件', async () => {
  const p = await tmpFile(Buffer.alloc(0))
  const expected = urlsafe(Buffer.concat([Buffer.from([0x16]), createHash('sha1').update(Buffer.alloc(0)).digest()]))
  assert.equal(await computeQetag(p), expected)
})

test('qetag 大文件（>4MB 分块）：0x96 + SHA1(分块 SHA1 拼接)', async () => {
  const BLOCK = 4 * 1024 * 1024
  const b1 = Buffer.alloc(BLOCK, 0x61)
  const b2 = Buffer.alloc(BLOCK, 0x62)
  const b3 = Buffer.alloc(1024, 0x63)
  const p = await tmpFile(Buffer.concat([b1, b2, b3]))
  const shas = [
    createHash('sha1').update(b1).digest(),
    createHash('sha1').update(b2).digest(),
    createHash('sha1').update(b3).digest()
  ]
  const expected = urlsafe(Buffer.concat([Buffer.from([0x96]), createHash('sha1').update(Buffer.concat(shas)).digest()]))
  assert.equal(await computeQetag(p), expected)
})

test('CRC64(XZ) 标准校验向量 "123456789" = 995DC9BBDF1939FA（阿里云 crc64ecma）', () => {
  const crc = crc64ecma(Buffer.from('123456789'))
  assert.equal(crc.toString(16), '995dc9bbdf1939fa')
})

test('CRC64 分段计算与整段一致（流式寄存器语义）', () => {
  const data = Buffer.from('1234567890abcdef')
  const whole = crc64ecma(data)
  const split = crc64Update(CRC64_INIT, data.subarray(0, 5)) ^ ((1n << 64n) - 1n)
  const split2 = crc64Update(crc64Update(CRC64_INIT, data.subarray(0, 5)), data.subarray(5)) ^ ((1n << 64n) - 1n)
  assert.equal(split2.toString(16), whole.toString(16))
  void split
})
