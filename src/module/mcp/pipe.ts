/** 仅限本机的一次性请求管道。每次授权使用新地址和会话密钥。 */
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'

const sessionSchema = z.strictObject({ id: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/) })
const messageSchema = z.strictObject({
  token: sessionSchema.shape.token,
  name: z.string().min(1).max(64),
  input: z.record(z.string(), z.unknown())
})
const pipeAddress = (id: string) =>
  process.platform === 'win32' ? '\\\\.\\pipe\\wavelock-' + id : join(tmpdir(), 'wavelock-' + id + '.sock')
const maxBytes = 4 * 1024 * 1024
/** 按字节收集一帧后再解码，避免中文跨数据块被截断。 */
const readFrame = (socket: Socket, timeout: number) =>
  new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const cleanup = () => {
      clearTimeout(timer)
      socket.off('data', receive)
      socket.off('close', fail)
      socket.off('error', fail)
    }
    const fail = () => {
      cleanup()
      reject(new Error('MCP_PIPE'))
    }
    const receive = (chunk: Buffer) => {
      const end = chunk.indexOf(10)
      size += end < 0 ? chunk.length : end
      if (size > maxBytes) return fail()
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end))
      if (end < 0) return
      cleanup()
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
      } catch {
        fail()
      }
    }
    const timer = setTimeout(fail, timeout)
    socket.on('data', receive)
    socket.once('error', fail)
    socket.once('close', fail)
  })

export { sessionSchema, messageSchema, pipeAddress, readFrame, maxBytes }
