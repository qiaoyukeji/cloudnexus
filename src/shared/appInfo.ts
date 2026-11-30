// 应用标识信息：主进程与渲染层共用的名称单一来源
//
// 注意：本文件不能 import 'electron' —— 渲染层（preload/web）没有 electron 模块，
// 直接 import 会在渲染层打包时报 "electron is not a module"。
// 版本号读取请用主进程的 app.getVersion()，或经 IPC 的 app:version（见 src/main/ipc.ts）。
/** 中文名 */
export const APP_NAME = '云枢'
/** 英文名 */
export const APP_NAME_EN = 'CloudNexus'

/** 窗口 / 页面标题：名称 + 版本 + 定位文案 */
export function appTitle(version: string): string {
  return `${APP_NAME} ${APP_NAME_EN} v${version} — 多云对象存储管理客户端`
}
