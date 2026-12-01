// 商店截图实拍脚本：通过 CDP 依次切换各功能页面并整窗截图。
//
// 为什么不用 Page.captureScreenshot 默认尺寸：
// 商店要求桌面设备家族截图最小 1366×768，默认窗口只有 1280×820，
// 因此先发 Emulation.setDeviceMetricsOverride 把视口撑到 1920×1080 再截。
//
// 运行方式（见同级 run.sh）：
//   bash store/scripts/screenshot/run.sh
//
// 依赖：cdp.mjs（Node 22 内置 WebSocket，无需第三方包）。
import { connect } from './cdp.mjs'
import { writeFileSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..', '..')
const OUT = join(ROOT, 'store', 'listing', 'screenshots')
mkdirSync(OUT, { recursive: true })

const W = 1920
const H = 1080

const { send, evaluate, close } = await connect()

// 撑大视口到 1920×1080（商店推荐 16:9，且远超 1366×768 最低要求）
await send('Emulation.setDeviceMetricsOverride', {
  width: W,
  height: H,
  deviceScaleFactor: 1,
  mobile: false
})
await new Promise((r) => setTimeout(r, 1200))

/**
 * 等待目标视图渲染完成。
 * 仅靠固定 sleep 不够：设置页要等 store.settings 异步加载，
 * 加载未完成时主区域是空白，截出来是废图。
 */
async function waitRendered(label, minText, timeout = 12000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const ok = await evaluate(`(() => {
      const body = document.body.innerText || ''
      return body.includes(${JSON.stringify(minText)})
    })()`)
    if (ok) return true
    await new Promise((r) => setTimeout(r, 400))
  }
  console.log(`⚠ 视图「${label}」等待渲染超时（未出现「${minText}」）`)
  return false
}

/**
 * 切到指定视图并等待渲染稳定。
 * 通过点击导航栏按钮（aria-label = 视图标签）来切换，
 * 而不是 import 渲染层模块 —— 打包后 asar 内无法按源码路径 import。
 */
