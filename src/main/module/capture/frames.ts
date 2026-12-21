/** 旁路解析 WebSocket 数据，网络仍由原 socket 转发。超大帧只记录类型和长度。 */
import { inflateRawSync, constants } from 'node:zlib'
import type { Frame } from '@/module/debug'
import { privacy } from './privacy'
import { isUtf8 } from 'node:buffer'

const preview = (body: Buffer, binary: boolean): Pick<Frame, 'text' | 'hex' | 'limited'> => {
  const raw = body.toString()
  const safe = privacy.getPreview(raw, 'text/plain')
  if (safe !== raw) return { text: safe.slice(0, 8192), limited: 'redacted' }
  return {
    text: binary && !isUtf8(body) ? '' : raw.slice(0, 8192),
    hex: binary ? body.subarray(0, 8192).toString('hex') : undefined,
    limited: (binary ? body.length : raw.length) > 8192 ? 'truncated' : undefined
  }
}
const observeFrames = (direction: Frame['direction'], record: (item: Frame) => void) => {
  let buffer = Buffer.alloc(0)
  let skip = 0
  let fragments: Buffer[] = []
  let opcode = 0
  let compressed = false
  let size = 0
  let dictionary = Buffer.alloc(0)
  const emit = (type: string, length: number, content: Partial<Frame> = {}) =>
    record({ direction, at: Date.now(), type, size: length, text: '', ...content })
  const max = 256 * 1024
  return (chunk: Buffer) => {
    if (skip) {
      const n = Math.min(skip, chunk.length)
      skip -= n
      chunk = chunk.subarray(n)
    }
    if (!chunk.length) return
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const a = buffer[0],
        b = buffer[1]
      const mask = !!(b & 128),
        fin = !!(a & 128),
        kind = a & 15
      const short = b & 127
      const offset = short === 126 ? 4 : short === 127 ? 10 : 2
      const start = offset + (mask ? 4 : 0)
      if (buffer.length < start) return
      const length =
        short === 126 ? buffer.readUInt16BE(2) : short === 127 ? Number(buffer.readBigUInt64BE(2)) : short
      if (length > max) {
        skip = Math.max(0, start + length - buffer.length)
        buffer = buffer.subarray(start + length)
        fragments = []
        size = kind ? length : size + length
        if (fin) {
          emit('large', size)
          size = 0
          opcode = 0
        }
        continue
      }
      if (buffer.length < start + length) return
      const data = Buffer.from(buffer.subarray(start, start + length))
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= buffer[offset + (i % 4)]
      buffer = buffer.subarray(start + length)
      if (kind >= 8) {
        if (kind === 8 && length >= 2) {
          const reason = privacy.getPreview(data.subarray(2).toString(), 'text/plain')
          emit('close', length, { text: (data.readUInt16BE(0) + ' ' + reason).trim() })
        } else
          emit(kind === 8 ? 'close' : kind === 9 ? 'ping' : 'pong', length, {
            text: privacy.getPreview(data.toString(), 'text/plain')
          })
        continue
      }
      if (kind) {
        opcode = kind
        compressed = !!(a & 64)
        size = 0
        fragments = []
      }
      size += length
      if (size <= max && length) fragments.push(data)
      if (!fin) continue
      let content: Partial<Frame> = {}
      let type = opcode === 1 ? 'text' : 'binary'
      if (size > max) type = 'large'
      else {
        let body = Buffer.concat(fragments)
        if (compressed) {
          try {
            body = inflateRawSync(Buffer.concat([body, Buffer.from([0, 0, 255, 255])]), {
              finishFlush: constants.Z_SYNC_FLUSH,
              maxOutputLength: max,
              dictionary
            })
            dictionary = Buffer.from(Buffer.concat([dictionary, body]).subarray(-32768))
          } catch {
            type = 'compressed'
          }
        }
        if (type !== 'compressed') content = preview(body, type === 'binary')
      }
      emit(type, size, content)
      fragments = []
      size = 0
      opcode = 0
    }
  }
}
export { observeFrames }
