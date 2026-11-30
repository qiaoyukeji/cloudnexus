// 运行时环境探测：区分「Microsoft Store（MSIX）包」与「独立分发（便携版 / NSIS）」
//
// 为什么需要区分（Microsoft Store 上架合规）：
//   1. AUMID：MSIX 包的身份由包清单生成 AUMID（`<包家族名>!<应用 ID>`），
//      微软明确规定「如果进程调用 SetCurrentProcessExplicitAppUserModelID 来设置自己的 AUMID，
//      则它只能使用应用程序模型环境/Windows 应用包为其生成的 AUMID，无法定义自定义 AUMID」。
//      因此 MSIX 下必须跳过 app.setAppUserModelId，否则任务栏分组 / 通知归属会错乱。
//   2. 数据目录：MSIX 商店版的用户数据受系统包容器管理，卸载即彻底清除；
//      独立分发版的用户数据在 %APPDATA% 下，删除 exe 不会带走数据 —— 应用内需如实告知。
//
// process.windowsStore 由 Electron 提供：以 MSIX 包（含 AppX）方式运行时为 true，
// 独立分发时为 undefined。
import { app } from 'electron'

/** 当前是否运行在 Microsoft Store（MSIX）包中 */
export function isStorePackage(): boolean {
  return process.windowsStore === true
}

/** 供 UI 与日志展示的运行环境描述 */
export function runtimeChannel(): 'microsoft-store' | 'standalone' {
  return isStorePackage() ? 'microsoft-store' : 'standalone'
}

/**
 * 应用数据目录（凭据、设置、日志、回收站都落在这里）。
 * MSIX 下由系统包容器接管，卸载应用时随包一并清除。
 */
export function userDataDir(): string {
  return app.getPath('userData')
}
