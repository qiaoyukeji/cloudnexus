// 驱动层公共工具：冲突命名与「对象不存在」判定（审计 P1-9 / P1-11 防回归）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conflictRenameKey, conflictCopyKey, isNotFoundError } from '../src/main/core/drivers/util'

test('冲突重命名：序号递增且基准名保持不变', () => {
  assert.equal(conflictRenameKey('a.txt', 1), 'a (1).txt')
  assert.equal(conflictRenameKey('a.txt', 2), 'a (2).txt')
  assert.equal(conflictRenameKey('a.txt', 3), 'a (3).txt')
})

test('冲突重命名：保留目录前缀', () => {
  assert.equal(conflictRenameKey('docs/sub/a.txt', 2), 'docs/sub/a (2).txt')
})

test('冲突重命名：无扩展名文件不误切', () => {
  assert.equal(conflictRenameKey('README', 1), 'README (1)')
})

test('冲突副本名不含多余小数点', () => {
  const k = conflictCopyKey('a.txt')
  assert.match(k, /^a\.conflict-\d{14}\.txt$/, `实际：${k}`)
  assert.ok(!k.includes('..'), `不应出现双点：${k}`)
})

test('仅「对象不存在」类错误才视为不存在', () => {
  assert.equal(isNotFoundError(new Error('NoSuchKey')), true)
  assert.equal(isNotFoundError(new Error('nosuchbucket')), true)
  assert.equal(isNotFoundError(new Error('HTTP 404 Not Found')), true)
})

test('鉴权 / 网络错误不得被当作「对象不存在」', () => {
  assert.equal(isNotFoundError(new Error('AccessDenied: 403 Forbidden')), false)
  assert.equal(isNotFoundError(new Error('socket hang up')), false)
  assert.equal(isNotFoundError(new Error('Request timed out')), false)
  assert.equal(isNotFoundError(new Error('Internal Server Error 500')), false)
})
