// 仓库地址契约（双托管防回归）
//
// 背景：AboutDialog 里「GitHub ↗」和「Gitee ↗」两个链接曾同时指向 Gitee，
// 标签与实际目标不符。GitHub 仓库恢复后，这里锁定两个地址必须各自独立且合法。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { isSafeExternalUrl } from '../src/shared/urlPolicy'

const here = dirname(fileURLToPath(import.meta.url))
const storeSrc = readFileSync(join(here, '../src/renderer/src/store.ts'), 'utf-8')

function repoUrlOf(name: string): string {
  const m = storeSrc.match(new RegExp(`export const ${name} = '([^']+)'`))
  assert.ok(m, `store.ts 中未找到常量 ${name}`)
  return m![1]
}

test('GitHub 与 Gitee 地址是两个不同的仓库', () => {
  const gh = repoUrlOf('REPO_URL')
  const ge = repoUrlOf('GITEE_URL')
  assert.notEqual(gh, ge, 'GitHub 与 Gitee 指向同一地址（会出现"点 GitHub 却打开 Gitee"）')
  assert.ok(gh.includes('github.com'), `REPO_URL 应指向 GitHub，实际：${gh}`)
  assert.ok(ge.includes('gitee.com'), `GITEE_URL 应指向 Gitee，实际：${ge}`)
})

test('两个仓库地址同属一个项目路径（双托管不分裂）', () => {
  const gh = repoUrlOf('REPO_URL')
  const ge = repoUrlOf('GITEE_URL')
  const ghPath = gh.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '').replace(/\/$/, '')
  const gePath = ge.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '').replace(/\/$/, '')
  assert.equal(ghPath, gePath, `两端仓库路径不一致：${ghPath} vs ${gePath}`)
})

test('两个仓库地址都能通过外部链接安全策略', () => {
  for (const name of ['REPO_URL', 'GITEE_URL']) {
    const url = repoUrlOf(name)
    assert.ok(isSafeExternalUrl(url), `${name} 被外部链接策略拦截：${url}`)
  }
})

test('关于弹窗中 GitHub / Gitee 标签与链接一一对应', () => {
  const aboutSrc = readFileSync(join(here, '../src/renderer/src/components/AboutDialog.vue'), 'utf-8')
  const ghLink = aboutSrc.match(/openExternal\(REPO_URL\)\s*"?>GitHub/)
  const geLink = aboutSrc.match(/openExternal\(GITEE_URL\)\s*"?>Gitee/)
  assert.ok(ghLink, 'AboutDialog 中未找到「GitHub」标签指向 REPO_URL')
  assert.ok(geLink, 'AboutDialog 中未找到「Gitee」标签指向 GITEE_URL')
})
