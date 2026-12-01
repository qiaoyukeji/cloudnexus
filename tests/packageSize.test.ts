// 打包体积优化契约（防回归）
//
// 背景：MSIX 商店包一度达 172.4 MB，其中 app.asar 占 138.8 MB —— 而应用自身代码
// 只有 3 MB。绝大部分是 electron-builder 把不该进生产包的东西收进去了：
//   · typescript（devDependency，22.5 MB）—— 被当作生产依赖收集
//   · element-plus（42.8 MB）—— 渲染层已被 vite 全量打包，运行时不会 require
//   · 各类 source map（40.4 MB）+ 类型声明 —— 仅开发期调试用
// 另外 Electron 自带的 dxcompiler.dll（24.6 MB）仅 WebGPU 需要，本应用用不到。
//
// 优化后：app.asar 138.8 → 22.4 MB，MSIX 172.4 → 138.9 MB，便携版 114.6 → 102.6 MB。
//
// ⚠️ 这里锁定的是「安全前提」：一旦给渲染层加上 externalizeDepsPlugin，
//    排除 node_modules/element-plus 就会导致运行时崩溃 —— 必须同步放开排除规则。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')

test('渲染层未被外部化 —— 这是排除 node_modules/element-plus 与 vue 的安全前提', () => {
  const cfg = read('electron.vite.config.ts')
  const renderer = cfg.split('renderer:')[1] ?? ''
  assert.ok(renderer.length > 0, '未找到 renderer 构建配置')
  assert.ok(
    !renderer.includes('externalizeDepsPlugin'),
    '渲染层启用了 externalizeDepsPlugin：vue/element-plus 会变成运行时 require，' +
      '此时不能排除 node_modules 里的副本，否则应用启动即崩'
  )
})

test('打包配置排除了运行时不需要的大体积依赖', () => {
  const yml = read('electron-builder.yml')
  const required = [
    '!node_modules/typescript/**',
    '!node_modules/element-plus/**',
    '!node_modules/vue/**',
    '!node_modules/**/*.map',
    '!node_modules/**/*.d.ts'
  ]
  for (const rule of required) {
    assert.ok(yml.includes(rule), `打包配置缺少排除规则：${rule}`)
  }
  // 反向护栏：绝不能出现把整个 node_modules 收进来的写法
  assert.ok(
    !/^\s*-?\s*node_modules\/\*\*\s*$/m.test(yml),
    'files 里出现 node_modules/** —— 会把 devDependencies 全部打进包'
  )
})

test('afterPack 钩子已配置，且只移除白名单内的文件', () => {
  const yml = read('electron-builder.yml')
  assert.ok(
    yml.includes('afterPack: scripts/after-pack.cjs'),
    '未配置 afterPack 钩子，dxcompiler.dll 不会被移除'
  )
  const src = read('scripts/after-pack.cjs')
  const m = src.match(/const REMOVABLE = \[([\s\S]*?)\]/)
  assert.ok(m, 'after-pack.cjs 中未找到 REMOVABLE 白名单')
  const items = m![1]
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('//'))
    .map((s) => s.replace(/^['"]|['"],?$/g, '').trim())
    .filter(Boolean)
  assert.deepEqual(
    items,
    ['dxcompiler.dll'],
    `白名单内容异常 —— 只能移除经实测确认安全的文件：${items.join(', ')}`
  )
})

test('afterPack 钩子删文件失败时不影响打包（只警告不抛错）', () => {
  const src = read('scripts/after-pack.cjs')
  assert.ok(src.includes('catch'), '钩子未捕获删除异常')
  assert.ok(
    !/catch[\s\S]{0,120}?\bthrow\b/.test(src),
    '钩子在删除失败时抛异常 —— 会导致整次打包失败'
  )
})
