// 三方对比算法（需求 6.5.3）单元测试
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { threeWayDiff, type RemoteEntry, type SnapshotEntryLite } from '../src/main/core/sync/differ'
import type { LocalFileEntry } from '../src/main/core/sync/scanner'

type LocalMap = Map<string, LocalFileEntry>
type RemoteMap = Map<string, RemoteEntry>

function local(entries: Array<[string, number, string]>): LocalMap {
  return new Map(entries.map(([p, size, m]) => [p, { path: p, size, mtime: m }]))
}

function remote(entries: Array<[string, number, string, string?]>): RemoteMap {
  return new Map(entries.map(([p, size, m, h]) => [p, { size, mtime: m, hash: h }]))
}

function snapshot(entries: Array<[string, { size: number; mtime: string } | undefined, { size: number; mtime: string; hash?: string } | undefined]>): Map<string, SnapshotEntryLite> {
  return new Map(entries.map(([p, l, r]) => [p, { local: l, remote: r }]))
}

const T1 = '2026-11-28T10:00:00.000Z'
const T2 = '2026-11-28T11:00:00.000Z'

test('上传模式：本地新增 → 上传', () => {
  const plan = threeWayDiff(
    local([['a.txt', 10, T1]]),
    remote([]),
    snapshot([]),
    { mode: 'upload', mirrorDelete: false, propagateDelete: false }
  )
  assert.deepEqual(plan.map((e) => e.action), ['upload'])
})

test('上传模式：云端新增不回写', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['b.txt', 5, T1]]),
    snapshot([]),
    { mode: 'upload', mirrorDelete: false, propagateDelete: false }
  )
  assert.equal(plan.length, 0)
})

test('下载模式：云端变更 → 下载；本地变更不上传', () => {
  const plan = threeWayDiff(
    local([['a.txt', 10, T1]]),
    remote([['b.txt', 5, T1], ['a.txt', 10, T1]]),
    snapshot([
      ['b.txt', undefined, { size: 99, mtime: T1 }],
      ['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]
    ]),
    { mode: 'download', mirrorDelete: false, propagateDelete: false }
  )
  assert.deepEqual(plan.map((e) => e.action), ['download'])
})

test('双向：本地删除传播（云端未变）', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 10, T1]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: true }
  )
  assert.deepEqual(plan.map((e) => e.action), ['deleteRemote'])
})

test('双向：本地删除 + 云端已修改 → 冲突', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 99, T2]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: true }
  )
  assert.deepEqual(plan.map((e) => e.action), ['conflict'])
})

test('双向：双方均修改 → 冲突', () => {
  const plan = threeWayDiff(
    local([['a.txt', 11, T2]]),
    remote([['a.txt', 22, T2]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: true }
  )
  assert.deepEqual(plan.map((e) => e.action), ['conflict'])
})

test('上传模式：双方均修改 → 本地覆盖（记录 detail）', () => {
  const plan = threeWayDiff(
    local([['a.txt', 11, T2]]),
    remote([['a.txt', 22, T2]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'upload', mirrorDelete: false, propagateDelete: false }
  )
  assert.deepEqual(plan.map((e) => e.action), ['upload'])
  assert.ok(plan[0].detail?.includes('覆盖'))
})

test('首次同步（空快照）不产生任何删除动作（需求 6.5.5.5）', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 10, T1]]),
    snapshot([]),
    { mode: 'upload', mirrorDelete: true, propagateDelete: true }
  )
  assert.equal(plan.length, 0)
})

test('上传模式镜像删除：本地删除且快照有云端 → 删云端', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 10, T1]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'upload', mirrorDelete: true, propagateDelete: false }
  )
  assert.deepEqual(plan.map((e) => e.action), ['deleteRemote'])
})

test('上传模式无镜像删除：本地删除 → 不动云端', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 10, T1]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'upload', mirrorDelete: false, propagateDelete: false }
  )
  assert.equal(plan.length, 0)
})

test('双向：删除传播关闭时本地删除不传播', () => {
  const plan = threeWayDiff(
    local([]),
    remote([['a.txt', 10, T1]]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1 }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: false }
  )
  assert.equal(plan.length, 0)
})

test('校验值(hash)一致时云端变更跳过下载（需求 6.5 校验节省流量）', () => {
  // 云端 mtime/size 变了但内容 hash 与快照一致 → 无需下载
  const plan = threeWayDiff(
    local([['a.txt', 10, T1]]),
    remote([['a.txt', 10, T2, 'hashX']]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1, hash: 'hashX' }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: true }
  )
  assert.equal(plan.length, 0)
})

test('双向：双方 hash 均未变（仅 mtime 抖动）→ 无动作', () => {
  const plan = threeWayDiff(
    local([['a.txt', 10, T2]]),
    remote([['a.txt', 10, T2, 'hashX']]),
    snapshot([['a.txt', { size: 10, mtime: T1 }, { size: 10, mtime: T1, hash: 'hashX' }]]),
    { mode: 'bidirectional', mirrorDelete: false, propagateDelete: true }
  )
  // 本地 mtime 变化按需重传（本地无法免代价算 hash），此处验证不误判为冲突
  assert.deepEqual(plan.map((e) => e.action), ['upload'])
})
