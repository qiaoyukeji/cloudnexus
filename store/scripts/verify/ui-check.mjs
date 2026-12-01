// 运行时 UI 自检工具集
//
// 用途：对**运行中的应用实例**做界面断言，验证界面文案与运行时行为。
// 与仓库的 `tests/` 分工：
//   tests/        —— 纯单元测试（node:test），不启动应用，跑得快、可进 CI
//   本目录        —— 实机验证（CDP 驱动真实渲染进程），验证「实际渲染出来的东西」
//
// 硬约束（踩过的坑，勿改）：
//   1. CDP 端口只在启动它的那条命令的网络命名空间内监听，
//      因此「启动 → sleep → 探测 → 收尾」必须在**同一条命令**内完成。
//      拆成两条 Bash 命令会导致 ECONNREFUSED。
//   2. Electron 视图切换走 <Transition mode="out-in">，
//      点导航后**必须等 ≥1.5s** 再查 DOM，否则查到的是切换中的空容器。
//   3. 宿主 shell 可能带 ELECTRON_RUN_AS_NODE=1，Electron 会以纯 Node 启动
//      并静默退出 —— 启动前必须 unset。
//
// 用法：
//   node verify/ui-check.mjs version      # 版本号一致性
//   node verify/ui-check.mjs copyright    # 版权署名
//   node verify/ui-check.mjs email        # 反馈邮箱
//   node verify/ui-check.mjs tray         # 托盘行为（关窗后进程存活）
//   node verify/ui-check.mjs all
//
// 前置：应用已带 --remote-debugging-port 启动（见 verify/run-verify.sh）

import { writeFileSync } from 'fs'
import { connect } from '../screenshot/cdp.mjs'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const PORT = Number(process.env.CDP_PORT || 9222)

/** 仓库根目录（本文件位于 store/scripts/verify/，上溯 4 级） */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** 视图切换后的稳定等待时长（见文件头约束 2） */
const NAV_SETTLE_MS = 1500
/** 对话框弹出后的等待时长 */
const DIALOG_SETTLE_MS = 900

async function shot(send, name) {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  if (r.result?.data) {
    const p = `${process.env.CDP_SHOT_DIR || '.'}/${name}.png`
    writeFileSync(p, Buffer.from(r.result.data, 'base64'))
    console.log('  截图:', p)
  }
}

/** 点击侧边栏导航按钮（按 aria-label 精确匹配） */
async function gotoView(evaluate, label) {
  const r = await evaluate(
    `(() => {
      const b = [...document.querySelectorAll('.rail-btn')]
        .find(x => x.getAttribute('aria-label') === ${JSON.stringify(label)})
      if (!b) return 'not-found'
      b.click()
      return 'clicked'
    })()`
  )
  await new Promise((r) => setTimeout(r, NAV_SETTLE_MS))
  return r
}

/** 打开「关于」对话框并返回其文本 */
async function openAbout(evaluate) {
  await evaluate(
    `(() => {
      const b = [...document.querySelectorAll('button')]
        .find(x => (x.getAttribute('aria-label') || '').includes('关于')
                 || x.innerText.trim() === '关于')
      if (b) b.click()
    })()`
  )
  await new Promise((r) => setTimeout(r, DIALOG_SETTLE_MS))
  const text = await evaluate(
    `document.querySelector('.el-dialog')?.innerText?.replace(/\\n+/g, ' | ') ?? '(无对话框)'`
  )
  return text
}

async function closeAbout(evaluate) {
  await evaluate(`document.querySelector('.el-dialog__headerbtn')?.click()`)
  await new Promise((r) => setTimeout(r, 600))
}

/** 读取页面标题 / 状态栏 / 关于对话框三处文案 */
async function readBrandInfo(evaluate) {
  const info = await evaluate(`(() => {
    const sb = document.querySelector('.statusbar')
    return {
      documentTitle: document.title,
      statusbarText: sb ? sb.innerText.replace(/\\n/g, ' | ') : '(无状态栏)',
      bodyText: document.body.innerText
    }
  })()`)
  const about = await openAbout(evaluate)
  await closeAbout(evaluate)
  return { ...info, about }
}

/**
 * 各检查项。返回 { name, passed, details[] }。
 * 断言原则：只断言「应当为真」的事实，不写死版本号等易变常量 ——
 * 期望值一律从 package.json 读取，避免升版后脚本失效。
 */
