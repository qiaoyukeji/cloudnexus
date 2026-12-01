// 云端前缀（prefix / 目录）归一化契约（防回归）
//
// 背景：各厂商对「目录前缀」语义不一致 ——
//   · OSS / COS：字符串前缀语义，"docs" 与 "docs/" 都行；
//   · 又拍云 REST：靠路径是否以 / 结尾区分目录与文件，
//     GET /bucket/docs → 视为文件 → HTTP 404（40400001 file or directory not found）。
// 用户手填「云端前缀目录」时容易漏掉尾部斜杠，会引发三个症状：
//   1. 又拍云列举 404 → 同步失败；
//   2. rel 路径错位：slice(prefix.length) 把分隔符切掉 → "/2024/a.txt"；
//   3. 上传落点错位：prefix + path → "docs2024/a.txt"。
// 这里把统一约定锁死：目录型 prefix 一律以 / 结尾，桶根为空串。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isUnderPrefix,
  joinRemoteKey,
  normalizeRemotePrefix,
  stripPrefix
} from '../src/shared/remotePath'

test('normalizeRemotePrefix 统一目录语义：桶根为空串，目录以 / 结尾', () => {
  // 桶根
  assert.equal(normalizeRemotePrefix(''), '', '空串应为桶根')
  assert.equal(normalizeRemotePrefix(undefined), '', 'undefined 应为桶根')
  assert.equal(normalizeRemotePrefix(null), '', 'null 应为桶根')
  assert.equal(normalizeRemotePrefix('/'), '', '仅斜杠应视为桶根')

  // 缺尾斜杠 → 补上（这正是 404 的根因）
  assert.equal(normalizeRemotePrefix('docs'), 'docs/', '"docs" 应补尾斜杠')
  assert.equal(normalizeRemotePrefix('docs/2024'), 'docs/2024/', '多级目录也应补尾斜杠')

  // 已有尾斜杠 → 幂等
  assert.equal(normalizeRemotePrefix('docs/'), 'docs/', '已有尾斜杠应保持不变')
  assert.equal(normalizeRemotePrefix('docs//'), 'docs/', '重复尾斜杠应收敛为一个')

  // 去首斜杠
  assert.equal(normalizeRemotePrefix('/docs'), 'docs/', '应去首斜杠并补尾斜杠')
  assert.equal(normalizeRemotePrefix('/docs/'), 'docs/', '应去首斜杠')

  // 空白
  assert.equal(normalizeRemotePrefix('   '), '', '纯空白应视为桶根')
  assert.equal(normalizeRemotePrefix(' docs '), 'docs/', '应 trim 空白')
})

test('isUnderPrefix 不会把同名前缀的兄弟目录误判为命中', () => {
  // 这是原始 startsWith 的缺陷：'docsfile.txt'.startsWith('docs') === true
  assert.equal(isUnderPrefix('docsfile.txt', 'docs/'), false, '兄弟目录不应命中')
  assert.equal(isUnderPrefix('docs/2024/a.txt', 'docs/'), true, '子路径应命中')
  assert.equal(isUnderPrefix('anything', ''), true, '桶根应命中一切')
})

test('stripPrefix 得到正确的相对路径（不丢分隔符、不留前导斜杠）', () => {
  // 原始实现在 prefix='docs'（无尾斜杠）时会切出 '/2024/a.txt'（带前导斜杠）
  assert.equal(stripPrefix('docs/2024/a.txt', 'docs/'), '2024/a.txt', '应去掉目录前缀')
  assert.equal(stripPrefix('docs/2024/a.txt', 'docs'), '/2024/a.txt', '无尾斜杠前缀保留原有切法语义')
  assert.equal(stripPrefix('a.txt', ''), 'a.txt', '桶根应原样返回')
})

test('joinRemoteKey 拼接上传落点不缺分隔符', () => {
  // 原始实现是 prefix + path，prefix='docs' 时得到 'docs2024/a.txt'（错误落点）
  assert.equal(joinRemoteKey('docs/', '2024/a.txt'), 'docs/2024/a.txt', '正常前缀')
  assert.equal(joinRemoteKey('docs', '2024/a.txt'), 'docs/2024/a.txt', '缺尾斜杠应自动补全')
  assert.equal(joinRemoteKey('', '2024/a.txt'), '2024/a.txt', '桶根应直接拼接')
  assert.equal(joinRemoteKey('docs/', '/2024/a.txt'), 'docs/2024/a.txt', '相对路径不应带前导斜杠')
})

