// 外部链接安全策略（审计 P2-2）
//
// app:openExternal 与 setWindowOpenHandler 必须共用同一套校验，
// 否则渲染层可用 window.open('http://127.0.0.1:...') 绕过内网地址限制。

const BLOCKED_HOST_PATTERNS: RegExp[] = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^127\./,
  /^0\.0\.0\.0$/
]

/** 校验外部链接是否允许用系统浏览器打开；不允许时抛出可读错误 */
export function assertSafeExternalUrl(url: string): void {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error('无效的链接')
  }
  // mailto：唤起系统默认邮件客户端（问题反馈邮箱用），单独走更严格的校验
  if (u.protocol === 'mailto:') {
    assertSafeMailtoUrl(url)
    return
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('仅允许 http/https 链接')
  }
  const host = u.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    BLOCKED_HOST_PATTERNS.some((re) => re.test(host))
  ) {
    throw new Error('不允许打开内网地址')
  }
}

/** 静默版本：返回是否允许 */
export function isSafeExternalUrl(url: string): boolean {
  try {
    assertSafeExternalUrl(url)
    return true
  } catch {
    return false
  }
}

/** 邮箱地址格式（够用即可，不追求 RFC 完全合规） */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/**
 * 校验 mailto 链接（问题反馈邮箱唤起邮件客户端）。
 *
 * 只做两件事：确认是 mailto 协议 + 邮箱地址合法。
 * 额外拒绝 CR/LF，防止在 subject/body 参数里注入邮件头
 * （如 `mailto:a@b.com?subject=x%0d%0aBcc:victim@x.com`）。
 */
export function assertSafeMailtoUrl(url: string): void {
  if (!/^mailto:/i.test(url)) {
    throw new Error('仅允许 mailto 链接')
  }
  if (/[\r\n]/.test(url)) {
    throw new Error('邮件链接包含非法字符')
  }
  const addr = url.slice('mailto:'.length).split('?')[0].trim()
  if (!EMAIL_RE.test(addr)) {
    throw new Error('无效的邮箱地址')
  }
}

/** 静默版本：返回是否允许 */
export function isSafeMailtoUrl(url: string): boolean {
  try {
    assertSafeMailtoUrl(url)
    return true
  } catch {
    return false
  }
}