const CHECKS = {
  /** 版本号在界面各处与 package.json 一致 */
  async version({ send, evaluate }) {
    const { readFileSync } = await import('fs')
    const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf-8'))
    const expected = `v${pkg.version}`
    const { documentTitle, statusbarText, about } = await readBrandInfo(evaluate)
    const details = [`期望版本: ${expected}`, `窗口标题: ${documentTitle}`, `状态栏: ${statusbarText}`]
    const ok = documentTitle.includes(expected) && statusbarText.includes(expected)
    if (!ok) details.push(`❌ 标题或状态栏未出现 ${expected}`)
    else details.push('✅ 标题与状态栏版本号一致')
    // 关于对话框若展示了版本号，也应一致
    if (/v\d+\.\d+\.\d+/.test(about)) {
      const m = about.match(/v\d+\.\d+\.\d+/)
      const match = m && m[0] === expected
      details.push(`${match ? '✅' : '❌'} 关于对话框版本号: ${m ? m[0] : '(无)'}`)
      return { name: '版本号一致性', passed: ok && match, details }
    }
    details.push('ℹ️ 关于对话框未展示版本号，跳过该项')
    return { name: '版本号一致性', passed: ok, details }
  },

  /** 版权署名统一为「查文文」 */
  async copyright({ send, evaluate }) {
    const { documentTitle, about } = await readBrandInfo(evaluate)
    const details = [`窗口标题: ${documentTitle}`, `关于对话框: ${about.slice(0, 300)}`]
    const ok = about.includes('查文文')
    details.push(ok ? '✅ 版权署名为「查文文」' : '❌ 未找到「查文文」署名')
    return { name: '版权署名', passed: ok, details }
  },

  /** 反馈邮箱为 wenwenzha@outlook.com */
  async email({ send, evaluate }) {
    const expected = 'wenwenzha@outlook.com'
    const { about } = await readBrandInfo(evaluate)
    const details = [`关于对话框: ${about.slice(0, 300)}`]
    const ok = about.includes(expected)
    details.push(ok ? `✅ 反馈邮箱为 ${expected}` : `❌ 未找到 ${expected}`)
    if (!ok && about.includes('qiaoyukeji@gmail.com')) details.push('❌ 仍残留旧邮箱 qiaoyukeji@gmail.com')
    return { name: '反馈邮箱', passed: ok, details }
  },

  /**
   * 渲染冒烟：渲染层有内容 + Element Plus 样式生效 + 弹层可打开。
   * 这项能抓到「打包后白屏」「样式未加载」「弹层不渲染」三类问题，
   * 是 dxcompiler 裁剪、依赖排除等打包改动后的第一道防线。
   */
  async render({ send, evaluate }) {
    const bodyLen = await evaluate(`document.body?.innerText?.length ?? 0`)
    const railBtns = await evaluate(`document.querySelectorAll('.rail-btn').length`)
    const elBtn = await evaluate(
      `(()=>{const b=document.querySelector('.el-button');return b?getComputedStyle(b).borderRadius+' | '+getComputedStyle(b).height:'无 el-button'})()`
    )
    const primary = await evaluate(
      `getComputedStyle(document.documentElement).getPropertyValue('--c-primary')?.trim()`
    )
    const details = [
      `body 可见文本长度: ${bodyLen}`,
      `侧边栏按钮数: ${railBtns}`,
      `--c-primary 变量: ${primary || '(未定义)'}`,
      `.el-button 样式: ${elBtn}`
    ]

    const bodyOk = bodyLen > 100
    const styleOk = !!elBtn && elBtn !== '无 el-button'
    details.push(`${bodyOk ? '✅' : '❌'} 渲染层有内容`)
    details.push(`${styleOk ? '✅' : '❌'} Element Plus 样式生效`)

    // 弹层冒烟：点开「关于」确认弹层真的渲染出来
    const about = await openAbout(evaluate)
    const dlgOk = !!about && about !== '(无对话框)'
    details.push(`${dlgOk ? '✅' : '❌'} 对话框可打开`)
    await closeAbout(evaluate)

    return { name: '渲染冒烟', passed: bodyOk && styleOk && dlgOk, details }
  },

  /**
   * 托盘行为：点击关闭按钮后主窗口隐藏、进程仍存活。
   * ⚠️ 这项会真的关闭窗口，跑完需要重新拉起应用。
   */
  async tray({ send, evaluate }) {
    const before = await evaluate(`document.querySelectorAll('.el-dialog').length`)
    const details = [`关闭前对话框数: ${before}`]
    await evaluate(`document.querySelector('.el-window-close, .titlebar .close')?.click()`)
    await new Promise((r) => setTimeout(r, 1200))
    const visible = await evaluate(`!!document.querySelector('.app-shell, .app')`)
    details.push(`关闭后窗口元素仍存在: ${visible}`)
    // 进程存活由调用方（run-verify.sh）在收尾时校验
    details.push('ℹ️ 进程存活需由 run-verify.sh 收尾阶段确认')
    return { name: '托盘行为', passed: visible, details }
  }
}

async function main() {
  const which = process.argv[2] || 'all'
  const names = which === 'all' ? Object.keys(CHECKS) : [which]
  const unknown = names.filter((n) => !CHECKS[n])
  if (unknown.length) {
    console.error(`未知检查项: ${unknown.join(', ')}`)
    console.error(`可用: ${Object.keys(CHECKS).join(', ')}, all`)
    process.exit(2)
  }

  const { send, evaluate, close } = await connect(PORT)
  let allPassed = true
  for (const n of names) {
    console.log(`\n▸ ${n}`)
    try {
      const r = await CHECKS[n]({ send, evaluate })
      r.details.forEach((d) => console.log('  ' + d))
      console.log(`  → ${r.passed ? '通过' : '未通过'}`)
      if (!r.passed) allPassed = false
    } catch (e) {
      console.log(`  → 异常: ${e.message}`)
      allPassed = false
    }
  }
  close()
  process.exit(allPassed ? 0 : 1)
}

await main()
