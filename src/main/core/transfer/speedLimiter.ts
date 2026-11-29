// 全局限速器：令牌桶，按设置的上传/下载限速（KB/s）节流（需求 6.3.3 / 6.4.3）
//
// 令牌桶实现要点：桶容量按「两个 tick」的量封顶，补充量按实际经过时间折算。
// take() 必须保证「无论剩余量多大都能推进」——若一次性索要量超过桶容量，
// 需拆成多次取，否则永远等不满，调用方会永久挂起（与审计 P0-1 同类问题）。
import { Transform, type TransformCallback } from 'stream'

const TICK_MS = 100

export class SpeedLimiter {
  /** 每 tick（100ms）可用的字节数 */
  private bytesPerTick = 0
  /** 当前可用令牌 */
  private bucket = 0
  /** 桶容量上限：两倍 tick 量，允许短时突发 */
  private maxBucket = 0
  private lastRefill = Date.now()

  constructor(private kbps: number) {
    this.bytesPerTick = (kbps * 1024) / (1000 / TICK_MS) // 每 100ms 令牌数
    this.maxBucket = this.bytesPerTick * 2
    this.bucket = this.bytesPerTick
  }

  /**
   * 取用 n 字节的令牌。
   * 令牌不足时按需等待补充；单次请求量超过桶容量时拆分为多次取，确保一定能推进。
   */
  async take(n: number): Promise<void> {
    if (this.kbps <= 0 || n <= 0) return // 0 = 不限速
    let remain = n
    while (remain > 0) {
      this.refill()
      if (this.bucket <= 0) {
        await this.waitForRefill()
        continue
      }
      const take = Math.min(remain, this.bucket)
      this.bucket -= take
      remain -= take
      if (remain > 0) await this.waitForRefill()
    }
  }

  /** 按经过时间补充令牌 */
  private refill(): void {
    const now = Date.now()
    const elapsed = now - this.lastRefill
    if (elapsed >= TICK_MS) {
      this.bucket = Math.min(this.bucket + (this.bytesPerTick * elapsed) / TICK_MS, this.maxBucket)
      this.lastRefill = now
    }
  }

  /** 等待到下一个补充时刻 */
  private async waitForRefill(): Promise<void> {
    const elapsed = Date.now() - this.lastRefill
    const wait = Math.max(10, TICK_MS - elapsed)
    // 不 unref：等待期间应保持事件循环活跃，避免传输任务被静默搁置
    await new Promise<void>((resolve) => setTimeout(resolve, wait))
  }

  /** 包装为 Transform 流：数据按令牌桶节奏放行 */
  wrapStream(): Transform {
    const self = this
    return new Transform({
      transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
        void (async () => {
          let rest = chunk
          while (rest.length > 0) {
            const take = Math.min(rest.length, 64 * 1024)
            await self.take(take)
            const part = rest.subarray(0, take)
            rest = rest.subarray(take)
            this.push(part)
          }
          cb()
        })().catch((e) => cb(e as Error))
      }
    })
  }
}
