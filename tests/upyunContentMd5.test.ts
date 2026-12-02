// 又拍云上传报 400 40000006 「content md5 not match」的回归测试
//
// 两个协议陷阱（与 OSS / AWS S3 恰好相反）：
//   1. 又拍云的 Content-MD5 必须是 **32 位小写 hex**，不是 base64；
//   2. 流式 body 必须显式带 Content-Length，否则 fetch 走 chunked，
//      又拍云不支持（错误码 40000011）。
// 本测试直接断言驱动发给 SDK/HTTP 层的请求头，并在 mock 服务端模拟
// 又拍云的严格校验：格式不对就返回 40000006，缺长度就返回 40000011。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { UpyunRestClient } from '../src/main/core/drivers/upyun/rest'

const CONTENT = Buffer.from('hello upyun md5 contract\n', 'utf8')

interface PutCall {
  headers: Record<string, string>
  body: Buffer
  bodyLen: number
}

/** mock 又拍云 PUT：可选严格模拟官方校验 */
function mockUpyun(strict: boolean) {
  const calls: PutCall[] = []
  const original = globalThis.fetch

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    const method = init?.method || 'GET'
    const headers = (init?.headers ?? {}) as Record<string, string>
    if (method !== 'PUT') return new Response(null, { status: 200 })

    const parts: Buffer[] = []
    let bodyLen = 0
    const body = init?.body as ReadableStream<Uint8Array> | undefined
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value ?? [])
        parts.push(buf)
        bodyLen += buf.length
      }
    }
    const sent = Buffer.concat(parts)
    calls.push({ headers, body: sent, bodyLen })

    if (strict) {
      const md5 = headers['Content-MD5'] ?? ''
      const expectedHex = createHash('md5').update(sent).digest('hex')
      // 官方认证文档：所有 MD5 值均为 32 位小写
      if (!/^[0-9a-f]{32}$/.test(md5) || md5 !== expectedHex) {
        return new Response(
          JSON.stringify({ msg: 'content md5 not match', code: 40000006, id: 'mock' }),
          { status: 400 }
        )
      }
      // 官方错误码 40000011：chunked request bodies not supported yet
      if (!headers['Content-Length'] || Number(headers['Content-Length']) !== sent.length) {
        return new Response(
          JSON.stringify({ msg: 'chunked request bodies not supported yet', code: 40000011, id: 'mock' }),
          { status: 400 }
        )
      }
    }
    return new Response(null, { status: 200 })
  }) as typeof globalThis.fetch

  return { calls, restore: () => { globalThis.fetch = original } }
}

function withTempFile(t: (path: string, size: number) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'upyun-md5-'))
  const path = join(dir, 'payload.txt')
  writeFileSync(path, CONTENT)
  return t(path, CONTENT.length).finally(() => rmSync(dir, { recursive: true, force: true }))
}

test('Content-MD5 是 32 位小写 hex，不是 base64', async () => {
  await withTempFile(async (path, size) => {
    const mock = mockUpyun(false)
    try {
      await new UpyunRestClient('operator', 'password').putFile('mybucket', 'dir/a.txt', path)
      const call = mock.calls[0]
      assert.ok(call, '应发出一次 PUT')
      const md5 = call.headers['Content-MD5']
      assert.match(md5, /^[0-9a-f]{32}$/, `MD5 必须是 32 位小写 hex，实际为 ${md5}`)
      assert.equal(md5, createHash('md5').update(CONTENT).digest('hex'))
      assert.notEqual(md5, createHash('md5').update(CONTENT).digest('base64'))
      assert.equal(call.headers['Content-Length'], String(size))
      assert.equal(call.bodyLen, size)
      assert.deepEqual(call.body, CONTENT)
    } finally {
      mock.restore()
    }
  })
})

test('签名中的 CONTENT_LENGTH 与请求头 Content-Length 一致', async () => {
  await withTempFile(async (path, size) => {
    const mock = mockUpyun(false)
    try {
      await new UpyunRestClient('operator', 'password').putFile('mybucket', 'dir/a.txt', path)
      const auth = mock.calls[0].headers.Authorization
      const date = mock.calls[0].headers.Date
      const passwordMd5 = createHash('md5').update('password').digest('hex')
      const signature = createHash('md5')
        .update(`PUT&/mybucket/dir/a.txt&${date}&${size}&${passwordMd5}`)
        .digest('hex')
      assert.equal(auth, `UpYun operator:${signature}`)
    } finally {
      mock.restore()
    }
  })
})

test('通过模拟又拍云严格校验（hex + Content-Length）', async () => {
  await withTempFile(async (path) => {
    const mock = mockUpyun(true)
    try {
      await new UpyunRestClient('operator', 'password').putFile('mybucket', 'dir/a.txt', path)
      assert.equal(mock.calls.length, 1)
    } finally {
      mock.restore()
    }
  })
})
