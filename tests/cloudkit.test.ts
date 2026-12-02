// cloudkit 中间层契约：分层边界防漂移
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  hasVendor,
  listVendors,
  registerVendor,
  createDriver,
  normalizeRemotePrefix,
  joinRemoteKey,
  isNotFoundError,
  type IStorageDriver
} from '../cloudkit/src/index'

test('内置四家驱动已注册到可插拔工厂', () => {
  for (const v of ['oss', 'cos', 'kodo', 'upyun']) {
    assert.ok(hasVendor(v), `${v} 未注册`)
  }
  assert.deepEqual(listVendors().sort(), ['cos', 'kodo', 'oss', 'upyun'])
})

test('运行时可注册新厂商，且 createDriver 按标识路由', () => {
  const fake: IStorageDriver = {
    caps: { batchDelete: false, archiveRestore: false, maxPresignTtl: 0, maxParts: 1, minPartSize: 1, supportsRangeDownload: false },
    listBuckets: async () => [],
    listObjects: async () => ({ items: [], prefixes: [] }),
    headObject: async () => ({ key: '', size: 0, lastModified: '', storageClass: 'Standard' }),
    getObjectStream: async () => { throw new Error('not implemented') },
    putObject: async () => { throw new Error('not implemented') },
    multipartUpload: async () => { throw new Error('not implemented') },
    copyObject: async () => {},
    createFolder: async () => {},
    deleteObject: async () => {},
    deleteObjects: async () => {},
    generateTemporaryUrl: async () => ''
  }
  registerVendor('__test_vendor__', () => fake)
  assert.strictEqual(createDriver({ vendor: '__test_vendor__' as never }), fake)
  assert.throws(() => createDriver({ vendor: '__missing__' as never }), /不支持的厂商/)
})

test('中间层不依赖 Electron / Vue / 应用路径别名', () => {
  const files = [
    'cloudkit/src/contracts.ts',
    'cloudkit/src/remotePath.ts',
    'cloudkit/src/util.ts',
    'cloudkit/src/listAll.ts',
    'cloudkit/src/registry.ts',
    'cloudkit/src/index.ts'
  ]
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    assert.ok(!/from ['"]electron['"]/.test(src), `${f} 依赖 electron`)
    assert.ok(!/from ['"]vue['"]/.test(src), `${f} 依赖 vue`)
    assert.ok(!/from ['"]@shared\//.test(src), `${f} 依赖应用别名 @shared`)
    assert.ok(!/from ['"]@main\//.test(src), `${f} 依赖应用别名 @main`)
  }
})

test('应用侧驱动文件是薄兼容层，实现不在应用内重复', () => {
  for (const f of [
    'src/main/core/drivers/oss.ts',
    'src/main/core/drivers/cos.ts',
    'src/main/core/drivers/kodo.ts',
    'src/main/core/drivers/upyun.ts',
    'src/main/core/drivers/util.ts',
    'src/main/core/drivers/listAll.ts'
  ]) {
    const src = readFileSync(f, 'utf8')
    assert.ok(src.includes('cloudkit/src'), `${f} 未指向 cloudkit`)
    assert.ok(src.split('\n').filter((l) => l.trim()).length <= 3, `${f} 不是薄兼容层`)
  }
})

test('路径契约与错误识别在中间层可用（跨厂商共性）', () => {
  assert.equal(normalizeRemotePrefix('docs'), 'docs/')
  assert.equal(joinRemoteKey('docs/', 'a.txt'), 'docs/a.txt')
  assert.equal(isNotFoundError({ code: 'NoSuchKey' }), true)
  assert.equal(isNotFoundError({ status: 403 }), false)
})
