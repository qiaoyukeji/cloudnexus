// 目录删除回归测试
//
// 起因：文件列表禁止勾选目录（:selectable="!isDir"），用户无法删除目录。
// 但只放开勾选并不够——目录 key 带 UI 的 dir: 前缀，且四家语义不同：
//   · OSS/COS/Kodo：虚拟前缀，删掉前缀下全部对象即可；
//   · 又拍云 REST：目录是实体且「只允许删除空目录」，必须先删文件、再自底向上删子目录。
// 这里锁定通用工具的边界保护、又拍云的删除顺序、以及 IPC/UI 的分流链路。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deletePrefixRecursive, type IStorageDriver } from '../cloudkit/src/index'
import { UpyunDriver } from '../src/main/core/drivers/upyun'

const END_ITER = 'g2gCZAAEbmV4dGQAA2VvZg'

function makeFakeDriver(opts: {
  keys?: string[]
  nextToken?: string
} = {}) {
  const calls: Array<{ op: string; prefix?: string; keys?: string[] }> = []
  const keys = opts.keys ?? []
  const fake = {
    caps: { batchDelete: true, archiveRestore: false, maxPresignTtl: 0, maxParts: 1, minPartSize: 1, supportsRangeDownload: false },
    listObjects: async (_bucket: string, o: { prefix?: string; continuationToken?: string }) => {
      calls.push({ op: 'list', prefix: o.prefix })
      return {
        items: keys.map((key) => ({ key, size: 0, lastModified: '', storageClass: 'Standard' as const })),
        prefixes: [],
        // 同一游标反复返回 → listAllObjects 会判定游标不前进并标记 truncated
        nextToken: opts.nextToken
      }
    },
    deleteObjects: async (_bucket: string, ks: string[]) => { calls.push({ op: 'delete', keys: ks }) },
    deleteDirectory: async () => 0
  }
  return { fake: fake as unknown as IStorageDriver, calls }
}

test('通用目录删除：拒绝桶根，避免一次误点清空整桶', async () => {
  const { fake, calls } = makeFakeDriver({ keys: ['a.txt', 'b.txt'] })
  await assert.rejects(deletePrefixRecursive(fake, 'bucket', ''), /拒绝删除桶根目录/)
  await assert.rejects(deletePrefixRecursive(fake, 'bucket', '/'), /拒绝删除桶根目录/)
  assert.equal(calls.length, 0, '桶根保护必须在任何列举/删除之前生效')
})

test('通用目录删除：前缀归一化后列举，再按批删除', async () => {
  const { fake, calls } = makeFakeDriver({ keys: ['docs/a.txt', 'docs/sub/b.txt'] })
  const n = await deletePrefixRecursive(fake, 'bucket', 'docs')
  assert.equal(n, 2)
  assert.deepEqual(calls[0], { op: 'list', prefix: 'docs/' }, '目录前缀必须以 / 结尾')
  assert.deepEqual(calls[1], { op: 'delete', keys: ['docs/a.txt', 'docs/sub/b.txt'] })
})

test('通用目录删除：列举被截断时放弃删除，杜绝删一半', async () => {
  const { fake, calls } = makeFakeDriver({ keys: ['a.txt'], nextToken: 'same-token' })
  await assert.rejects(
    deletePrefixRecursive(fake, 'bucket', 'docs/'),
    /上限|部分删除/
  )
  assert.ok(!calls.some((c) => c.op === 'delete'), '截断后不得发出任何删除')
})

// ---------- 又拍云 REST：目录是实体，顺序是硬约束 ----------

function mockUpyunTree(tree: Record<string, Array<{ name: string; type: string; length?: number }>>) {
  const calls: Array<{ method: string; path: string }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    const path = decodeURIComponent(u.pathname)
    const method = init?.method || 'GET'
    calls.push({ method, path })
    if (method === 'GET') {
      return new Response(JSON.stringify({ files: tree[path] ?? [] }), {
        status: 200,
        headers: { 'x-list-iter': END_ITER }
      })
    }
    if (method === 'DELETE') return new Response(null, { status: 200 })
    return new Response(null, { status: 405 })
  }) as typeof globalThis.fetch
  return { calls, restore: () => { globalThis.fetch = original } }
}

test('又拍云 REST 删除目录：先删文件，再自底向上删空目录实体', async () => {
  const m = mockUpyunTree({
    '/b/docs/': [
      { name: 'a.txt', type: 'text/plain', length: 1 },
      { name: 'sub', type: 'folder' }
    ],
    '/b/docs/sub/': [
      { name: 'b.txt', type: 'text/plain', length: 1 },
      { name: 'deep', type: 'folder' }
    ],
    '/b/docs/sub/deep/': [{ name: 'c.txt', type: 'text/plain', length: 1 }]
  })
  try {
    const driver = new UpyunDriver({ vendor: 'upyun', operator: 'op', password: 'pw' })
    const deleted = await driver.deleteDirectory('b', 'docs')
    const deletes = m.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)

    assert.equal(deleted, 6, '3 个文件 + 3 个目录实体')
    assert.deepEqual([...deletes].sort(), [
      '/b/docs/', '/b/docs/a.txt', '/b/docs/sub/',
      '/b/docs/sub/b.txt', '/b/docs/sub/deep/', '/b/docs/sub/deep/c.txt'
    ].sort())

    const fileDeletes = deletes.filter((p) => !p.endsWith('/'))
    const dirDeletes = deletes.filter((p) => p.endsWith('/'))
    assert.equal(fileDeletes.length, 3)
    assert.equal(dirDeletes.length, 3)
    // 父目录必须最后删：官方只允许删除空目录
    const last = deletes[deletes.length - 1]
    assert.equal(last, '/b/docs/', '父目录必须最后删除')
    assert.ok(
      deletes.indexOf('/b/docs/sub/') < deletes.indexOf('/b/docs/'),
      '子目录必须先于父目录删除'
    )
    assert.ok(
      fileDeletes.every((f) => deletes.indexOf(f) < deletes.indexOf('/b/docs/sub/')),
      '所有文件必须在目录实体之前删除'
    )
  } finally {
    m.restore()
  }
})

test('又拍云 REST 删除目录：拒绝桶根', async () => {
  const m = mockUpyunTree({})
  try {
    const driver = new UpyunDriver({ vendor: 'upyun', operator: 'op', password: 'pw' })
    await assert.rejects(driver.deleteDirectory('b', ''), /拒绝删除桶根目录/)
    assert.equal(m.calls.length, 0)
  } finally {
    m.restore()
  }
})

// ---------- 链路防漂移 ----------

test('IPC 按 / 结尾分流目录删除，并避免目录与其下文件重复删除', () => {
  const src = readFileSync('src/main/ipc.ts', 'utf8')
  assert.match(src, /k\.endsWith\('\/'\)/, '必须按尾斜杠识别目录')
  assert.match(src, /deleteDirectory\(p\.bucket, k\)/, '目录必须走 deleteDirectory')
  assert.match(src, /dirKeys\.some\(\(dir\) => k\.startsWith\(dir\)\)/, '目录与其下文件必须去重')
})

test('文件列表放开目录勾选，且传给后端前去掉 dir: 前缀', () => {
  const src = readFileSync('src/renderer/src/views/FilesView.vue', 'utf8')
  assert.ok(
    !/type="selection"[^>]*selectable/.test(src),
    'selection 列不得再排除目录'
  )
  assert.match(src, /filter\(\(r\) => r\.isDir\)\.map\(\(r\) => r\.key\.replace\(\/\^dir:\/, ''\)\)/,
    '目录 key 必须先去掉 UI 的 dir: 前缀')
})
