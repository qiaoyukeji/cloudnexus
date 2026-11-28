// 全量列举的分页游标透传（审计 P0-4 防回归）
//
// 历史缺陷：同步引擎 / 导出清单 / 深度搜索 / 整目录下载都手写分页循环，
// 却只读 page.nextToken 而不把它作为 continuationToken 回传给驱动，
// 导致桶内对象超过一页时永远只拿到第一页 → 无限循环 + 无限打厂商 API。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listAllObjects } from '../src/main/core/drivers/listAll'
import type { IStorageDriver, ObjectMeta } from '../src/shared/types'

interface MockDriver {
  driver: IStorageDriver
  /** 每次请求收到的 continuationToken */
  calls: Array<string | undefined>
}

function makePagedDriver(total: number, pageSize = 1000): MockDriver {
  const calls: Array<string | undefined> = []
  const driver = {
    async listObjects(
      _bucket: string,
      opts: { prefix?: string; maxKeys?: number; continuationToken?: string }
    ): Promise<{ items: ObjectMeta[]; prefixes: string[]; nextToken?: string }> {
      calls.push(opts.continuationToken)
      const size = opts.maxKeys ?? pageSize
      const start = opts.continuationToken ? Number(opts.continuationToken) : 0
      const end = Math.min(start + size, total)
      const items: ObjectMeta[] = []
      for (let i = start; i < end; i++) {
        items.push({ key: `obj-${i}.txt`, size: 1, lastModified: '', storageClass: 'Standard' })
      }
      return { items, prefixes: [], nextToken: end < total ? String(end) : undefined }
    }
  } as unknown as IStorageDriver
  return { driver, calls }
}

test('超过一页的对象会带上上一页的游标继续请求', async () => {
  const { driver, calls } = makePagedDriver(2500)
  const res = await listAllObjects(driver, 'bkt')
  assert.equal(res.items.length, 2500)
  assert.equal(res.pages, 3)
  // 关键断言：第 2、3 次请求必须回传游标
  assert.deepEqual(calls, [undefined, '1000', '2000'])
})

test('对象数不足一页时只请求一次', async () => {
  const { driver, calls } = makePagedDriver(12)
  const res = await listAllObjects(driver, 'bkt')
  assert.equal(res.items.length, 12)
  assert.equal(res.pages, 1)
  assert.deepEqual(calls, [undefined])
})

test('驱动返回不前进的游标时停止（防无限打 API）', async () => {
  let n = 0
  const driver = {
    async listObjects(): Promise<{ items: ObjectMeta[]; prefixes: string[]; nextToken?: string }> {
      n++
      return {
        items: [{ key: `a-${n}.txt`, size: 1, lastModified: '', storageClass: 'Standard' }],
        prefixes: [],
        nextToken: 'same-token'
      }
    }
  } as unknown as IStorageDriver
  const res = await listAllObjects(driver, 'bkt')
  assert.equal(res.truncated, true)
  assert.ok(n <= 3, `请求次数应受限，实际 ${n}`)
})

test('达到 maxItems 上限时截断', async () => {
  const { driver } = makePagedDriver(10000)
  const res = await listAllObjects(driver, 'bkt', { maxItems: 1500 })
  assert.equal(res.truncated, true)
  assert.ok(res.items.length <= 2000)
})

test('前缀被透传给驱动', async () => {
  const seen: Array<string | undefined> = []
  const driver = {
    async listObjects(_b: string, opts: { prefix?: string }): Promise<{ items: ObjectMeta[]; prefixes: string[] }> {
      seen.push(opts.prefix)
      return { items: [], prefixes: [] }
    }
  } as unknown as IStorageDriver
  await listAllObjects(driver, 'bkt', { prefix: 'docs/' })
  assert.deepEqual(seen, ['docs/'])
})
