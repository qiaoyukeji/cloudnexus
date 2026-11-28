// 下载断点续传基准计算（审计 P0-7 的防回归点）
//
// 关键约定：已下载字节数【只能】以 .part 文件的实际大小为准。
// 历史实现用 checkpoint.bytes（因进度上报节流而偏小）作基准，
// 会让 HTTP Range 起点与 append 写入位置错位 —— 轻则校验失败，
// 重则在文件中段重复写入一段字节，产出损坏文件。
//
// 本模块保持纯函数，无 IO 依赖，便于单测覆盖。

export interface ResumePlan {
  /** 是否续传（.part 中已有数据） */
  usePart: boolean
  /** 请求 Range 的起始字节；续传时等于 .part 实际大小 */
  rangeStart?: number
  /** 写入模式是否为追加（续传必须是 append，否则会覆盖掉已有数据） */
  append: boolean
  /** .part 比远端对象还大 → 远端已被替换成更小的文件，分片必须丢弃重来 */
  stale: boolean
}

/**
 * 依据 .part 实际大小与远端大小，计算续传方案。
 * @param partBytes .part 文件当前实际字节数（0 表示没有分片）
 * @param remoteSize 远端对象大小（0 表示未知，此时不做 stale 判断）
 */
export function planResume(partBytes: number, remoteSize: number): ResumePlan {
  if (partBytes <= 0) {
    return { usePart: false, append: false, stale: false }
  }
  if (remoteSize > 0 && partBytes > remoteSize) {
    // 远端变小了：继续追加只会写出错误文件 → 丢弃分片，从头下载
    return { usePart: false, append: false, stale: true }
  }
  return { usePart: true, rangeStart: partBytes, append: true, stale: false }
}

/**
 * 续传结束后的落地字节数：直接取目标文件实际大小。
 * 历史实现写成 `done + fileSizeOf(part)`，等于把已下载字节重复累加一次，
 * 导致完整性校验恒不成立。
 */
export function writtenBytes(fileBytes: number): number {
  return fileBytes
}
