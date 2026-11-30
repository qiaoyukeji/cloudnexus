// 跨组件共享状态（Vue reactive）
import { reactive } from 'vue'
import { DEFAULT_SETTINGS, type AppSettings, type ObjectMeta, type TransferTask } from '@shared/types'
import {
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT,
  COPYRIGHT_SHORT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  LICENSE_NAME,
  MIN_WINDOWS_BUILD,
  MIN_WINDOWS_LABEL,
  PLATFORM_LABEL,
  PRIVACY_POLICY_URL,
  SUPPORTED_ARCH,
  SUPPORT_URL
} from '@shared/appInfo'

export type ViewKey = 'welcome' | 'overview' | 'files' | 'sync' | 'settings'

// 应用标识统一由 @shared/appInfo 提供，此处转出以保持既有导入路径可用
export {
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT,
  COPYRIGHT_SHORT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  LICENSE_NAME,
  MIN_WINDOWS_BUILD,
  MIN_WINDOWS_LABEL,
  PLATFORM_LABEL,
  PRIVACY_POLICY_URL,
  SUPPORTED_ARCH,
  SUPPORT_URL
}
/** 仓库地址（双托管：GitHub + Gitee，内容保持一致） */
export const REPO_URL = 'https://github.com/qiaoyukeji/cloudnexus'
export const GITEE_URL = 'https://gitee.com/qiaoyukeji/cloudnexus'

export const store = reactive({
  view: 'overview' as ViewKey,
  theme: 'light' as AppSettings['theme'],
  settings: { ...DEFAULT_SETTINGS } as AppSettings,
  /** 文件表格当前选中对象（右侧属性面板） */
  selectedObject: null as (ObjectMeta & { bucket: string; accountId: string; urlTemplate?: string }) | null,
  /** 任务面板当前选中任务（右侧任务详情） */
  selectedTask: null as TransferTask | null,
  taskPanelCollapsed: false,
  /** 左侧树栏折叠状态 */
  treeCollapsed: false,
  /** 右侧详情栏折叠状态（未选中对象时可收起，把宽度让给列表） */
  rightPanelCollapsed: true,
  /** 左侧导航栏展开状态（收起 = 仅图标，展开 = 图标 + 文字 + 分组） */
  navExpanded: false,
  /** 状态栏：当前打开的账号与 Bucket */
  currentAccount: '',
  currentBucket: '',
  /** 应用版本号（启动时从主进程 app:version 取得，唯一来源为 package.json） */
  version: '',
  /** 运行环境信息（启动时从主进程 app:runtimeInfo 取得） */
  runtime: {
    /** 分发通道：microsoft-store = Microsoft Store（MSIX）包；standalone = 独立分发 */
    channel: 'standalone' as 'microsoft-store' | 'standalone',
    /** 是否运行在 Microsoft Store 包中 */
    isStorePackage: false,
    /** 应用数据目录（凭据 / 设置 / 日志 / 回收站） */
    userDataDir: '',
    electron: '',
    chrome: ''
  },
  aboutOpen: false
})

/** 进入工作区并标记导览已读 */
export async function enterWorkspace(view: ViewKey = 'files'): Promise<void> {
  store.view = view
  if (!store.settings.welcomeSeen) {
    try {
      store.settings = await (window.api.invoke('settings:set', { welcomeSeen: true }) as Promise<AppSettings>)
    } catch {
      store.settings.welcomeSeen = true
    }
  }
}

export function applyTheme(theme: AppSettings['theme']): void {
  store.theme = theme
  document.documentElement.classList.toggle('dark', theme === 'dark')
}

/** 各厂商官方密钥/控制台页（账号表单旁一键直达，需求：key 旁给官方 URL） */
export const KEY_URLS: Record<string, Array<{ label: string; url: string }>> = {
  oss: [
    { label: 'AccessKey 管理控制台（RAM）', url: 'https://ram.console.aliyun.com/manage/ak' },
    { label: 'Region 与 Endpoint 列表', url: 'https://help.aliyun.com/zh/oss/regions-and-endpoints' }
  ],
  cos: [{ label: 'API 密钥管理（CAM）', url: 'https://console.cloud.tencent.com/cam/capi' }],
  kodo: [{ label: '密钥管理（AK/SK）', url: 'https://portal.qiniu.com/user/key' }],
  upyun: [{ label: '操作员与 S3 访问凭证', url: 'https://console.upyun.com/account/operator/' }]
}

export async function openExternal(url: string): Promise<void> {
  await window.api.invoke('app:openExternal', { url })
}
