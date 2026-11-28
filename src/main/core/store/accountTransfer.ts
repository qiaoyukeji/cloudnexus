// 账号导出/导入（需求 6.1.5）：跨设备迁移存储账号
// 安全设计：导出包整体用 AES-256-GCM 加密，密钥由用户口令经 scrypt 派生；口令不落盘
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto'
import type { AccountCredentials, VendorId } from '@shared/types'
import { getDecryptedCredentials, listAccounts } from './accounts'

const BUNDLE_VERSION = 1
const KDF_N = 16384
const KDF_R = 8
const KDF_P = 1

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

interface BundleFile {
  format: 'cloudnexus-accounts'
  version: number
  kdf: { name: 'scrypt'; salt: string; n: number; r: number; p: number }
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string }
  ciphertext: string
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: KDF_N, r: KDF_R, p: KDF_P })
}

/** 导出全部账号（含凭据，需口令加密） */
export function buildAccountBundle(password: string): string {
  if (password.length < 8) throw new Error('口令至少 8 位（该口令将用于其他设备导入时解密）')
  const accounts = listAccounts()
  const payload: BundlePayload = {
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    accounts: accounts.map((a) => {
      const creds = getDecryptedCredentials(a.id)
      if (!creds) throw new Error(`账号「${a.name}」凭据解密失败，无法导出`)
      return {
        name: a.name,
        vendor: a.vendor,
        label: a.label,
        urlTemplate: a.urlTemplate,
        credentials: creds
      }
    })
  }
  if (!payload.accounts.length) throw new Error('当前没有可导出的账号')

  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = deriveKey(password, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf-8'), cipher.final()])
  const file: BundleFile = {
    format: 'cloudnexus-accounts',
    version: BUNDLE_VERSION,
    kdf: { name: 'scrypt', salt: salt.toString('base64'), n: KDF_N, r: KDF_R, p: KDF_P },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    ciphertext: ciphertext.toString('base64')
  }
  return JSON.stringify(file, null, 2)
}

/** 解析导入包（口令解密），返回账号列表；不做入库 */
export function parseAccountBundle(text: string, password: string): BundleAccount[] {
  let file: BundleFile
  try {
    file = JSON.parse(text) as BundleFile
  } catch {
    throw new Error('导入文件格式无效（不是 JSON）')
  }
  if (file.format !== 'cloudnexus-accounts') {
    throw new Error('导入文件不是云枢账号导出包')
  }
  if (!file.kdf?.salt || !file.cipher?.iv || !file.cipher?.tag || !file.ciphertext) {
    throw new Error('导入文件缺少加密字段')
  }
  const salt = Buffer.from(file.kdf.salt, 'base64')
  const iv = Buffer.from(file.cipher.iv, 'base64')
  const tag = Buffer.from(file.cipher.tag, 'base64')
  let payload: BundlePayload
  try {
    const key = scryptSync(password, salt, 32, { N: file.kdf.n || KDF_N, r: file.kdf.r || KDF_R, p: file.kdf.p || KDF_P })
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([
      decipher.update(Buffer.from(file.ciphertext, 'base64')),
      decipher.final()
    ]).toString('utf-8')
    payload = JSON.parse(plain) as BundlePayload
  } catch {
    throw new Error('口令错误或文件已损坏（解密校验失败）')
  }
  if (!Array.isArray(payload.accounts)) throw new Error('导入包内容异常：缺少账号列表')
  return payload.accounts
}
