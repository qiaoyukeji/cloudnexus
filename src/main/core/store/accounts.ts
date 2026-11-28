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

function encryptCreds(creds: AccountCredentials): string {
  const json = JSON.stringify(creds)
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(json).toString('base64')
  }
  // 理论上 Windows 恒可用；兜底拒绝明文落盘
  throw new Error('safeStorage 不可用，无法安全保存凭据')
}

function decryptCreds(cipher: string): AccountCredentials {
  return JSON.parse(safeStorage.decryptString(Buffer.from(cipher, 'base64'))) as AccountCredentials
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
    let hint = ''
    try {
      hint = secretHint(decryptCreds(acc.credentialsCipher))
    } catch {
      hint = '(解密失败)'
    }
    const { credentialsCipher: _omit, ...rest } = acc
    return { ...rest, secretHint: hint }
  })
}

export function createAccount(input: {
  name: string
  vendor: VendorId
  credentials: AccountCredentials
  label?: string
  urlTemplate?: string
}): AccountView {
  const id = randomUUID()
  const cipher = encryptCreds(input.credentials)
  const now = nowIso()
  getDb()
    .prepare(
      'INSERT INTO accounts (id, name, vendor, credentials_cipher, enabled, label, url_template, created_at) VALUES (?,?,?,?,1,?,?,?)'
    )
    .run(id, input.name, input.vendor, cipher, input.label ?? null, input.urlTemplate ?? null, now)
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

export function updateAccount(
  id: string,
  patch: { name?: string; enabled?: boolean; label?: string; urlTemplate?: string; credentials?: AccountCredentials }
): void {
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
    vals.push(encryptCreds(patch.credentials))
  }
  if (!sets.length) return
  vals.push(id)
  getDb()
    .prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`)
    .run(...vals)
}

export function deleteAccount(id: string): void {
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id)
}

export function getAccount(id: string): Account | undefined {
  const r = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as
    | AccountRow
    | undefined
  return r ? rowToAccount(r) : undefined
}

export function getDecryptedCredentials(id: string): AccountCredentials | undefined {
  const acc = getAccount(id)
  if (!acc) return undefined
  try {
    return decryptCreds(acc.credentialsCipher)
  } catch {
    return undefined
  }
}
