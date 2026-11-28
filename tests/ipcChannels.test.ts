// IPC 通道白名单契约（审计 P2-1 防回归）
//
// 目的：保证「主进程注册的通道」与「白名单登记的通道」始终一一对应。
//   · 主进程注册了但白名单没有 → 渲染层永远调不到（功能静默失效）
//   · 白名单有但主进程没注册   → 拼写错误或主进程漏实现，调用时才报错
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { IPC_CHANNELS, isAllowedChannel } from '../src/shared/ipcChannels'

const here = dirname(fileURLToPath(import.meta.url))
const ipcSrc = readFileSync(join(here, '../src/main/ipc.ts'), 'utf-8')
const registered = [...ipcSrc.matchAll(/handle\(\s*'([^']+)'/gs)].map((m) => m[1])

test('主进程注册的通道全部已登记白名单', () => {
  assert.ok(registered.length > 0, '未能从 ipc.ts 提取到任何通道')
  for (const ch of registered) {
    assert.ok(isAllowedChannel(ch), `通道未登记白名单（渲染层将无法调用）：${ch}`)
  }
})

test('白名单中没有「幽灵通道」（登记了但主进程未注册）', () => {
  const set = new Set(registered)
  for (const ch of IPC_CHANNELS) {
    assert.ok(set.has(ch), `白名单中的通道在主进程未注册：${ch}`)
  }
})

test('白名单无重复项', () => {
  const set = new Set(IPC_CHANNELS)
  assert.equal(set.size, IPC_CHANNELS.length)
})

test('未登记通道会被拒绝', () => {
  assert.equal(isAllowedChannel('accounts:leakAll'), false)
  assert.equal(isAllowedChannel('fs:readFile'), false)
  assert.equal(isAllowedChannel('accounts:list'), true)
})
