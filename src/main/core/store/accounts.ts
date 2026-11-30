// 账号存储：凭据经 Electron safeStorage（Windows 下为 DPAPI CurrentUser）加密落盘（需求 6.1.3 / 7.5.1）
import { randomUUID } from 'crypto'
import { safeStorage } from 'electron'
import { getDb, nowIso } from './db'
import type { Account, AccountCredentials, AccountView, VendorId } from '@shared/types'

interface AccountRow {
  id: string
  name: string
  vendor: VendorId
  credentials_cipher: string
  enabled: number
  label: string | null
  url_template: string | null
  created_at: string
}

function rowToAccount(r: AccountRow): Account {
  return {
    id: r.id,
    name: r.name,
    vendor: r.vendor,
    credentialsCipher: r.credentials_cipher,
    enabled: r.enabled === 1,
    label: r.label ?? undefined,
    urlTemplate: r.url_template ?? undefined,
    createdAt: r.created_at
  }
}

// Electron 45 起 safeStorage.encryptString / decryptString 已弃用，
// 改用异步版本；两版产出的密文格式完全兼容，历史账号无需重新保存
async function encryptCreds(creds: AccountCredentials): Promise<string> {
  const json = JSON.stringify(creds)
  if (safeStorage.isEncryptionAvailable()) {
    return (await safeStorage.encryptStringAsync(json)).toString('base64')
  }
  // 理论上 Windows 恒可用；兜底拒绝明文落盘
  throw new Error('safeStorage 不可用，无法安全保存凭据')
}

async function decryptCreds(cipher: string): Promise<AccountCredentials> {
  const { result } = await safeStorage.decryptStringAsync(Buffer.from(cipher, 'base64'))
  return JSON.parse(result) as AccountCredentials
}

/**
 * 内存凭据缓存。
 * safeStorage 的解密为异步操作，而驱动创建、账号列表、账号导出等下游均为同步路径。
 * 因此在 app ready 后一次性把全部账号凭据解密至内存缓存，
 * 之后同步路径直接读缓存，既避免重复解密，也不必把异步传播到整个调用链。
 * 缓存中为明文凭据：只驻留于进程内存，不落盘、不写日志。
 */
const credCache = new Map<string, AccountCredentials>()

/** 预热凭据缓存：app ready 后、创建窗口前调用一次 */
export async function preloadCredentials(): Promise<void> {
  const rows = getDb()
    .prepare('SELECT id, credentials_cipher FROM accounts')
    .all() as unknown as Array<{ id: string; credentials_cipher: string }>
  for (const r of rows) {
    try {
      credCache.set(r.id, await decryptCreds(r.credentials_cipher))
    } catch {
      // 单个账号解密失败不阻断启动；该账号的 hint 显示为「解密失败」
      credCache.delete(r.id)
    }
  }
}

function secretHint(creds: AccountCredentials): string {
  const s =
    creds.accessKeySecret || creds.secretKey || creds.sk || creds.password || creds.accessKeyId || ''
  return s ? `${s.slice(0, 3)}****${s.slice(-2)}` : ''
}

export function listAccounts(): AccountView[] {
  const rows = getDb()
    .prepare('SELECT * FROM accounts ORDER BY created_at DESC')
    .all() as unknown as AccountRow[]
  return rows.map((r) => {
    const acc = rowToAccount(r)
    const creds = credCache.get(acc.id)
    const hint = creds ? secretHint(creds) : '(解密失败)'
    const { credentialsCipher: _omit, ...rest } = acc
    return { ...rest, secretHint: hint }
  })
}

export async function createAccount(input: {
  name: string
  vendor: VendorId
  credentials: AccountCredentials
  label?: string
  urlTemplate?: string
}): Promise<AccountView> {
  const id = randomUUID()
  const cipher = await encryptCreds(input.credentials)
  const now = nowIso()
  getDb()
    .prepare(
      'INSERT INTO accounts (id, name, vendor, credentials_cipher, enabled, label, url_template, created_at) VALUES (?,?,?,?,1,?,?,?)'
    )
    .run(id, input.name, input.vendor, cipher, input.label ?? null, input.urlTemplate ?? null, now)
  credCache.set(id, input.credentials)
  return {
    id,
    name: input.name,
    vendor: input.vendor,
    enabled: true,
    label: input.label,
    urlTemplate: input.urlTemplate,
    createdAt: now,
    secretHint: secretHint(input.credentials)
  }
}

export async function updateAccount(
  id: string,
  patch: { name?: string; enabled?: boolean; label?: string; urlTemplate?: string; credentials?: AccountCredentials }
): Promise<void> {
  const sets: string[] = []
  const vals: Array<string | number | null> = []
  if (patch.name !== undefined) {
    sets.push('name = ?')
    vals.push(patch.name)
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?')
    vals.push(patch.enabled ? 1 : 0)
  }
  if (patch.label !== undefined) {
    sets.push('label = ?')
    vals.push(patch.label)
  }
  if (patch.urlTemplate !== undefined) {
    sets.push('url_template = ?')
    vals.push(patch.urlTemplate)
  }
  if (patch.credentials) {
    sets.push('credentials_cipher = ?')
    vals.push(await encryptCreds(patch.credentials))
    credCache.set(id, patch.credentials)
  }
  if (!sets.length) return
  vals.push(id)
  getDb()
    .prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`)
    .run(...vals)
}

export function deleteAccount(id: string): void {
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id)
  credCache.delete(id)
}

/** 清空内存凭据缓存（清除本地数据时调用，避免明文凭据继续驻留进程内存） */
export function clearCredentialCache(): void {
  credCache.clear()
}

export function getAccount(id: string): Account | undefined {
  const r = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as
    | AccountRow
    | undefined
  return r ? rowToAccount(r) : undefined
}

export function getDecryptedCredentials(id: string): AccountCredentials | undefined {
  return credCache.get(id)
}
