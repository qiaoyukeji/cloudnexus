// 驱动注册表：按账号创建并缓存驱动实例（需求 8.1）
import { getDecryptedCredentials } from '../store/accounts'
import type { AccountCredentials, DriverCaps, IStorageDriver, VendorId } from '@shared/types'
import { OssDriver } from './oss'
import { CosDriver } from './cos'
import { KodoDriver } from './kodo'
import { UpyunDriver } from './upyun'

const cache = new Map<string, IStorageDriver>()

export function getDriver(accountId: string): IStorageDriver {
  let driver = cache.get(accountId)
  if (driver) return driver
  const creds = getDecryptedCredentials(accountId)
  if (!creds) throw new Error(`账号不存在或凭据解密失败: ${accountId}`)
  driver = createDriver(creds)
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

export function createDriver(creds: AccountCredentials): IStorageDriver {
  switch (creds.vendor) {
    case 'oss':
      return new OssDriver(creds)
    case 'cos':
      return new CosDriver(creds)
    case 'kodo':
      return new KodoDriver(creds)
    case 'upyun':
      return new UpyunDriver(creds)
    default:
      throw new Error(`不支持的厂商: ${String(creds.vendor)}`)
  }
}

/** 供 UI 展示的厂商能力差异说明 */
export function vendorCaps(vendor: VendorId): DriverCaps {
  const fake = { vendor } as AccountCredentials
  switch (vendor) {
    case 'oss':
      return new OssDriver(fake).caps
    case 'cos':
      return new CosDriver(fake).caps
    case 'kodo':
      return new KodoDriver(fake).caps
    case 'upyun':
      return new UpyunDriver(fake).caps
  }
}
