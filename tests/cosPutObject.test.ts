// 腾讯云 COS 单文件上传「missing param Body」（防回归）
//
// 现象：同步与文件浏览器上传在腾讯云上报
//   {"code":"Error","message":"missing param Body","error":{"code":"Error","message":"missing param Body"}}
//   而同样流程在阿里云（OSS）、七牛（Kodo）完全正常。
//
// 根因：各家 SDK 取本地文件的方式不同 ——
//   · OSS：client.put(key, localPath)，SDK 自己读文件 → 不需要 Body；
//   · Kodo：putFileWithHash(bucket, key, localPath)，SDK 自己读文件 → 不需要 Body；
//   · COS：putObject 的请求体**只认 Body**，传 FilePath 会被静默忽略；
//          SDK 的 util.getFileSize() 对「除 sliceUploadFile 外的所有接口」
//          强制要求 params.Body，缺失即在发起请求前回调
//          Error('missing param Body') —— 请求根本没发出去。
//   而 FilePath 只有 sliceUploadFile（分片上传）支持。
//
// 触发条件：上传限速为 0（默认不限速）→ getLimiter() 返回 null → 旧实现走
//   `params.FilePath = localPath` 分支 → 必现报错。
//   于是表现为「小文件全挂、大文件（走分片上传）正常」的诡异现象。
//
// 这里把两件事钉死：
//   ① 真实 SDK 的硬约束（只给 FilePath 必报错）—— 证明根因、防止有人改回 FilePath；
//   ② 驱动层传给 SDK 的参数必须带 Body 与 ContentLength（注入替身 SDK 断言）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import type { Throttle } from '../src/shared/types'

const BUCKET = 'mybucket-1250000000'
const REGION = 'ap-guangzhou'

function makeTempFile(content = 'hello world\n'): string {
  const dir = mkdtempSync(join(tmpdir(), 'cos-put-'))
  const file = join(dir, 'a.txt')
  writeFileSync(file, content, 'utf-8')
  return file
}

/** 替身 SDK：严格复刻真实 SDK 的 getFileSize 契约（非 sliceUploadFile 必须有 Body） */
function makeFakeSdk(record: { putObject?: Record<string, unknown>; sliceUploadFile?: Record<string, unknown> }) {
  return {
    putObject(params: Record<string, unknown>, cb: (err: unknown, data?: unknown) => void): void {
      record.putObject = params
      if (params.Body === undefined) {
        // 与 cos-nodejs-sdk-v5/util.js getFileSize() 完全一致的行为
        cb(new Error('missing param Body'))
        return
      }
      cb(null, {})
    },
    headObject(_params: Record<string, unknown>, cb: (err: unknown, data?: unknown) => void): void {
      cb(null, { headers: { 'content-length': '12', 'last-modified': 'Mon, 01 Dec 2026 10:00:00 GMT' } })
    },
    sliceUploadFile(params: Record<string, unknown>, cb: (err: unknown, data?: unknown) => void): void {
      record.sliceUploadFile = params
      cb(null, {})
    }
  }
}

test('真实 SDK 契约：putObject 只给 FilePath 必然报 missing param Body', async () => {
  // 这条测试锁定的是 **SDK 的硬约束**（不是我们的实现），作用是：
  //   ① 证明根因；② 防止后人看到「FilePath 能传文件」就想当然改回 FilePath。
  // 注意 bucket 名必须符合 SDK 的格式校验（含 -APPID 后缀），否则会先撞上格式错误。
  const { default: COS } = await import('cos-nodejs-sdk-v5')
  const cos = new COS({ SecretId: 'fake', SecretKey: 'fake' })
  const file = makeTempFile()

  const err = await new Promise<Error | null>((resolve) => {
    cos.putObject(
      { Bucket: BUCKET, Region: REGION, Key: 'a.txt', FilePath: file },
      (e: unknown) => resolve(e as Error | null)
    )
  })

  assert.ok(err, '只给 FilePath 时真实 SDK 应当报错')
  assert.match(err.message, /missing param Body/, `错误信息应为 missing param Body，实际：${err.message}`)
})

test('COS 驱动：不限速时也必须传 Body 与 ContentLength（同步/浏览器上传都走这里）', async () => {
  const { CosDriver } = await import('../src/main/core/drivers/cos')
  const record: { putObject?: Record<string, unknown> } = {}
  const file = makeTempFile()
  const size = statSync(file).size

  // ⚠️ 不传 throttle = 不限速 = 旧实现走 FilePath 分支 = 必现 missing param Body
  const driver = new CosDriver(
    { vendor: 'cos', secretId: 'fake', secretKey: 'fake', region: REGION },
    () => makeFakeSdk(record)
  )

  const meta = await driver.putObject(BUCKET, 'docs/a.txt', file)

  const params = record.putObject
  assert.ok(params, '驱动应调用 SDK 的 putObject')
  assert.notEqual(params.Body, undefined, 'putObject 必须带 Body（SDK 只认 Body，不认 FilePath）')
  assert.equal(params.ContentLength, size, '必须显式给 Content-Length，否则退化为 chunked 传输')
  assert.equal(params.FilePath, undefined, 'putObject 不得依赖 FilePath（SDK 会静默忽略）')
  assert.equal(typeof (params.Body as { pipe?: unknown }).pipe, 'function', 'Body 应为可读流')
  assert.equal(meta.key, 'docs/a.txt')
})

test('COS 驱动：限速上传时 Body 仍是流，且长度不丢', async () => {
  const { CosDriver } = await import('../src/main/core/drivers/cos')
  const record: { putObject?: Record<string, unknown> } = {}
  const file = makeTempFile('0123456789')
  const size = statSync(file).size

  const throttle: Throttle = {
    wrapStream: () => new Transform({ transform(chunk, _enc, cb) { cb(null, chunk) } })
  }

  const driver = new CosDriver(
    { vendor: 'cos', secretId: 'fake', secretKey: 'fake', region: REGION },
    () => makeFakeSdk(record)
  )

  await driver.putObject(BUCKET, 'a.txt', file, { throttle })

  const params = record.putObject
  assert.ok(params, '驱动应调用 SDK 的 putObject')
  assert.notEqual(params.Body, undefined, '限速后仍必须带 Body')
  assert.equal(params.ContentLength, size, '限速后长度不能丢')
  assert.equal(typeof (params.Body as { pipe?: unknown }).pipe, 'function', '限速后 Body 仍是流')
})

test('COS 分片上传仍走 sliceUploadFile + FilePath（与 putObject 的契约不同，不可混用）', async () => {
  const { CosDriver } = await import('../src/main/core/drivers/cos')
  const record: { putObject?: Record<string, unknown>; sliceUploadFile?: Record<string, unknown> } = {}
  const file = makeTempFile()

  const driver = new CosDriver(
    { vendor: 'cos', secretId: 'fake', secretKey: 'fake', region: REGION },
    () => makeFakeSdk(record)
  )

  await driver.multipartUpload(BUCKET, 'big.bin', file, { partSize: 8 * 1024 * 1024 })

  const params = record.sliceUploadFile
  assert.ok(params, '应调用 sliceUploadFile')
  // sliceUploadFile 认 FilePath（getFileSize 的 api==='sliceUploadFile' 分支），
  // 这条路径原本就是对的，修复时不要连它一起改掉。
  assert.equal(params.FilePath, file, '分片上传应继续用 FilePath')
  assert.equal(params.Body, undefined, '分片上传不需要 Body')
})
