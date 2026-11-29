// OSS 驱动响应头解析防回归测试
//
// 背景：ali-oss 6.x 的 head()/getStream()/put() 返回体把响应头放在 res.headers 下，
// 旧实现按顶层 `res.headers` 读取恒为 undefined，
// 访问 headers['x-oss-restore'] 直接抛
// "Cannot read properties of undefined (reading 'x-oss-restore')"，
// 导致 OSS 的预览/下载/同步校验/归档恢复全线失效。
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ossHeaders, parseOssObjectMeta } from '../src/main/core/drivers/oss'

describe('OSS 响应头提取（ali-oss 6.x 返回体结构）', () => {
  it('从 res.headers 读取（head/getStream/put 的真实结构）', () => {
    const h = ossHeaders({ res: { headers: { 'content-length': '12' } } })
    assert.equal(h['content-length'], '12')
  })

  it('兼容顶层 headers（早期/其他形态）', () => {
    const h = ossHeaders({ headers: { 'content-length': '34' } })
    assert.equal(h['content-length'], '34')
  })

  it('res.headers 优先于顶层 headers', () => {
    const h = ossHeaders({ headers: { a: 'top' }, res: { headers: { a: 'nested' } } })
    assert.equal(h.a, 'nested')
  })

  it('取不到时返回空对象而不是 undefined', () => {
    assert.deepEqual(ossHeaders(undefined), {})
    assert.deepEqual(ossHeaders(null), {})
    assert.deepEqual(ossHeaders({}), {})
    assert.deepEqual(ossHeaders({ res: {} }), {})
  })
})

describe('OSS ObjectMeta 解析', () => {
  it('解析常规对象的完整字段', () => {
    const meta = parseOssObjectMeta('a/b.png', {
      'content-length': '2048',
      'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT',
      'content-type': 'image/png',
      etag: '"5D41402ABC4B2A76B9719D911017C592"',
      'x-oss-hash-crc64ecma': '1234567890',
      'x-oss-storage-class': 'IA'
    })
    assert.equal(meta.key, 'a/b.png')
    assert.equal(meta.size, 2048)
    assert.equal(meta.lastModified, '2026-10-21T07:28:00.000Z')
    assert.equal(meta.mimeType, 'image/png')
    assert.equal(meta.etag, '5D41402ABC4B2A76B9719D911017C592')
    assert.equal(meta.contentHash, '1234567890')
    assert.equal(meta.storageClass, 'Infrequent')
    assert.equal(meta.restoreState, 'None')
  })

  it('归档对象还原中 → Restoring', () => {
    const meta = parseOssObjectMeta('a.zip', {
      'content-length': '1',
      'x-oss-storage-class': 'Archive',
      'x-oss-restore': 'ongoing-request="true"'
    })
    assert.equal(meta.restoreState, 'Restoring')
    assert.equal(meta.storageClass, 'Archive')
  })

  it('归档对象已还原 → Restored', () => {
    const meta = parseOssObjectMeta('a.zip', {
      'content-length': '1',
      'x-oss-storage-class': 'Archive',
      'x-oss-restore': 'ongoing-request="false", expiry-date="Sun, 23 Oct 2026 07:28:00 GMT"'
    })
    assert.equal(meta.restoreState, 'Restored')
  })

  it('缺失/非法响应头不抛异常（size 归零、时间为空串）', () => {
    const meta = parseOssObjectMeta('a.bin', {
      'last-modified': 'not-a-date'
    })
    assert.equal(meta.size, 0)
    assert.equal(meta.lastModified, '')
    assert.equal(meta.storageClass, 'Standard')
    assert.equal(meta.restoreState, 'None')
  })
})