async function goto(label, minText) {
  const r = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.rail-btn')].find(x =>
      (x.getAttribute('aria-label') || '') === ${JSON.stringify(label)})
    if (b) { b.click(); return 'clicked' }
    return 'not-found'
  })()`)
  // 视图切换走 <Transition mode="out-in">，必须等动画结束再截
  await new Promise((r2) => setTimeout(r2, 1900))
  // 校验确实切过去了：active 的导航按钮 aria-label 应等于目标
  const active = await evaluate(`(() => {
    const a = document.querySelector('.rail-btn.active')
    return a ? (a.getAttribute('aria-label') || '') : '(无 active)'
  })()`)
  if (active !== label) {
    console.log(`⚠ 切页「${label}」未生效，当前 active = ${active}`)
    return 'not-active'
  }
  if (minText) await waitRendered(label, minText)
  return r
}

/** 展开左侧导航栏（收起态只有图标，看不出功能结构） */
async function expandNav() {
  await evaluate(`(() => {
    const b = document.querySelector('.rail-toggle')
    if (b) { b.click(); return 'clicked' }
    return 'not-found'
  })()`)
  await new Promise((r) => setTimeout(r, 900))
}

/** 关闭可能残留的模态框（关于对话框 / 预览框），避免污染后续截图 */
async function closeModals() {
  await evaluate(`(() => {
    // 关闭所有可见的 el-dialog（点右上角关闭按钮）
    document.querySelectorAll('.el-dialog').forEach(d => {
      const btn = d.querySelector('.el-dialog__headerbtn, .el-dialog__close')
      if (btn) btn.click()
      else {
        // 兜底：直接把容器隐藏
        const wrap = d.closest('.el-overlay') || d
        if (wrap && wrap.style) wrap.style.display = 'none'
      }
    })
    return true
  })()`)
  await new Promise((r) => setTimeout(r, 700))
}

/** 整窗截图 */
async function shot(file) {
  await closeModals()
  const r = await send('Page.captureScreenshot', { format: 'png' })
  if (!r.result?.data) {
    console.log('✗ 截图失败:', file)
    return false
  }
  const buf = Buffer.from(r.result.data, 'base64')
  writeFileSync(`${OUT}/${file}`, buf)
  console.log(`✓ ${file}  ${(buf.length / 1024).toFixed(0)} KB`)
  return true
}

// 展开导航栏：商店截图要让用户看清功能结构，收起态只有图标表达力不足
await expandNav()

// ---- 逐页截图 ----
// 标签取自 App.vue 的 groups 定义（aria-label 即该 label）
// marker = 该视图必然出现的文字，用来确认渲染完成（避免截到空白页）
const pages = [
  { view: '介绍与总览', marker: '厂商能力矩阵', file: '01-总览.png' },
  { view: '文件管理', marker: '默认分组', file: '02-文件浏览.png' },
  { view: '同步任务', marker: '三种触发方式', file: '03-同步配置.png' },
  { view: '设置', marker: '传输与并发', file: '04-设置.png' }
]

for (const p of pages) {
  const r = await goto(p.view, p.marker)
  if (r !== 'clicked') console.log(`⚠ 导航按钮「${p.view}」未找到`)
  await shot(p.file)
}

// ---- 文件浏览：点进一个 Bucket，让列表有真实内容 ----
// 树的叶子节点是无类名的 span（innerText 恰为桶名），按文本精确匹配即可。
// 选 qiaoyu-blog：名称可公开、属站点公开桶，内含目录与文件，列表有内容。
await goto('文件管理', '默认分组')
const bucket = await evaluate(`(() => {
  const t = document.querySelector('.el-tree')
  if (!t) return 'no-tree'
  const target = 'qiaoyu-blog'
  const leaf = [...t.querySelectorAll('*')].find(e =>
    e.children.length === 0 && (e.innerText || '').trim() === target)
  if (leaf) { leaf.click(); return 'clicked:' + target }
  return 'not-found'
})()`)
console.log('点进桶:', bucket)
await new Promise((r) => setTimeout(r, 6000))
// 确认仍在文件页且列表有内容，避免截到空状态或串页
const state = await evaluate(`(() => {
  const a = document.querySelector('.rail-btn.active')
  const active = a ? (a.getAttribute('aria-label') || '') : '(无)'
  return {
    active,
    rows: document.querySelectorAll('.el-table__row, tbody tr').length,
    empty: document.body.innerText.includes('当前目录为空')
  }
})()`)
console.log('状态:', JSON.stringify(state))
if (state.active !== '文件管理') console.log('⚠ 点桶后视图被切走')
await shot('02-文件浏览.png')

// ---- 隐私与数据区域（商店审核重点看，对应策略 10.2.7 / 10.5.1）----
// 设置页是单页表单，「隐私与数据」是卡片标题而非标签页 → 滚动定位到该卡片
await goto('设置', '传输与并发')
await evaluate(`(() => {
  const hds = [...document.querySelectorAll('.form-card-hd')]
  const el = hds.find(e => (e.innerText || '').includes('隐私与数据'))
  if (el) {
    el.scrollIntoView({ block: 'start' })
    return 'scrolled'
  }
  return 'not-found'
})()`)
await new Promise((r) => setTimeout(r, 1500))
await shot('05-隐私与数据.png')

// ---- 关于对话框（版权与开源信息）----
// 必须放在最后：对话框是模态层，拍完要关掉，否则会污染其他截图。
await goto('设置', '传输与并发')
await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x =>
    (x.getAttribute('aria-label') || '').includes('关于') || x.innerText.trim() === '关于')
  if (b) { b.click(); return 'clicked' }
  return 'not-found'
})()`)
await new Promise((r) => setTimeout(r, 1600))
// 这一张不关闭对话框（它就是要拍的内容），单独截图
const aboutShot = await send('Page.captureScreenshot', { format: 'png' })
if (aboutShot.result?.data) {
  const buf = Buffer.from(aboutShot.result.data, 'base64')
  writeFileSync(`${OUT}/06-关于.png`, buf)
  console.log(`✓ 06-关于.png  ${(buf.length / 1024).toFixed(0)} KB`)
}
await closeModals()

close()
process.exit(0)
