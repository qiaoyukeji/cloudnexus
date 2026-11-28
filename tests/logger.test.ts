// 日志脱敏（审计 P1-15 防回归）
// 日志文件会长期留在磁盘上，凭据一旦写进去等于明文落盘，必须在写入前抹掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redact } from '../src/main/core/logging/logger'

test('抹掉 accessKeySecret / password / token', () => {
  const out = redact('accessKeySecret=abcdef123456 password: mypass123 token=abcdefghij')
  assert.ok(!out.includes('abcdef123456'), out)
  assert.ok(!out.includes('mypass123'), out)
  assert.ok(!out.includes('abcdefghij'), out)
})

test('抹掉阿里云 / 腾讯云 AK 形态', () => {
  const out = redact('AK=LTAI5tAbCdEfGhIjKlMnOp and AKIDz8kr8J2nQxRt4yUiOp')
  assert.ok(!out.includes('LTAI5tAbCdEfGhIjKlMnOp'), out)
  assert.ok(!out.includes('AKIDz8kr8J2nQxRt4yUiOp'), out)
})

test('抹掉又拍云 Authorization 签名', () => {
  const out = redact('UpYun qiaoyunsheng:03db45e2904663c5c9305a9c6ed62af3')
  assert.ok(!out.includes('03db45e2904663c5c9305a9c6ed62af3'), out)
})

test('抹掉 URL 中的 token 查询参数', () => {
  const out = redact('https://cdn.example.com/a.jpg?token=ak:abcdefghijklmnop')
  assert.ok(!out.includes('ak:abcdefghijklmnop'), out)
})

test('非敏感内容保持原样', () => {
  const msg = '上传失败：docs/a.txt，远端返回 404'
  assert.equal(redact(msg), msg)
})
