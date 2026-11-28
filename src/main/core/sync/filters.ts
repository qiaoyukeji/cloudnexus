// 同步过滤规则：通配符包含/排除（需求 6.5.6.1）
// 支持：* 段内任意字符、** 跨段、? 单字符；目录模式（如 .git/、node_modules/）匹配该前缀下所有内容

/** 通配符转正则（供深度搜索等复用）：* 段内任意、** 跨段、? 单字符 */
export function wildcardToRegExp(pattern: string): RegExp {
  return globToRegExp(pattern)
}

function globToRegExp(pattern: string): RegExp {
  // 统一为正斜杠
  const p = pattern.trim().replace(/\\/g, '/')
  let re = ''
  let i = 0
  while (i < p.length) {
    const c = p[i]
    if (c === '*') {
      if (p[i + 1] === '*') {
        // ** 跨段
        re += '.*'
        i += 2
        if (p[i] === '/') i++ // **/ 吞掉斜杠
      } else {
        re += '[^/]*'
        i++
      }
    } else if (c === '?') {
      re += '[^/]'
      i++
    } else if ('\\^$.|+()[]{}'.includes(c)) {
      re += `\\${c}`
      i++
    } else {
      re += c
      i++
    }
  }
  // 无路径分隔符的通配符（如 *.log）按"任意层级文件名"匹配（rclone 惯例）
  const anchor = p.includes('/') ? '^' : '^(?:.*/)?'
  return new RegExp(`${anchor}${re}$`, 'i')
}

export interface SyncFilter {
  include: string[]
  exclude: string[]
}

export class PathFilter {
  private includeRes: RegExp[]
  private excludeRes: RegExp[]
  private excludeDirs: string[]

  constructor(filter: SyncFilter) {
    this.includeRes = filter.include.filter((p) => !p.endsWith('/')).map(globToRegExp)
    this.excludeRes = filter.exclude.filter((p) => !p.endsWith('/')).map(globToRegExp)
    this.excludeDirs = filter.exclude.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1).replace(/\\/g, '/'))
  }

  /** path 为相对路径（正斜杠） */
  match(path: string): boolean {
    // 目录排除：路径以排除目录开头（.git/ 或 .git/xxx）
    for (const d of this.excludeDirs) {
      if (path === d || path.startsWith(`${d}/`)) return false
    }
    if (this.excludeRes.some((re) => re.test(path))) return false
    if (this.includeRes.length === 0) return true
    return this.includeRes.some((re) => re.test(path))
  }

  /** 目录本身是否可进入（用于剪枝：.git/ 目录直接跳过扫描） */
  canEnterDir(dirPath: string): boolean {
    for (const d of this.excludeDirs) {
      if (dirPath === d || dirPath.startsWith(`${d}/`)) return false
    }
    return true
  }
}

export const DEFAULT_EXCLUDES = ['.git/', 'node_modules/', 'Thumbs.db', '.DS_Store', 'desktop.ini']
