// 驱动注册表（应用层适配）
// 实现已迁至 cloudkit 中间层；这里只保留「按账号取凭据」这一应用职责，
// 驱动工厂由中间层的可插拔注册表提供（接新云无需改 UI / 同步 / 传输）。
import { getDecryptedCredentials } from '../store/accounts'
import type { IStorageDriver } from '@shared/types'
import { createDriver as createDriverFromKit } from '../../../../cloudkit/src/registry'

const cache = new Map<string, IStorageDriver>()

export function getDriver(accountId: string): IStorageDriver {
  let driver = cache.get(accountId)
  if (driver) return driver
  const creds = getDecryptedCredentials(accountId)
  if (!creds) throw new Error(`账号不存在或凭据解密失败: ${accountId}`)
  driver = createDriverFromKit(creds)
  cache.set(accountId, driver)
  return driver
}

export function invalidateDriver(accountId?: string): void {
  if (accountId) {
    const d = cache.get(accountId)
    d?.destroy?.()
    cache.delete(accountId)
  } else {
    for (const [id, d] of cache) {
      d.destroy?.()
      cache.delete(id)
    }
  }
}

export function invalidateAllDrivers(): void {
  invalidateDriver()
}

export { createDriverFromKit as createDriver }
