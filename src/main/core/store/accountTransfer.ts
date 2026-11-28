// 账号导出/导入（需求 6.1.5）：跨设备迁移存储账号
// 明文载荷由 bundleCrypto 以用户口令 AES-256-GCM 加密；口令不落盘
import type { AccountCredentials, VendorId } from '@shared/types'
import { getDecryptedCredentials, listAccounts } from './accounts'
import { openBundle, sealBundle, BUNDLE_VERSION } from './bundleCrypto'

export interface BundleAccount {
  name: string
  vendor: VendorId
  label?: string
  urlTemplate?: string
  credentials: AccountCredentials
}

interface BundlePayload {
  version: number
  exportedAt: string
  accounts: BundleAccount[]
}

/** 收集全部账号（含凭据）并加密导出 */
export function buildAccountBundle(password: string): string {
  const accounts = listAccounts()
  if (!accounts.length) throw new Error('当前没有可导出的账号')
  const payload: BundlePayload = {
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: accounts.map((a) => {
      const creds = getDecryptedCredentials(a.id)
      if (!creds) throw new Error(`账号「${a.name}」凭据解密失败，无法导出`)
      return { name: a.name, vendor: a.vendor, label: a.label, urlTemplate: a.urlTemplate, credentials: creds }
    })
  }
  return sealBundle(JSON.stringify(payload), password)
}

/** 解密导入包并返回账号列表（不入库，由 IPC 层决定同名策略） */
export function parseAccountBundle(text: string, password: string): BundleAccount[] {
  const plain = openBundle(text, password)
  let payload: BundlePayload
  try {
    payload = JSON.parse(plain) as BundlePayload
  } catch {
    throw new Error('导入包内容异常（解密后不是有效 JSON）')
  }
  if (!Array.isArray(payload.accounts)) throw new Error('导入包内容异常：缺少账号列表')
  return payload.accounts.filter((a) => a && a.name && a.vendor && a.credentials)
}
