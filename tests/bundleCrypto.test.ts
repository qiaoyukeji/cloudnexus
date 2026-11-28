// 账号导入导出加密链路单元测试（导出→导入往返、口令错误、文件篡改、盐/IV 随机性）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openBundle, sealBundle } from '../src/main/core/store/bundleCrypto'

const PAYLOAD = JSON.stringify({
  version: 1,
  exportedAt: '2026-11-28T00:00:00.000Z',
  accounts: [
    {
      name: '又拍云主账号',
      vendor: 'upyun',
      label: '素材',
      urlTemplate: 'https://cdn.example.com/{key}',
      credentials: {
        vendor: 'upyun',
        accessKeyId: 'AK_TEST_ONLY',
        accessKeySecret: 'SK_TEST_ONLY',
        bucketName: 'demo-space'
      }
    },
    { name: '七牛', vendor: 'kodo', credentials: { vendor: 'kodo', ak: 'AK2', sk: 'SK2' } }
  ]
})

test('导出→导入往返：载荷逐字节一致', () => {
  const bundle = sealBundle(PAYLOAD, 'Str0ng-Passw0rd')
  assert.equal(openBundle(bundle, 'Str0ng-Passw0rd'), PAYLOAD)
})

test('导出包为合法结构且不含明文凭据', () => {
  const bundle = sealBundle(PAYLOAD, 'Str0ng-Passw0rd')
  const file = JSON.parse(bundle) as Record<string, unknown>
  assert.equal(file.format, 'cloudnexus-accounts')
  assert.ok(file.kdf && file.cipher && file.ciphertext)
  // 明文凭据绝不能出现在导出文本中
  assert.equal(bundle.includes('AK_TEST_ONLY'), false)
  assert.equal(bundle.includes('SK_TEST_ONLY'), false)
  assert.equal(bundle.includes('demo-space'), false)
})

test('口令错误 → 解密校验失败', () => {
  const bundle = sealBundle(PAYLOAD, 'Str0ng-Passw0rd')
  assert.throws(() => openBundle(bundle, 'Wrong-Passw0rd'), /口令错误或文件已损坏/)
})

test('口令长度不足 → 导出被拒绝', () => {
  assert.throws(() => sealBundle(PAYLOAD, 'short'), /口令至少 8 位/)
})

test('密文被篡改 → 认证失败（GCM 完整性保护）', () => {
  const file = JSON.parse(sealBundle(PAYLOAD, 'Str0ng-Passw0rd')) as { ciphertext: string }
  const raw = Buffer.from(file.ciphertext, 'base64')
  raw[0] = raw[0] ^ 0xff
  file.ciphertext = raw.toString('base64')
  assert.throws(() => openBundle(JSON.stringify(file), 'Str0ng-Passw0rd'), /口令错误或文件已损坏/)
})

test('非账号包 / 非法 JSON → 明确报错', () => {
  assert.throws(() => openBundle('{"format":"other"}', 'Str0ng-Passw0rd'), /不是云枢账号导出包/)
  assert.throws(() => openBundle('not-json', 'Str0ng-Passw0rd'), /格式无效/)
})

test('两次导出盐/IV 不同（每次密文唯一）', () => {
  const a = JSON.parse(sealBundle(PAYLOAD, 'Str0ng-Passw0rd')) as { kdf: { salt: string }; cipher: { iv: string } }
  const b = JSON.parse(sealBundle(PAYLOAD, 'Str0ng-Passw0rd')) as { kdf: { salt: string }; cipher: { iv: string } }
  assert.notEqual(a.kdf.salt, b.kdf.salt)
  assert.notEqual(a.cipher.iv, b.cipher.iv)
})
