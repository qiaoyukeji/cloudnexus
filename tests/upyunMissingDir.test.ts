// 又拍云「目录尚未创建」导致同步 40400001 的回归测试
//
// 背景：又拍云是**真实目录树**，目录必须显式创建；OSS/COS/Kodo 的前缀是虚拟的。
// 用户在同步任务里配置的 `test/` 若在又拍云上从未创建，列举会返回 404 40400001，
// 同步在列举阶段就失败（即使前缀已经带对了尾斜杠）。
// 修复包含三部分：
//   1. 列举时空目录（40400001）视为空结果，但桶根 404 仍必须抛出；
//   2. 报错带上请求路径，便于区分「目录未创建」与「桶名/凭证错误」；
//   3. 上传前自动逐级建目录（POST + folder=true），避免 PUT 落空。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UpyunDriver } from '../src/main/core/drivers/upyun'
import { UpyunRestClient } from '../src/main/core/drivers/upyun/rest'

interface Call {
  method: string
  path: string
  folder: string | null
}

/** mock 又拍云 REST：目录集合决定 HEAD/GET 结果，记录所有请求 */
function mockUpyun(
  options: { root404?: boolean; files?: Record<string, unknown[]>; existingDirs?: string[] } = {}
) {
  const calls: Call[] = []
  const dirs = new Set<string>(options.existingDirs ?? [])
  const original = globalThis.fetch

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    const p = u.pathname
    const method = init?.method || 'GET'
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({ method, path: p, folder: headers.folder ?? null })

    if (method === 'GET') {
      if (p === '/mybucket/' && options.root404) return json404()
      if (p.endsWith('/') && !dirs.has(p) && options.files?.[p] === undefined) return json404()
      return new Response(JSON.stringify({ files: options.files?.[p] ?? [] }), { status: 200 })
    }
    if (method === 'HEAD') {
      if (p.endsWith('/')) {
        return dirs.has(p)
          ? new Response(null, { status: 200, headers: { 'x-upyun-file-type': 'folder' } })
          : new Response(null, { status: 404 })
      }
      return new Response(null, {
        status: 200,
        headers: { 'x-upyun-file-type': 'file', 'x-upyun-file-size': '5', 'x-upyun-file-date': '1700000000' }
      })
    }
    if (method === 'POST') {
      dirs.add(p)
      return new Response(null, { status: 200 })
    }
    // PUT（上传文件）：模拟服务端把请求体读完，否则后台 ReadStream 会在
    // 测试结束后继续读临时文件，清理目录时抛 ENOENT。
    const body = init?.body as ReadableStream<Uint8Array> | undefined
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      while (!(await reader.read()).done) { /* drain */ }
    }
    return new Response(null, { status: 200 })
  }) as typeof globalThis.fetch

  return {
    calls,
    dirs,
    restore: () => {
      globalThis.fetch = original
    }
  }
}

function json404(): Response {
  return new Response(JSON.stringify({ msg: 'Not found', code: 40400001, id: 'test' }), { status: 404 })
}

const creds = { vendor: 'upyun' as const, operator: 'op', password: 'pw' }

test('目录尚未创建时列举被视为空目录，不再让同步整体失败', async () => {
  const m = mockUpyun()
  try {
    const driver = new UpyunDriver(creds)
    const page = await driver.listObjects('mybucket', { prefix: 'test/' })
    assert.deepEqual(page.items, [], '不存在的目录应返回空列表')
    assert.deepEqual(page.prefixes, [])
    assert.ok(m.calls.some((c) => c.method === 'GET' && c.path === '/mybucket/test/'), '应确实发过列举请求')
  } finally {
    m.restore()
  }
})

test('桶根 404 不能被吞掉（桶名或凭证错误必须暴露）', async () => {
  const m = mockUpyun({ root404: true })
  try {
    const driver = new UpyunDriver(creds)
    await assert.rejects(
      driver.listObjects('mybucket', {}),
      /40400001/,
      '桶根 404 应继续抛出，而不是伪装成空同步'
    )
  } finally {
    m.restore()
  }
})

test('列举 404 报错必须带上请求路径，便于定位是哪一层目录', async () => {
  const m = mockUpyun()
  try {
    const rest = new UpyunRestClient('op', 'pw')
    await assert.rejects(
      rest.listDir('mybucket', 'test/sub/'),
      (e: Error) => /40400001/.test(e.message) && /\/mybucket\/test\/sub\//.test(e.message),
      '错误信息中应包含完整请求路径'
    )
  } finally {
    m.restore()
  }
})

test('创建目录走官方 POST + folder=true，而不是 PUT 空文件', async () => {
  const m = mockUpyun()
  try {
    const rest = new UpyunRestClient('op', 'pw')
    await rest.createFolder('mybucket', 'test/sub/')
    const post = m.calls.find((c) => c.method === 'POST')
    assert.ok(post, '应发出 POST 请求')
    assert.equal(post?.path, '/mybucket/test/sub/', '目录路径应带尾斜杠')
    assert.equal(post?.folder, 'true', '必须带 folder=true 请求头')
  } finally {
    m.restore()
  }
})

test('上传前自动逐级建目录，且同一目录只建一次', async () => {
  const m = mockUpyun()
  const dir = mkdtempSync(join(tmpdir(), 'upyun-diag-'))
  const file = join(dir, 'a.txt')
  writeFileSync(file, 'hello')
  try {
    const driver = new UpyunDriver(creds)
    await driver.putObject('mybucket', 'test/sub/a.txt', file)
    await driver.putObject('mybucket', 'test/sub/b.txt', file)

    const posts = m.calls.filter((c) => c.method === 'POST').map((c) => c.path)
    assert.deepEqual(posts, ['/mybucket/test/', '/mybucket/test/sub/'], '两级目录各建一次，且第二次上传不重复建')

    assert.ok(m.calls.some((c) => c.method === 'PUT' && c.path === '/mybucket/test/sub/a.txt'), '文件应上传到正确落点')
  } finally {
    m.restore()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('目录本来就存在时只做 HEAD 确认，不会重复建目录', async () => {
  const m = mockUpyun({ existingDirs: ['/mybucket/test/'] })
  const dir = mkdtempSync(join(tmpdir(), 'upyun-diag-'))
  const file = join(dir, 'a.txt')
  writeFileSync(file, 'hello')
  try {
    const driver = new UpyunDriver(creds)
    await driver.putObject('mybucket', 'test/a.txt', file)
    assert.equal(m.calls.filter((c) => c.method === 'POST').length, 0, '目录已存在不应发创建请求')
    assert.ok(m.calls.some((c) => c.method === 'HEAD' && c.path === '/mybucket/test/'), '应发 HEAD 确认')
  } finally {
    m.restore()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('递归列举遇到不存在的子目录时跳过该支，不影响其它文件', async () => {
  const m = mockUpyun({
    files: {
      '/mybucket/test/': [{ type: 'folder', length: 0, name: 'gone', last_modified: 1700000000 }],
      '/mybucket/test/gone/': undefined // 走 404 分支
    }
  })
  try {
    const driver = new UpyunDriver(creds)
    const page = await driver.listObjects('mybucket', { prefix: 'test/' })
    assert.deepEqual(page.items, [], '不存在的子目录不应产生对象，也不应抛错')
  } finally {
    m.restore()
  }
})
