// 账号包加密/解密核心（纯函数，不依赖 Electron；供单元测试与主进程共用）
// 方案：AES-256-GCM + scrypt(口令, 随机盐)，口令不参与任何持久化
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto'

export const BUNDLE_FORMAT = 'cloudnexus-accounts'
export const BUNDLE_VERSION = 1
const KDF_N = 16384
const KDF_R = 8
const KDF_P = 1

export interface BundleFile {
  format: string
  version: number
  kdf: { name: 'scrypt'; salt: string; n: number; r: number; p: number }
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string }
  ciphertext: string
}

/** 明文载荷 → 口令加密的账号包文本 */
export function sealBundle(plain: string, password: string): string {
  if (password.length < 8) throw new Error('口令至少 8 位（该口令将用于其他设备导入时解密）')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = scryptSync(password, salt, 32, { N: KDF_N, r: KDF_R, p: KDF_P })
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()])
  const file: BundleFile = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    kdf: { name: 'scrypt', salt: salt.toString('base64'), n: KDF_N, r: KDF_R, p: KDF_P },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    ciphertext: ciphertext.toString('base64')
  }
  return JSON.stringify(file, null, 2)
}

/** 账号包文本 + 口令 → 明文载荷；口令错误/篡改由 GCM 认证失败捕获 */
export function openBundle(text: string, password: string): string {
  let file: BundleFile
  try {
    file = JSON.parse(text) as BundleFile
  } catch {
    throw new Error('导入文件格式无效（不是 JSON）')
  }
  if (file.format !== BUNDLE_FORMAT) throw new Error('导入文件不是云枢账号导出包')
  if (!file.kdf?.salt || !file.cipher?.iv || !file.cipher?.tag || !file.ciphertext) {
    throw new Error('导入文件缺少加密字段')
  }
  const salt = Buffer.from(file.kdf.salt, 'base64')
  const iv = Buffer.from(file.cipher.iv, 'base64')
  const tag = Buffer.from(file.cipher.tag, 'base64')
  try {
    const key = scryptSync(password, salt, 32, {
      N: file.kdf.n || KDF_N,
      r: file.kdf.r || KDF_R,
      p: file.kdf.p || KDF_P
    })
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([
      decipher.update(Buffer.from(file.ciphertext, 'base64')),
      decipher.final()
    ]).toString('utf-8')
  } catch {
    throw new Error('口令错误或文件已损坏（解密校验失败）')
  }
}
