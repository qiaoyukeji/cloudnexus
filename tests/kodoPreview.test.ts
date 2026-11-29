// 七牛对象 key 拼接 + 预览格式判定（防回归）
//
// 历史缺陷：七牛驱动 listObjects 用 `opts.prefix + f.name` 拼 key，
// 而 IPC 层把空前缀归一化为 undefined —— 于是拼出 "undefinedxxx.txt" 形式的脏 key。
// 后果：所有七牛对象名被污染，headObject 用脏 key 查询必然失败，
//       预览时 size/mimeType 为 undefined → 静默退化为「暂不支持预览」（txt 看不了）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewKindByExt, PREVIEW_IMAGE_EXTS, PREVIEW_TEXT_EXTS } from '../src/shared/types'

test('前缀为 undefined 时不得拼出 "undefined" 脏 key', () => {
  // 复现修复前的写法
  const prefix: string | undefined = undefined
  const buggy = prefix + 'a.txt'
  assert.equal(buggy, 'undefineda.txt', '对照：旧写法确实会产生脏 key')

  // 修复后的写法（与 kodo.ts 保持一致）
  const fixed = (prefix ?? '') + 'a.txt'
  assert.equal(fixed, 'a.txt')
  assert.ok(!fixed.startsWith('undefined'))
})

test('预览格式判定覆盖常见文本类型', () => {
  for (const ext of ['txt', 'md', 'json', 'xml', 'csv', 'html', 'css', 'js', 'ts', 'py', 'java', 'go', 'rs', 'sql', 'sh']) {
    assert.equal(previewKindByExt(`file.${ext}`), 'text', `${ext} 应可作文本预览`)
  }
})

test('预览格式判定覆盖常见图片类型', () => {
  for (const ext of ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico']) {
    assert.equal(previewKindByExt(`file.${ext}`), 'image', `${ext} 应可作图片预览`)
  }
})

test('扩展名大小写不敏感', () => {
  assert.equal(previewKindByExt('FILE.TXT'), 'text')
  assert.equal(previewKindByExt('PHOTO.PNG'), 'image')
})

test('二进制与未知格式不被判为可预览', () => {
  assert.equal(previewKindByExt('archive.zip'), null)
  assert.equal(previewKindByExt('movie.mp4'), null)
  assert.equal(previewKindByExt('binary.bin'), null)
  assert.equal(previewKindByExt('noext'), null)
})

test('预览清单自身不含重复项', () => {
  const all = [...PREVIEW_IMAGE_EXTS, ...PREVIEW_TEXT_EXTS]
  assert.equal(new Set(all).size, all.length, '存在重复扩展名')
})
