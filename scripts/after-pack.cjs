/**
 * electron-builder `afterPack` 钩子：在「产出 win-unpacked」之后、「压缩成安装包」之前执行。
 *
 * 目的：移除 Electron 自带但本应用用不到的运行时文件。
 *
 * dxcompiler.dll —— D3D12 的 HLSL 着色器编译器，Chromium 仅在 WebGPU/Dawn
 * 编译着色器时才加载。本应用是多云对象存储管理客户端（文件浏览 / 传输 / 同步），
 * 不使用 WebGPU，删掉不影响任何功能。实测：删除后应用正常启动、界面完整渲染、
 * Element Plus 样式生效、对话框正常打开，日志无 GPU 进程崩溃。
 *
 * ⚠️ 只允许删除本白名单里的文件 —— 白名单之外的一律不动。
 *    每个条目都必须在「删掉后实测应用仍可正常启动」的前提下才能加入。
 */
const { existsSync, rmSync, statSync } = require('fs')
const { join } = require('path')

/** 可安全移除的 Electron 自带文件（按文件名匹配，位于 app 根目录） */
const REMOVABLE = [
  // D3D12 HLSL 编译器 —— 仅 WebGPU 需要，本应用不用
  'dxcompiler.dll'
]

/**
 * @param {import('electron-builder').AfterPackContext} context
 */
module.exports = async function afterPack(context) {
  const appOutDir = context && context.appOutDir
  if (!appOutDir) return

  for (const name of REMOVABLE) {
    const target = join(appOutDir, name)
    if (!existsSync(target)) continue
    let size = 0
    try {
      size = statSync(target).size
    } catch {
      /* 读不到体积不影响删除 */
    }
    try {
      rmSync(target, { force: true })
      console.log(
        `  · 已移除 ${name}（${(size / 1024 / 1024).toFixed(2)} MB，运行时不需要）`
      )
    } catch (err) {
      // 移除失败不影响产物正确性，只提示
      console.warn(`  ! 移除 ${name} 失败（不影响打包）：${err && err.message}`)
    }
  }
}
