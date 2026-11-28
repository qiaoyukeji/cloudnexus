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
