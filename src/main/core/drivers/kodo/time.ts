// 七牛时间戳换算（审计 P0-2 的防回归点）
//
// 七牛 API 的 putTime 单位是【100 纳秒】，不是毫秒也不是秒。
// 官方示例：13603956734587420 ↔ 2013-02-09 15:41:13
//   → 13603956734587420 / 1e7 = 1360395673.45874（秒）
// 历史实现写成 putTime / 10000（得到毫秒）后又按秒使用，时间戳被放大 1000 倍，
// 结果是同步时云端永远被判为「较新」，每个文件都判冲突。

/** putTime（100 纳秒）→ Unix 秒 */
export function putTimeToSeconds(putTime: number): number {
  return putTime / 1e7
}

/** putTime（100 纳秒）→ UTC ISO 字符串 */
export function putTimeToIso(putTime: number): string {
  if (!putTime) return ''
  return new Date(putTimeToSeconds(putTime) * 1000).toISOString()
}
