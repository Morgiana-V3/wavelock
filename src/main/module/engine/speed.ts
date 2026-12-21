/** 按十进制 kbit/s 调度字节，沿用流背压。慢源与慢消费者均不会积攒突发额度。 */
import { Readable, type Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

const pace = (source: Readable | Buffer, speed: string, signal: AbortSignal) => {
  const rate = Math.floor(Number(speed) * 125)
  const size = Math.max(1, Math.min(65536, Math.ceil(rate / 40)))
  const stop = new AbortController()
  const until = stop.signal
  async function* chunks() {
    let next = performance.now()
    for await (const block of Buffer.isBuffer(source) ? [source] : source) {
      const bytes: Buffer = block
      for (let i = 0; i < bytes.length; i += size) {
        until.throwIfAborted()
        const piece = bytes.subarray(i, i + size)
        const now = performance.now()
        next = Math.max(next, now - 5) + (piece.length * 1000) / rate
        if (next - now >= 1) await delay(next - now, undefined, { signal: until })
        yield piece
      }
    }
  }
  const iterator = chunks()
  return new Readable({
    signal,
    highWaterMark: 1,
    read() {
      void iterator.next().then(
        ({ value, done }) => this.push(done ? null : value),
        (error: Error) => this.destroy(error)
      )
    },
    destroy(error, callback) {
      // 在生成器等待源数据或定时器时，也能立即取消。
      stop.abort()
      if (!Buffer.isBuffer(source)) source.destroy()
      callback(error)
    }
  })
}

const upload = (source: Readable | Buffer, out: Writable, speed: string | undefined, signal: AbortSignal) => {
  const body = speed ? pace(source, speed, signal) : source
  if (Buffer.isBuffer(body)) out.end(body)
  else {
    body.once('error', (error) => out.destroy(error))
    if (speed) out.once('close', () => body.destroy())
    body.pipe(out)
  }
}
export { pace, upload }
