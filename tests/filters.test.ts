// 过滤规则单元测试（需求 6.5.6.1）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PathFilter } from '../src/main/core/sync/filters'

test('通配符 *.log 排除', () => {
  const f = new PathFilter({ include: [], exclude: ['*.log'] })
  assert.equal(f.match('logs/app.log'), false)
  assert.equal(f.match('readme.md'), true)
})

test('目录排除 .git/ 及其子内容，并可剪枝', () => {
  const f = new PathFilter({ include: [], exclude: ['.git/'] })
  assert.equal(f.match('.git/config'), false)
  assert.equal(f.match('.git/objects/ab/cd'), false)
  assert.equal(f.canEnterDir('.git'), false)
  assert.equal(f.canEnterDir('src'), true)
  assert.equal(f.match('src/gitignore-note'), true)
})

test('** 跨段通配', () => {
  const f = new PathFilter({ include: ['**/*.png'], exclude: [] })
  assert.equal(f.match('a/b/c.png'), true)
  assert.equal(f.match('a/b/c.jpg'), false)
})

test('? 单字符', () => {
  const f = new PathFilter({ include: ['file?.txt'], exclude: [] })
  assert.equal(f.match('file1.txt'), true)
  assert.equal(f.match('file12.txt'), false)
})

test('include 白名单生效', () => {
  const f = new PathFilter({ include: ['docs/**'], exclude: [] })
  assert.equal(f.match('docs/a.md'), true)
  assert.equal(f.match('images/a.png'), false)
})

test('node_modules/ 排除（默认预设场景）', () => {
  const f = new PathFilter({ include: [], exclude: ['node_modules/', 'Thumbs.db'] })
  assert.equal(f.match('node_modules/pkg/index.js'), false)
  assert.equal(f.match('Thumbs.db'), false)
})
