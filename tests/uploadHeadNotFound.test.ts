// 上传前 headObject 冲突探测：「对象不存在」必须被四家 SDK 正确识别（上线前功能测试发现的阻断缺陷）
// 缺陷：OSS 抛 'Object not exists'、Kodo 抛 'no such file or directory'，
//       旧 isNotFoundError 只认 'does not exist'/'404'，漏判 → 新文件上传被当成鉴权错误失败。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isNotFoundError } from '../src/main/core/drivers/util'

/** 模拟 SDK 错误：message + 可选结构化字段（各 SDK 挂在错误对象上，errText 只取 message） */
function sdkError(message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), extra)
}

test('OSS ali-oss：Object not exists + status 404 + code NoSuchKey → 视为不存在', () => {
  const e = sdkError('Object not exists', { status: 404, code: 'NoSuchKey', name: 'NoSuchKeyError' })
  assert.equal(isNotFoundError(e), true)
  // 即便结构化字段缺失（被上层包装吞掉），message 文本也应识别
  assert.equal(isNotFoundError(new Error('Object not exists')), true)
})

test('Kodo qiniu：no such file or directory → 视为不存在', () => {
  assert.equal(isNotFoundError(sdkError('七牛查询对象信息失败: no such file or directory')), true)
  assert.equal(isNotFoundError(new Error('ENOENT: no such file or directory')), true)
})

test('COS cos-sdk：code NoSuchKey（无 message 关键字）→ 视为不存在', () => {
  assert.equal(isNotFoundError(sdkError('请求失败', { code: 'NoSuchKey', statusCode: 404 })), true)
})

test('又拍云：HTTP 404 + code 40400001 → 视为不存在', () => {
  assert.equal(isNotFoundError(sdkError('又拍云列举失败: HTTP 404 {"code":40400001}')), true)
})

test('鉴权 / 服务端错误不得因状态码或非 404 措辞被误判', () => {
  assert.equal(isNotFoundError(sdkError('AccessDenied', { status: 403, code: 'AccessDenied' })), false)
  assert.equal(isNotFoundError(sdkError('Internal Server Error', { status: 500 })), false)
  assert.equal(isNotFoundError(new Error('AccessDenied: 403 Forbidden')), false)
  assert.equal(isNotFoundError(new Error('socket hang up')), false)
})

test('400/412 等业务错误不得被当作对象不存在（防止误判后无谓改名）', () => {
  assert.equal(isNotFoundError(sdkError('Pre condition failed', { status: 412, code: 'PreconditionFailed' })), false)
  assert.equal(isNotFoundError(sdkError('Bad Request', { status: 400 })), false)
})
