// 全局限速器：令牌桶，按设置的上传/下载限速（KB/s）节流（需求 6.3.3 / 6.4.3）
import { PassThrough, Transform, type TransformCallback } from 'stream'

export class SpeedLimiter {
  private bytesPerTick = 0
  private bucket = 0
  private lastRefill = Date.now()
  private waiters: Array<() => void> = []

  constructor(private kbps: number) {
    this.bytesPerTick = (kbps * 1024) / 10 // 每 100ms 令牌数
    this.bucket = this.bytesPerTick
  }

  async take(n: number): Promise<void> {
    if (this.kbps <= 0) return // 0 = 不限速
    while (true) {
      this.refill()
      if (this.bucket >= n) {
        this.bucket -= n
        return
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
  }

  private refill(): void {
    const now = Date.now()
    const elapsed = now - this.lastRefill
    if (elapsed >= 100) {
      this.bucket = Math.min(this.bucket + (this.bytesPerTick * elapsed) / 100, this.bytesPerTick * 2)
      this.lastRefill = now
      while (this.bucket > 0 && this.waiters.length) {
        this.waiters.shift()?.()
      }
    }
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

/** 便捷：把限速器串进流管道 */
export function limitSpeed(stream: NodeJS.ReadableStream, limiter: SpeedLimiter | null): NodeJS.ReadableStream {
  if (!limiter) return stream
  return stream.pipe(limiter.wrapStream())
}
