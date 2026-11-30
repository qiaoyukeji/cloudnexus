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
 *
 * ⚠️ Microsoft Store（MSIX）例外：MSIX 包的身份由包清单生成 AUMID
 * （形如 `<包家族名>!<应用 ID>`），进程不能再自定义 —— 微软明确要求
 * 「如果进程调用 SetCurrentProcessExplicitAppUserModelID 来设置自己的 AUMID，
 * 则它只能使用应用程序模型环境/Windows 应用包为其生成的 AUMID，无法定义自定义 AUMID」。
 * 因此 MSIX 运行时必须跳过 setAppUserModelId，否则会与包身份冲突，
 * 表现为任务栏分组错乱 / 通知归属异常。判定见 src/main/index.ts。
 */
export const APP_ID = 'com.qiaoyukeji.cloudnexus'

/** 许可证标识（MIT 允许任何用途，不得附加「仅限内部使用」之类的额外限制） */
export const LICENSE_NAME = 'MIT'

/**
 * 最低支持的 Windows 版本（构建号）。
 *
 * Chromium 156（Electron 45 内核）已不再支持 Windows 10 1809/1903/1909，
 * 商店清单 TargetDeviceFamily/@MinVersion、应用内文案与商店描述必须三者一致，
 * 否则违反 Microsoft Store 策略 10.1.1「元数据必须准确反映产品的实际特性与限制」。
 */
export const MIN_WINDOWS_BUILD = 19045
/** 最低支持系统的可读描述 */
export const MIN_WINDOWS_LABEL = 'Windows 10 版本 22H2（19045）'
/** 支持的处理器架构 */
export const SUPPORTED_ARCH = 'x64'
/** 平台声明（应用内文案与商店「系统要求」必须一致） */
export const PLATFORM_LABEL = `${MIN_WINDOWS_LABEL} 及以上 / Windows 11 · ${SUPPORTED_ARCH}`

/**
 * 隐私政策公开 URL（Microsoft Store 策略 10.5.1）：
 * Win32 / Desktop Bridge 类应用**始终**需要提供可公开访问的隐私政策地址，
 * 即使应用不收集任何个人信息；应用内也应当提供该链接的入口。
 *
 * 指向仓库根目录的 PRIVACY.md（随代码维护，公开仓库可直接访问）。
 */
export const PRIVACY_POLICY_URL =
  'https://github.com/qiaoyukeji/cloudnexus/blob/main/PRIVACY.md'
/** 支持与问题反馈地址（商店「支持网址」字段） */
export const SUPPORT_URL = 'https://github.com/qiaoyukeji/cloudnexus/issues'

/** 窗口 / 页面标题：名称 + 版本 + 定位文案 */
export function appTitle(version: string): string {
  return `${APP_NAME} ${APP_NAME_EN} v${version} — 多云对象存储管理客户端`
}
