// IPC 通道白名单（审计 P2-1）
//
// 背景：preload 暴露的是通用 invoke(channel, payload)，渲染层一旦被注入/攻陷，
// 即可调用主进程任意 IPC 能力（含任意路径读写、账号凭据导出）。
// 这里用显式清单把能力面收窄到业务所需通道；新增通道必须同步登记，
// 否则主进程注册时会直接抛错（开发期即暴露）。
export const IPC_CHANNELS = [
  // 账号
  'accounts:list',
  'accounts:create',
  'accounts:update',
  'accounts:delete',
  'accounts:reveal',
  'accounts:test',
  'accounts:export',
  'accounts:import',
  // 空间与对象
  'buckets:list',
  'objects:list',
  'objects:mkdir',
  'objects:copy',
  'objects:move',
  'objects:delete',
  'objects:restore',
  'objects:restoreState',
  'objects:tempUrl',
  'objects:tempUrlBatch',
  'objects:bucketStat',
  'objects:defaultDomain',
  'objects:multipartList',
  'objects:multipartAbort',
  'objects:preview',
  'objects:batchCopy',
  'objects:exportCsv',
  'objects:deepSearch',
  // 传输
  'upload:enqueue',
  'upload:enqueueFolder',
  'download:enqueue',
  'download:enqueuePrefix',
  'tasks:list',
  'task:control',
  'task:delete',
  'tasks:clearFinished',
  // 回收站
  'recycle:list',
  'recycle:restore',
  'recycle:delete',
  'recycle:clear',
  // 同步
  'sync:list',
  'sync:create',
  'sync:update',
  'sync:delete',
  'sync:run',
  'sync:reconcile',
  'sync:logs',
  'sync:get',
  // 设置与系统
  'settings:get',
  'settings:set',
  'dialog:pickFiles',
  'dialog:pickFolder',
  'app:showItem',
  'app:openPath',
  'app:getRecycleDir',
  'app:version',
  'app:openExternal',
  // 运行环境信息（Microsoft Store / 独立分发）与本地数据管理
  'app:runtimeInfo',
  'app:openUserData',
  'app:clearLocalData'
] as const

export type IpcChannel = (typeof IPC_CHANNELS)[number]

const CHANNEL_SET: ReadonlySet<string> = new Set(IPC_CHANNELS)

/** 是否为已登记的 IPC 通道 */
export function isAllowedChannel(channel: string): boolean {
  return CHANNEL_SET.has(channel)
}

/**
 * 主进程 → 渲染层 的事件通道白名单。
 *
 * 与 IPC_CHANNELS 分开：invoke 是「渲染层请求主进程」，事件是「主进程推送渲染层」，
 * 方向相反，不能混在一张表里。preload 的 on 只放行此表内的通道，
 * 避免渲染层被注入后订阅到任意通道。
 */
export const IPC_EVENTS = [
  'task:progress',
  'task:update',
  'sync:done',
  'sync:error',
  // 托盘菜单「关于」→ 通知渲染层打开关于对话框
  'app:tray-about'
] as const

export type IpcEvent = (typeof IPC_EVENTS)[number]

const EVENT_SET: ReadonlySet<string> = new Set(IPC_EVENTS)

/** 是否为已登记的事件通道 */
export function isAllowedEvent(channel: string): boolean {
  return EVENT_SET.has(channel)
}
