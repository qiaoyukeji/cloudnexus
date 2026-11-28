// 全量列举工具：统一封装分页游标透传
//
// 背景：同步引擎 / 导出清单 / 深度搜索 / 整目录下载此前各自手写分页循环，
// 都漏传了 continuationToken —— 驱动每次都返回第一页而 nextToken 恒为真，
// 桶内对象超过 1000 时会无限循环并持续打厂商 API。
//
// 这里统一「请求时回传上一页游标 + 游标不前进即停止」，彻底消除该类缺陷。
import type { IStorageDriver, ObjectMeta } from '@shared/types'

export interface ListAllOptions {
  /** 前缀（目录） */
  prefix?: string
  /** 单页条数（驱动内部会再按厂商上限收敛） */
  pageSize?: number
  /** 最大扫描条数保护（超出即停止并标记 truncated） */
  maxItems?: number
  /** 每页回调：用于流式处理，避免全量对象驻留内存 */
  onPage?: (items: ObjectMeta[], pageIndex: number) => void | Promise<void>
}

export interface ListAllResult {
  items: ObjectMeta[]
  /** 是否因达到上限或游标异常而提前停止 */
  truncated: boolean
  /** 实际请求页数 */
  pages: number
}

/**
 * 拉取某前缀下的全部对象（自动分页）。
 * @param driver 存储驱动
 * @param bucket 空间名
 */
export async function listAllObjects(
  driver: IStorageDriver,
  bucket: string,
  opts: ListAllOptions = {}
): Promise<ListAllResult> {
  const items: ObjectMeta[] = []
  const maxItems = opts.maxItems ?? 200_000
  let token: string | undefined
  let pages = 0
  let truncated = false

  do {
    const page = await driver.listObjects(bucket, {
      prefix: opts.prefix || undefined,
      maxKeys: opts.pageSize ?? 1000,
      // 关键：把上一页的游标回传给驱动，否则永远只能拿到第一页
      continuationToken: token
    })
    pages += 1
    await opts.onPage?.(page.items, pages)
    items.push(...page.items)

    const next = page.nextToken
    if (!next) break
    if (next === token) {
      // 厂商返回了与本次请求相同的游标 → 再请求也是同一页，停止以免无限打 API
      truncated = true
      break
    }
    token = next
    if (items.length >= maxItems) {
      truncated = true
      break
    }
  } while (token)

  return { items, truncated, pages }
}
