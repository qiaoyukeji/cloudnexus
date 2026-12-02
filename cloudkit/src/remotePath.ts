// 云端路径（prefix / 目录）归一化
//
// 为什么需要这一层：
// 各家对象存储对「目录前缀」的语义并不一致 ——
//   · OSS / COS：prefix 是**字符串前缀**语义，服务端按 key.startsWith(prefix) 匹配，
//     "docs" 与 "docs/" 都能工作；
//   · 七牛：listDir 的 dirPath 会被 SDK 归一，"docs" 也能工作；
//   · 又拍云 REST：靠**路径是否以 / 结尾**区分目录与文件，
//     GET /bucket/docs → 视为文件 → HTTP 404（40400001），只有 /bucket/docs/ 才行。
//
// 用户在同步配置里手填「云端前缀目录」时很容易漏掉尾部斜杠，
// 于是会出现三类症状（缺一不可全修，只修 404 会留下静默错位）：
//   1. 又拍云列举直接 404，同步失败；
//   2. rel 路径计算错位：slice(prefix.length) 把分隔符一起切掉 → "/2024/a.txt"；
//   3. 上传落点错位：prefix + path → "docs2024/a.txt"（缺分隔符）。
//
// 因此统一约定：**目录型 prefix 一律以 / 结尾，桶根为空串**。
// 本模块是该约定的唯一实现点，主进程与渲染层共用。

/**
 * 归一化云端目录前缀。
 *
 * @param prefix 用户输入的前缀（可带或不带首尾斜杠）
 * @returns 桶根返回 ''；其余返回 'seg/' 形式（以 / 结尾，无首斜杠）
 *
 * @example
 * normalizeRemotePrefix('')      // → ''
 * normalizeRemotePrefix('docs')   // → 'docs/'
 * normalizeRemotePrefix('docs/')  // → 'docs/'
 * normalizeRemotePrefix('/docs/') // → 'docs/'
 * normalizeRemotePrefix('/')      // → ''
 */
export function normalizeRemotePrefix(prefix: string | null | undefined): string {
  if (!prefix) return ''
  const trimmed = prefix.trim().replace(/^\/+/, '')
  if (!trimmed) return ''
  // 去掉重复的尾部斜杠，再补一个
  const withoutTrailing = trimmed.replace(/\/+$/, '')
  if (!withoutTrailing) return ''
  return `${withoutTrailing}/`
}

/**
 * 判断某个对象 key 是否落在给定前缀下。
 *
 * 与「直接 startsWith(prefix)」的差别：prefix='docs' 时，
 * 'docs/2024/a.txt' 命中，但 'docsfile.txt' **不命中**（它不是 docs 目录下的文件）。
 * 这避免了把同名前缀的兄弟目录误纳入同步范围。
 */
export function isUnderPrefix(key: string, prefix: string): boolean {
  if (!prefix) return true
  return key.startsWith(prefix)
}

/**
 * 去掉前缀，得到相对路径（同步引擎内部使用）。
 *
 * @returns 相对路径，不以 / 开头；key 不在前缀下时原样返回
 */
export function stripPrefix(key: string, prefix: string): string {
  if (!prefix) return key
  if (!isUnderPrefix(key, prefix)) return key
  return key.slice(prefix.length)
}

/**
 * 把相对路径拼成云端 key。
 *
 * @param prefix 已归一化的前缀（以 / 结尾或为空串）
 * @param relativePath 相对路径（不含前导斜杠）
 */
export function joinRemoteKey(prefix: string, relativePath: string): string {
  const p = normalizeRemotePrefix(prefix)
  const rel = relativePath.replace(/^\/+/, '')
  return `${p}${rel}`
}
