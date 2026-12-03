/**
 * 目录删除通用实现 —— 供「虚拟前缀」语义的厂商复用。
 *
 * 背景：OSS / COS / Kodo 的目录不是实体，只是 key 的字符串前缀。
 * 删除目录 = 列举该前缀下全部对象 → 批量删除，不需要也不能单独删「目录本身」。
 *
 * 两个硬保护：
 *   1. 拒绝桶根（空前缀）：否则一次误点会清空整个桶；
 *   2. 列举被截断（超过 maxItems）时直接放弃删除：宁可不删，也不能删一半留下烂摊子。
 */
import type { IStorageDriver } from './contracts'
import { listAllObjects } from './listAll'
import { normalizeRemotePrefix } from './remotePath'

export interface DeletePrefixOptions {
  /** 单目录最多删除对象数，超出即放弃，默认 20 万 */
  maxItems?: number
}

/**
 * 递归删除前缀下全部对象，返回删除数量。
 * @param driver 存储驱动
 * @param bucket 空间名
 * @param prefix 目录前缀（内部会归一化为 / 结尾）
 */
export async function deletePrefixRecursive(
  driver: IStorageDriver,
  bucket: string,
  prefix: string,
  opts: DeletePrefixOptions = {}
): Promise<number> {
  const dir = normalizeRemotePrefix(prefix)
  if (!dir) throw new Error('拒绝删除桶根目录：请选择具体目录')

  const maxItems = opts.maxItems ?? 200_000
  const { items, truncated } = await listAllObjects(driver, bucket, {
    prefix: dir,
    pageSize: 1000,
    maxItems
  })
  if (truncated || items.length >= maxItems) {
    throw new Error(`目录 ${dir} 下对象数达到 ${maxItems} 上限，已取消删除以避免部分删除`)
  }

  const keys = items.map((i) => i.key)
  for (let i = 0; i < keys.length; i += 1000) {
    await driver.deleteObjects(bucket, keys.slice(i, i + 1000))
  }
  return keys.length
}
