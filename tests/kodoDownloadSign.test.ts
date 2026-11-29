// 七牛私有下载凭证签名（防回归）
//
// 踩坑记录（2026-11-29）：
// 1. qiniu.util.hmacSha1 返回的**已经是 base64 字符串**，若再套一层 base64
//    （即项目里曾用的 urlsafeBase64(hmacSha1(...))），token 会被二次编码，
//    服务端一律返回 401「download token auth failed」。
// 2. 官方规范的签名串是**完整下载 URL**（协议 + 域名 + 路径 + ?e=），
//    不是仅路径；签 path 会同样 401。
// 3. 空间源站域名（*.qiniucs.com）对 e 的未来偏移有上限，
//    超过约 5 分钟会返回 403 RequestExpiresTooSkewed。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { buildSignedDownloadUrl, SRC_DOMAIN_MAX_TTL } from '../src/main/core/drivers/kodo/downloadSign'

const AK = 'test-access-key'
const SK = 'test-secret-key'

test('签名结果与七牛官方 SDK 输出完全一致', () => {
  const host = 'blog.example.com'
  const key = 'index.html'
  const deadline = 1795964848
  const url = buildSignedDownloadUrl({ ak: AK, sk: SK, host, key, deadline })

  // 官方 SDK：bm.privateDownloadUrl(domain, key, deadline)
  // 签名串 = https://<domain>/<key>?e=<deadline>
  const expectedSign = createHmac('sha1', SK)
    .update(`https://${host}/${key}?e=${deadline}`)
    .digest('base64')
    .replace(/\//g, '_')
    .replace(/\+/g, '-')
  assert.equal(url, `https://${host}/${key}?e=${deadline}&token=${AK}:${expectedSign}`)
})

test('签名串必须是完整 URL（含域名），不能只签路径', () => {
  const deadline = 1795964848
  const full = buildSignedDownloadUrl({ ak: AK, sk: SK, host: 'a.example.com', key: 'x.txt', deadline })
  const pathOnlySign = createHmac('sha1', SK)
    .update(`/x.txt?e=${deadline}`)
    .digest('base64')
    .replace(/\//g, '_')
    .replace(/\+/g, '-')
  assert.ok(!full.endsWith(pathOnlySign), '不得使用仅路径签名')
})

test('token 中的签名不得被二次 base64 编码', () => {
  const deadline = 1795964848
  const url = buildSignedDownloadUrl({ ak: AK, sk: SK, host: 'a.example.com', key: 'x.txt', deadline })
  // token 位于最后一个 query 参数，取 ak 之后的冒号分隔部分
  const token = url.slice(url.lastIndexOf('token=') + 'token='.length)
  const sig = token.slice(token.indexOf(':') + 1)
  // 若被二次编码，解出来会是一段 base64 文本而非 20 字节的 SHA1 摘要
  const decoded = Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  assert.equal(decoded.length, 20, '签名应为 20 字节 SHA1 摘要，说明未被二次编码')
})

test('不同域名产生不同签名（每个候选域名独立签名）', () => {
  const deadline = 1795964848
  const a = buildSignedDownloadUrl({ ak: AK, sk: SK, host: 'a.example.com', key: 'x.txt', deadline })
  const b = buildSignedDownloadUrl({ ak: AK, sk: SK, host: 'b.example.com', key: 'x.txt', deadline })
  assert.notEqual(a, b)
})

test('源站域名的有效期不超过上限（否则服务端返回 403 RequestExpiresTooSkewed）', () => {
  assert.ok(SRC_DOMAIN_MAX_TTL <= 300, '源站域名 TTL 必须 ≤ 5 分钟')
})

test('key 含斜杠时按路径分段编码', () => {
  const deadline = 1795964848
  const url = buildSignedDownloadUrl({ ak: AK, sk: SK, host: 'a.example.com', key: 'dir/sub/file name.txt', deadline })
  assert.ok(url.includes('dir/sub/file%20name.txt'), `路径编码不正确：${url}`)
})