test('又拍云 REST 目录列举路径必须以 / 结尾（否则 40400001）', () => {
  // 又拍云用「路径是否以 / 结尾」区分目录与文件：
  //   GET /bucket/docs  → 视为文件 → HTTP 404
  //   GET /bucket/docs/ → 视为目录 → 200
  // 驱动层必须在拼接请求路径前归一化，否则用户填 "docs" 就同步失败。
  const bucket = 'mybucket'
  const buildPath = (dirPath: string): string => `/${bucket}/${normalizeRemotePrefix(dirPath)}`

  assert.equal(buildPath(''), '/mybucket/', '桶根应带尾斜杠')
  assert.equal(buildPath('docs'), '/mybucket/docs/', '目录应自动补尾斜杠（404 根因）')
  assert.equal(buildPath('docs/'), '/mybucket/docs/', '已有尾斜杠应保持')
  assert.equal(buildPath('docs/2024'), '/mybucket/docs/2024/', '多级目录应补尾斜杠')

  // 关键回归点：任何非空目录路径都必须以 / 结尾
  for (const p of ['', 'docs', 'docs/', '/docs', 'a/b/c']) {
    assert.ok(
      buildPath(p).endsWith('/'),
      `又拍云目录路径必须以 / 结尾：输入 "${p}" 得到 "${buildPath(p)}"`
    )
  }
})

test('同步任务落库与读取都会归一化前缀（历史脏数据也被修正）', () => {
  // 读取层归一化是关键：用户此前保存的 "docs"（缺尾斜杠）在读取时即被修正，
  // 无需用户手动改配置。
  const legacy = 'docs'
  assert.equal(normalizeRemotePrefix(legacy), 'docs/', '历史脏数据应在读取时修正')

  // 归一化是幂等的，重复修正不会产生 "docs//"
  const once = normalizeRemotePrefix(legacy)
  assert.equal(normalizeRemotePrefix(once), once, '归一化应幂等')
})

test('又拍云驱动：缺尾斜杠的前缀也能列举，且返回的 key 带正确分隔符', async () => {
  // 这是本次线上故障的完整回归点：
  //   用户在同步配置里填 "docs"（无尾斜杠）→ 旧实现请求 /mybucket/docs → 40400001
  //   即使把请求路径修对了，若 key 仍按 "docs" + 文件名 拼接，
  //   返回的会是 "docsa.txt"（缺分隔符），与真实对象名对不上 → 同步比对全错。
  // 因此这里同时断言「请求路径」与「返回的 key」。
  const { UpyunDriver } = await import('../src/main/core/drivers/upyun')

  const requested: string[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL) => {
    const u = new URL(String(url))
    requested.push(u.pathname)
    // 又拍云语义：路径不以 / 结尾 → 当作文件查找 → 404
    if (u.pathname !== '/mybucket/' && !u.pathname.endsWith('/')) {
      return new Response(
        JSON.stringify({ msg: 'Not found', code: 40400001, id: 'test' }),
        { status: 404, headers: { 'content-type': 'application/json' } }
      )
    }
    // 只在第一层返回内容；更深层返回空列表。
    // ⚠️ 必须如此：若每次都返回同一个子目录，驱动的递归队列会无限增长
    // （子目录被再次入队 → 下一层又返回同样的子目录 → 永不收敛）。
    const files =
      u.pathname === '/mybucket/docs/'
        ? [
            { type: 'folder', length: 0, name: 'sub', last_modified: 1700000000 },
            { type: 'text/plain', length: 12, name: 'a.txt', last_modified: 1700000000 }
          ]
        : []
    return new Response(JSON.stringify({ files }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }) as typeof globalThis.fetch

  try {
    const driver = new UpyunDriver({ vendor: 'upyun', operator: 'op', password: 'pw' })

    // ---- 路径 A：递归列举（同步引擎用，无 delimiter）----
    // 关键：故意传「缺尾斜杠」的前缀
    const recursive = await driver.listObjects('mybucket', { prefix: 'docs' })

    // ① 请求路径必须已补上尾斜杠（否则就是用户遇到的 404）
    assert.equal(requested[0], '/mybucket/docs/', '请求路径应自动补尾斜杠，避免 40400001')

    // ② 返回的 key 必须带正确分隔符
    const keys = recursive.items.map((i) => i.key)
    assert.ok(keys.includes('docs/a.txt'), `文件 key 应为 "docs/a.txt"，实际 ${JSON.stringify(keys)}`)
    assert.ok(!keys.includes('docsa.txt'), '不得出现缺分隔符的 key（"docsa.txt"）')

    // ---- 路径 B：单层列举（文件浏览器用，delimiter='/'）----
    requested.length = 0
    const single = await driver.listObjects('mybucket', { prefix: 'docs', delimiter: '/' })

    assert.equal(requested[0], '/mybucket/docs/', '单层列举的请求路径同样应补尾斜杠')
    const singleKeys = single.items.map((i) => i.key)
    assert.ok(
      singleKeys.includes('docs/a.txt'),
      `单层列举的文件 key 应为 "docs/a.txt"，实际 ${JSON.stringify(singleKeys)}`
    )

    // ③ 子目录前缀也应带尾斜杠，便于浏览器继续下钻
    assert.ok(
      single.prefixes.includes('docs/sub/'),
      `子目录前缀应为 "docs/sub/"，实际 ${JSON.stringify(single.prefixes)}`
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
