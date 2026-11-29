// 七牛私有下载凭证签名（纯函数，便于单测覆盖）
//
// ⚠️ 两个必须遵守的约束（均为实测踩坑，2026-11-29）：
// 1. 签名串是**完整下载 URL**（协议 + 域名 + 路径 + ?e=），不是仅路径；
// 2. HMAC-SHA1 的结果必须直接做 urlsafe 字符替换（base64 → base64url），
//    不能再套一层 base64 —— 否则 token 被二次编码，服务端一律 401。
import { createHmac } from 'node:crypto'

/** 空间源站域名（*.qiniucs.com）容忍的到期时间偏移上限：超过会 403 RequestExpiresTooSkewed */
export const SRC_DOMAIN_MAX_TTL = 300

export interface SignParams {
  ak: string
  sk: string
  /** 下载域名，不含协议 */
  host: string
  /** 对象 key（可能含多级路径） */
  key: string
  /** 过期时间（Unix 秒） */
  deadline: number
}

/** base64 → base64url */
function toUrlSafe(b64: string): string {
  return b64.replace(/\//g, '_').replace(/\+/g, '-')
}

/**
 * 生成七牛私有下载链接。
 *
 * 签名串 = `https://<host>/<encodedKey>?e=<deadline>`
 * token  = `<ak>:<urlsafe_base64(HMAC-SHA1(签名串, sk))>`
 */
export function buildSignedDownloadUrl(p: SignParams): string {
  const escKey = p.key
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/')
  const signStr = `https://${p.host}/${escKey}?e=${p.deadline}`
  const digest = createHmac('sha1', p.sk).update(signStr).digest('base64')
  return `${signStr}&token=${p.ak}:${toUrlSafe(digest)}`
}

/** 判断是否为空间源站域名（这类域名的有效期偏移受限） */
export function isSourceDomain(host: string): boolean {
  return host.endsWith('.qiniucs.com')
}
