// 上传 Content-Type 防回归：同步 / 手动上传必须传 mimeType，
// 否则各家 SDK 回落 application/octet-stream（又拍云 REST 写死兜底）。
// 起因：用户反馈同步过去的文件类型全是 application/octet-stream。
// 读取侧早有 mimeFromExt 兜底（ipc.ts），但上传侧两个调用点都没传，
// 造成「本地预览正常、云端类型全错」。这里锁定两侧调用与推断工具。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mimeFromExt } from '../src/main/core/drivers/util'

const syncSrc = readFileSync('src/main/core/sync/syncEngine.ts', 'utf8')
const uploadSrc = readFileSync('src/main/core/transfer/uploadManager.ts', 'utf8')

test('mimeFromExt 按扩展名推断常见类型（大小写不敏感、带目录前缀）', () => {
  assert.equal(mimeFromExt('docs/photo.JPG'), 'image/jpeg')
  assert.equal(mimeFromExt('a.png'), 'image/png')
  assert.equal(mimeFromExt('notes/readme.md'), 'text/markdown')
  assert.equal(mimeFromExt('data.json'), 'application/json')
  assert.equal(mimeFromExt('index.html'), 'text/html')
  assert.equal(mimeFromExt('app.pdf'), 'application/pdf')
  assert.equal(mimeFromExt('no-extension'), undefined)
})

test('同步引擎：单文件上传必须传 mimeType', () => {
  // putObject(bucket, key, localPath, { mimeType })
  assert.match(
    syncSrc,
    /putObject\(bucket, key, localPath, \{ mimeType \}\)/,
    '同步上传必须把推断出的 mimeType 传给驱动'
  )
})

test('同步引擎：分片上传必须传 mimeType', () => {
  const start = syncSrc.indexOf('driver.multipartUpload(bucket, key, localPath')
  assert.ok(start >= 0, '同步引擎必须调用 multipartUpload')
  const call = syncSrc.slice(start, syncSrc.indexOf('})', start) + 2)
  assert.match(call, /mimeType/, '大文件分片上传也必须带 mimeType')
})

test('手动上传管理器：单文件与分片上传都必须传 mimeType', () => {
  // 从 mimeType 定义处截取到上传分支结束，断言两条路径都引用了它
  const def = uploadSrc.indexOf('const mimeType = mimeFromExt(key)')
  assert.ok(def >= 0, '上传管理器必须用 mimeFromExt 推断类型')
  const region = uploadSrc.slice(def, uploadSrc.indexOf('clearCheckpoint', def))
  assert.match(region, /multipartUpload\(/, '必须包含分片分支')
  assert.match(region, /putObject\(/, '必须包含单文件分支')
  const mimeMentions = (region.match(/mimeType/g) ?? []).length
  assert.ok(
    mimeMentions >= 3,
    `mimeType 应在定义 + 两条上传调用中共出现至少 3 次，实际 ${mimeMentions}`
  )
})

test('两个调用文件都从 drivers/util 导入了 mimeFromExt', () => {
  for (const [name, src] of [['syncEngine', syncSrc], ['uploadManager', uploadSrc]] as const) {
    assert.match(
      src,
      /import \{[^}]*mimeFromExt[^}]*\} from '\.\.\/drivers\/util'/,
      `${name} 必须从 drivers/util 导入 mimeFromExt`
    )
  }
})
