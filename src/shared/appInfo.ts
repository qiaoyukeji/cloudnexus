// 应用标识信息：主进程与渲染层共用的名称单一来源
//
// 注意：本文件不能 import 'electron' —— 渲染层（preload/web）没有 electron 模块，
// 直接 import 会在渲染层打包时报 "electron is not a module"。
// 版本号读取请用主进程的 app.getVersion()，或经 IPC 的 app:version（见 src/main/ipc.ts）。
/** 中文名 */
export const APP_NAME = '云枢'
/** 英文名 */
export const APP_NAME_EN = 'CloudNexus'

/** 版权年份 */
export const COPYRIGHT_YEAR = '2026'
/** 版权持有者 */
export const COPYRIGHT_HOLDER = 'qiaoyukeji'
/** 版权声明（关于对话框 / 托盘菜单 / 页脚统一使用） */
export const COPYRIGHT = `Copyright © ${COPYRIGHT_YEAR} ${COPYRIGHT_HOLDER}`
/** 短版权（页脚等空间受限处使用） */
export const COPYRIGHT_SHORT = `© ${COPYRIGHT_YEAR} ${COPYRIGHT_HOLDER}`

/** 问题反馈邮箱 */
export const FEEDBACK_EMAIL = 'qiaoyukeji@gmail.com'
/** 问题反馈邮箱的 mailto 链接（点击唤起系统默认邮件客户端） */
export const FEEDBACK_MAILTO = `mailto:${FEEDBACK_EMAIL}`

/**
 * Windows AppUserModelID：决定任务栏分组与托盘图标归属。
 * 必须与 electron-builder.yml 的 appId 一致（开发态 exe 没有该标识，
 * 不设置会让任务栏图标显示为 electron.exe），由 tests/trayCopyright.test.ts 锁定同步。
 */
export const APP_ID = 'com.internal.cloud-store-agg'

/** 窗口 / 页面标题：名称 + 版本 + 定位文案 */
export function appTitle(version: string): string {
  return `${APP_NAME} ${APP_NAME_EN} v${version} — 多云对象存储管理客户端`
}
