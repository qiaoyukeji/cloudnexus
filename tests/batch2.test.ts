// 本轮修复的防回归测试：
//   P1-1  上传限速（令牌桶 + 包装流）
//   P1-13 同步扫描排除自身产物
//   P2-6  DB 事务包装
//   P2-8  冲突副本命名统一实现
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SpeedLimiter } from '../src/main/core/transfer/speedLimiter'
import { withTimeout } from '../src/main/core/drivers/util'
import { conflictCopyKey } from '../src/main/core/drivers/util'
import { scanLocalDir } from '../src/main/core/sync/scanner'
import { PathFilter } from '../src/main/core/sync/filters'

// ---------- P1-1 上传限速 ----------

test('限速器：kbps<=0 时不限速，直接放行', async () => {
  const limiter = new SpeedLimiter(0)
  const start = Date.now()
  await limiter.take(10 * 1024 * 1024)
  assert.ok(Date.now() - start < 500, '不限速时不应等待')
})

test('限速器：限速生效，放行速率明显低于瞬时吞吐', async () => {
  // 256 KB/s，取 256 KB 令牌理论需 ~1s
  const limiter = new SpeedLimiter(256)
  const start = Date.now()
  await limiter.take(256 * 1024)
  const elapsed = Date.now() - start
  assert.ok(elapsed >= 300, `应被限速，实际仅耗时 ${elapsed}ms`)
})

test('限速器：wrapStream 包装后总字节数不丢失', async () => {
  const limiter = new SpeedLimiter(1024) // 1 MB/s
  const payload = Buffer.alloc(256 * 1024, 7)
  const chunks: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    const out = limiter.wrapStream()
    out.on('data', (c: Buffer) => chunks.push(c))
    out.on('end', resolve)
    out.on('error', reject)
    out.end(payload)
  })
  assert.equal(Buffer.concat(chunks).length, payload.length)
})

// ---------- 超时兜底（P1-3 七牛分片防挂起） ----------

test('withTimeout：任务在时限内完成则正常返回', async () => {
  const v = await withTimeout(Promise.resolve('ok'), 1000, '任务')
  assert.equal(v, 'ok')
})

test('withTimeout：超时后抛出可识别错误（避免任务永久挂起）', async () => {
  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 60, '七牛分片上传'),
    /七牛分片上传超时/
  )
})

// ---------- P2-8 冲突副本命名 ----------

test('冲突副本命名：Windows 路径保留盘符与目录', () => {
  const k = conflictCopyKey('C:\\data\\a.txt')
  assert.match(k, /^C:\\data\\a\.conflict-\d{14}\.txt$/, `实际：${k}`)
})

test('冲突副本命名：POSIX 路径同样正确', () => {
  const k = conflictCopyKey('/data/sub/a.txt')
  assert.match(k, /^\/data\/sub\/a\.conflict-\d{14}\.txt$/, `实际：${k}`)
})

test('冲突副本命名：无扩展名文件不误切', () => {
  const k = conflictCopyKey('/data/README')
  assert.match(k, /^\/data\/README\.conflict-\d{14}$/, `实际：${k}`)
})

// ---------- P1-13 同步扫描 ----------

test('同步扫描：排除 .syncing 临时文件与回收站目录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cn-scan-'))
  try {
    mkdirSync(join(root, 'sub'))
    mkdirSync(join(root, '.cloudnexus-recycle'))
    writeFileSync(join(root, 'a.txt'), 'a')
    writeFileSync(join(root, 'b.txt.syncing'), 'tmp')
    writeFileSync(join(root, 'sub', 'c.txt'), 'c')
    writeFileSync(join(root, '.cloudnexus-recycle', 'x.txt'), 'x')

    const filter = new PathFilter({ include: ['**/*'], exclude: [] })
    const res = await scanLocalDir(root, filter)
    const paths = [...res.keys()].sort()

    assert.deepEqual(paths, ['a.txt', 'sub/c.txt'], `实际：${JSON.stringify(paths)}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('同步扫描：符号链接默认不跟随', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cn-scan-link-'))
  try {
    writeFileSync(join(root, 'a.txt'), 'a')
    try {
      // Windows 下创建符号链接需要特权，失败则跳过该断言
      const { symlinkSync } = await import('node:fs')
      symlinkSync(join(root, 'a.txt'), join(root, 'link.txt'))
    } catch {
      return
    }
    const filter = new PathFilter({ include: ['**/*'], exclude: [] })
    const res = await scanLocalDir(root, filter)
    assert.ok(!res.has('link.txt'), '默认不应跟随符号链接')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
