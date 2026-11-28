// 七牛时间戳量纲（审计 P0-2 防回归）
//
// 七牛 API 的 putTime 单位是 100 纳秒。历史实现写成 putTime / 10000（毫秒）
// 却又按秒使用，时间戳被放大 1000 倍 → 同步时云端恒被判为「较新」，每个文件都判冲突。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { putTimeToIso, putTimeToSeconds } from '../src/main/core/drivers/kodo/time'

test('官方示例：13603956734587420 ↔ 2013-02-09 15:41:13（UTC+8）', () => {
  const putTime = 13603956734587420
  assert.ok(Math.abs(putTimeToSeconds(putTime) - 1360395673.45874) < 1e-5)
  assert.equal(putTimeToIso(putTime), '2013-02-09T07:41:13.458Z')
})

test('当前时间的 putTime 换算后与真实时间一致（无 1000 倍偏差）', () => {
  const nowSec = Math.floor(Date.now() / 1000)
  const putTime = nowSec * 1e7
  const d = new Date(putTimeToSeconds(putTime) * 1000)
  assert.ok(Math.abs(d.getTime() - Date.now()) < 5000, `偏差过大：${d.toISOString()}`)
})

test('量纲错误的历史写法会偏差 1000 倍（对照验证）', () => {
  const nowSec = Math.floor(Date.now() / 1000)
  const putTime = nowSec * 1e7
  const wrong = new Date((putTime / 10000) * 1000)
  const right = new Date(putTimeToSeconds(putTime) * 1000)
  assert.ok(wrong.getTime() > 1e15, '历史写法应产生远超合理范围的时间戳')
  assert.ok(Math.abs(wrong.getTime() - right.getTime()) > 1e14)
})
