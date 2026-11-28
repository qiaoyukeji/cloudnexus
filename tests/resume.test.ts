// 下载断点续传基准（审计 P0-7 防回归）
//
// 核心约定：已下载字节数只能以 .part 文件的实际大小为准。
// 历史实现把 checkpoint.bytes（节流后的上报值）与文件大小相加，
// 既让 Range 起点与 append 位置错位，也让完整性校验恒不成立。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planResume, writtenBytes } from '../src/main/core/transfer/resume'

test('.part 已有 k 字节 → Range 从 k 开始且用追加写', () => {
  const p = planResume(1024, 4096)
  assert.equal(p.usePart, true)
  assert.equal(p.rangeStart, 1024)
  assert.equal(p.append, true)
  assert.equal(p.stale, false)
})

test('没有 .part → 不续传，直接从头写', () => {
  const p = planResume(0, 4096)
  assert.equal(p.usePart, false)
  assert.equal(p.append, false)
  assert.equal(p.rangeStart, undefined)
})

test('.part 比远端对象还大 → 判为陈旧分片并重来', () => {
  const p = planResume(5000, 4096)
  assert.equal(p.stale, true)
  assert.equal(p.usePart, false)
})

test('远端大小未知时不做陈旧判断', () => {
  const p = planResume(2048, 0)
  assert.equal(p.stale, false)
  assert.equal(p.usePart, true)
  assert.equal(p.rangeStart, 2048)
})

test('落地字节数不与 checkpoint 重复累加', () => {
  // 历史写法是 done + fileSizeOf(part)，会凭空多出一份已下载字节
  assert.equal(writtenBytes(1024), 1024)
  assert.equal(writtenBytes(4096), 4096)
})
