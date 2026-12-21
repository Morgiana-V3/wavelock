/** 按消息边界控制转发。保留原始帧、掩码和分片，不缓存整条消息。 */
import { problem } from '@/main/lib/result'
import { Transform, type TransformCallback } from 'node:stream'
import { randomBytes } from 'node:crypto'
import type { FlowMode, Frame, SocketMessage } from '@/module/debug'

/** 手动消息不使用压缩上下文。发往服务端需要掩码，发往页面不能带掩码。 */
const encode = ({ format, content, direction }: SocketMessage) => {
  const binary = format === 'hex'
  const input = binary ? content.replace(/\s/g, '') : content
  if (binary && (input.length % 2 || /[^\da-f]/i.test(input)))
    throw problem('WS_MESSAGE', 'Hex 每个字节需要两位十六进制数字')
  const data = Buffer.from(input, binary ? 'hex' : 'utf8')
  if (data.length > 256 * 1024) throw problem('WS_MESSAGE', '单条发送内容不能超过 256 KiB')
  if (format === 'ping' && data.length > 125) throw problem('WS_MESSAGE', 'Ping 内容不能超过 125 字节')
  const masked = direction === 'send'
  const length = data.length
  const offset = length < 126 ? 2 : length < 65536 ? 4 : 10
  const header = Buffer.alloc(offset)
  header[0] = format === 'ping' ? 0x89 : binary ? 0x82 : 0x81
  header[1] = (masked ? 128 : 0) | (offset === 2 ? length : offset === 4 ? 126 : 127)
  if (offset === 4) header.writeUInt16BE(length, 2)
  if (offset === 10) header.writeBigUInt64BE(BigInt(length), 2)
  if (!masked) return Buffer.concat([header, data])
  const mask = randomBytes(4)
  for (let i = 0; i < length; i++) data[i] ^= mask[i % 4]
  return Buffer.concat([header, mask, data])
}

const direction = (initial: FlowMode) => {
  let mode = initial
  let resume: (() => void) | undefined
  let remaining = 0
  let ignore = false
  let skipFrame = false
  let fragmented = false
  let closing = false
  let prefix = Buffer.alloc(0)
  const forward = (chunk: Buffer, done: TransformCallback) => {
    let offset = 0
    while (offset < chunk.length) {
      if (remaining) {
        const count = Math.min(remaining, chunk.length - offset)
        if (!skipFrame) stream.push(chunk.subarray(offset, offset + count))
        remaining -= count
        offset += count
        continue
      }
      const opcode = chunk[offset] & 15
      const short = chunk[offset + 1] & 127
      const header = short === 126 ? 4 : short === 127 ? 10 : 2
      if (chunk.length - offset < header) {
        prefix = Buffer.from(chunk.subarray(offset))
        break
      }
      const length =
        short === 126
          ? chunk.readUInt16BE(offset + 2)
          : short === 127
            ? Number(chunk.readBigUInt64BE(offset + 2))
            : short
      if (!Number.isSafeInteger(length + 14)) return done(new Error('WebSocket 帧过长'))
      // 只在新消息开始前决定去留，允许 ping、pong、close 穿插在分片之间。
      if (opcode === 1 || opcode === 2) {
        if (mode === 'pause') {
          resume = () => forward(chunk.subarray(offset), done)
          return
        }
        ignore = mode === 'ignore'
        if (mode === 'step') mode = 'pause'
      }
      if (opcode <= 2) fragmented = !(chunk[offset] & 128)
      if (opcode === 8) closing = true
      skipFrame = opcode < 8 && ignore
      remaining = header + (chunk[offset + 1] & 128 ? 4 : 0) + length
    }
    done()
  }
  const stream = new Transform({
    transform(chunk: Buffer, _, done) {
      const bytes = prefix.length ? Buffer.concat([prefix, chunk]) : chunk
      prefix = Buffer.alloc(0)
      forward(bytes, done)
    }
  })
  const set = (next: FlowMode) => {
    mode = next
    if (next === 'pause' || !resume) return
    const proceed = resume
    resume = undefined
    if (!stream.destroyed) proceed()
  }
  const inject = (message: SocketMessage) => {
    if (remaining || fragmented || prefix.length)
      throw problem('WS_MESSAGE', '正在转发分片，请在消息结束后重试')
    if (stream.readableLength >= stream.readableHighWaterMark)
      throw problem('WS_MESSAGE', '连接繁忙，请稍后重试')
    const frame = encode(message)
    stream.push(frame)
    return frame
  }
  return {
    stream,
    set,
    inject,
    closed: () => closing || stream.destroyed || stream.writableEnded,
    get: () => mode
  }
}

const createFlow = (flags: (key: string) => boolean, canIgnore: boolean, recorded: boolean) => {
  const initial = (suffix: string) =>
    direction(
      canIgnore && flags('ignore' + suffix)
        ? 'ignore'
        : recorded && flags('pause' + suffix)
          ? 'pause'
          : 'pass'
    )
  const channels = { send: initial('Send'), receive: initial('Receive') }
  const state = () => ({ send: channels.send.get(), receive: channels.receive.get(), canIgnore })
  const set = (side: Frame['direction'], mode: FlowMode) => {
    if (!canIgnore && mode === 'ignore') throw problem('WS_MESSAGE', '压缩连接不能丢弃消息')
    channels[side].set(mode)
    return state()
  }
  const release = () => {
    for (const channel of Object.values(channels)) channel.set('pass')
  }
  const inject = (message: SocketMessage) => {
    if (channels.send.closed() || channels.receive.closed())
      throw problem('WS_MESSAGE', 'WebSocket 连接已关闭')
    return channels[message.direction].inject(message)
  }
  return { send: channels.send.stream, receive: channels.receive.stream, state, set, release, inject }
}
export type Flow = ReturnType<typeof createFlow>
export { createFlow }
