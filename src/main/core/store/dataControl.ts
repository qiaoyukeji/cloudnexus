// 本地数据清除（Microsoft Store 策略 10.2.7：必须让用户能彻底删除数据 / 完整卸载）
//
// 两条卸载路径：
//   · Microsoft Store（MSIX）包：系统包容器接管用户数据，卸载应用即随包彻底清除；
//   · 独立分发（便携版 / NSIS）：数据留在 %APPDATA%，删除 exe 不会带走 ——
//     因此应用内提供「清除本地数据」入口，让用户不依赖手工翻目录。
//
// 实现说明：数据主体在 SQLite（cloudstore.db），用 DELETE 清表而不是删文件，
// 避免运行期文件句柄占用导致删除失败；日志与回收站是独立目录，直接删除。
import { existsSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb } from './db'
import { clearCredentialCache } from './accounts'

/** 需要一并清空的数据表（顺序无关，均为本地数据） */
const DATA_TABLES = [
  'accounts',
  'settings',
  'transfer_tasks',
  'sync_tasks',
  'sync_snapshots',
  'sync_logs'
]

export interface ClearLocalDataResult {
  /** 是否全部清除成功 */
  ok: boolean
  /** 已成功清除的项目描述 */
  removed: string[]
  /** 清除失败的项目描述（逐项容错，不因单项失败中断整体） */
  failed: string[]
}

/**
 * 清除本应用在本机产生的全部数据（凭据、设置、任务记录、同步日志、回收站、应用日志）。
 *
 * 注意：不清除云端对象 —— 云端数据只能由用户在对应厂商控制台或本应用的文件视图中删除，
 * 卸载应用不应、也无法替用户删除云端内容。
 */
export function clearLocalData(userDataDir: string): ClearLocalDataResult {
  const removed: string[] = []
  const failed: string[] = []

  // 1. 数据库各表清空（凭据密文与设置都在库里）
  try {
    const db = getDb()
    for (const table of DATA_TABLES) {
      try {
        db.prepare(`DELETE FROM ${table}`).run()
        removed.push(`数据表 ${table}`)
      } catch (e) {
        failed.push(`数据表 ${table}：${(e as Error).message}`)
      }
    }
  } catch (e) {
    failed.push(`数据库：${(e as Error).message}`)
  }

  // 2. 清空内存中的明文凭据缓存（否则解密的凭据仍留在进程内存里）
  try {
    clearCredentialCache()
    removed.push('内存凭据缓存')
  } catch (e) {
    failed.push(`内存凭据缓存：${(e as Error).message}`)
  }

  // 3. 日志目录与回收站目录
  for (const [label, dir] of [
    ['应用日志', join(userDataDir, 'logs')],
    ['同步回收站', join(userDataDir, 'recycle')]
  ] as const) {
    try {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
      }
      removed.push(label)
    } catch (e) {
      failed.push(`${label}：${(e as Error).message}`)
    }
  }

  return { ok: failed.length === 0, removed, failed }
}
