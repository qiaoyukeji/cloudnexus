/**
 * 可插拔驱动注册表。
 *
 * 设计目标：接入一家新云只需提供一个实现 IStorageDriver 的工厂并注册，
 * 上层（UI / 同步 / 传输）一行都不用改。
 *
 * 应用内置四家驱动在 index.ts 注册；外部程序可用 registerVendor 覆盖或新增厂商，
 * 例如接入 S3 兼容的自建存储：
 *
 *   registerVendor('minio', (creds) => new MyS3Driver(creds))
 */
import type { AccountCredentials, IStorageDriver, VendorId } from './contracts'
import { OssDriver } from './drivers/oss'
import { CosDriver } from './drivers/cos'
import { KodoDriver } from './drivers/kodo'
import { UpyunDriver } from './drivers/upyun'

export type DriverFactory = (creds: AccountCredentials) => IStorageDriver

const factories = new Map<string, DriverFactory>()

/** 注册 / 覆盖一个厂商的驱动工厂 */
export function registerVendor(vendor: string, factory: DriverFactory): void {
  factories.set(vendor, factory)
}

/** 是否已注册 */
export function hasVendor(vendor: string): boolean {
  return factories.has(vendor)
}

/** 已注册厂商列表（供 UI 动态渲染） */
export function listVendors(): string[] {
  return [...factories.keys()]
}

/** 按凭据创建驱动；未知厂商抛错而不是静默返回空实现 */
export function createDriver(creds: AccountCredentials): IStorageDriver {
  const factory = factories.get(creds.vendor)
  if (!factory) throw new Error(`不支持的厂商: ${String(creds.vendor)}（已注册: ${listVendors().join(', ') || '无'}）`)
  return factory(creds)
}

/** 内置四家：应用启动时由 index.ts 的副作用完成注册 */
export function registerBuiltinVendors(): void {
  registerVendor('oss' satisfies VendorId, (c) => new OssDriver(c))
  registerVendor('cos' satisfies VendorId, (c) => new CosDriver(c))
  registerVendor('kodo' satisfies VendorId, (c) => new KodoDriver(c))
  registerVendor('upyun' satisfies VendorId, (c) => new UpyunDriver(c))
}

registerBuiltinVendors()
