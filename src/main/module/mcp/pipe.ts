/** 只在工作台开启权限期间监听随机本机管道。撤销权限时断开所有连接并删除会话文件。 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { file } from '@/main/lib/file'
import { getErrorCode, problem, reply } from '@/main/lib/result'
import { maxBytes, messageSchema, pipeAddress, readFrame } from '@/module/mcp/pipe'
import { tools, type ToolCall, type ToolName } from '@/module/mcp'

type Handle = (call: ToolCall, signal: AbortSignal) => Promise<unknown>
const openPipe = async (path: string, handle: Handle) => {
  const session = { id: randomUUID(), token: randomBytes(32).toString('hex') }
  const clients = new Set<Socket>()
  const receive = async (socket: Socket, signal: AbortSignal) => {
    const input = messageSchema.safeParse(await readFrame(socket, 5000))
    if (!input.success || !timingSafeEqual(Buffer.from(input.data.token), Buffer.from(session.token)))
      throw problem('DENIED', '当前会话无效。')
    const { name } = input.data
    if (!Object.hasOwn(tools, name)) throw problem('UNKNOWN_TOOL', '未开放此操作。')
    const data = tools[name as ToolName].inputSchema.safeParse(input.data.input)
    if (!data.success) throw problem('INVALID_INPUT', '请检查工具参数。')
    signal.throwIfAborted()
    return handle({ name, input: data.data } as ToolCall, signal)
  }
  const server = createServer((socket) => {
    clients.add(socket)
    const controller = new AbortController()
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      clients.delete(socket)
      controller.abort()
    })
    socket.setTimeout(58_000, () => socket.destroy())
    void reply('agent', () => receive(socket, controller.signal)).then((result) => {
      if (socket.destroyed) return
      const payload = JSON.stringify(result)
      socket.end(
        (Buffer.byteLength(payload) <= maxBytes
          ? payload
          : JSON.stringify({ success: false, code: 'LIMIT', message: '结果过长，请缩小查询范围。' })) + '\n'
      )
    })
  })
  server.maxConnections = 12
  const close = () => {
    if (server.listening) server.close()
    for (const socket of clients) socket.destroy()
    try {
      // 同一用户重开工作台时，旧进程不能删除新会话。
      const saved = JSON.parse(readFileSync(path, 'utf8')) as { id?: string }
      if (saved.id === session.id) unlinkSync(path)
    } catch (error) {
      if (getErrorCode(error) !== 'ENOENT') console.warn('接入信息已失效', getErrorCode(error))
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(pipeAddress(session.id), () => {
        server.off('error', reject)
        resolve()
      })
    })
    await file.writeJson(path, session)
    return close
  } catch (error) {
    close()
    throw error
  }
}

export { openPipe }
