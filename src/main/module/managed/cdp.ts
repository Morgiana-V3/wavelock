/** 通过 --remote-debugging-pipe 与浏览器通信。不开放 TCP 端口，只有启动它的 WAVELOCK 进程能连接。 */
import type { Readable, Writable } from 'node:stream'
import { problem } from '@/main/lib/result'

type Listener = (method: string, params: Record<string, unknown>, sessionId?: string) => void
type Waiter = {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const createCdp = (input: Writable, output: Readable, timeoutMs = 30_000) => {
  let sequence = 0
  let closed = false
  let buffer = ''
  const waiting = new Map<number, Waiter>()
  const listeners = new Set<Listener>()
  const closers = new Set<() => void>()

  const close = () => {
    if (closed) return
    closed = true
    for (const waiter of waiting.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(problem('BROWSER_CLOSED', '托管浏览器已关闭。'))
    }
    waiting.clear()
    for (const handle of closers) handle()
    closers.clear()
    listeners.clear()
  }

  const dispatch = (raw: string) => {
    let message: {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: { message?: string }
      sessionId?: string
    }
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const waiter = waiting.get(message.id)
      if (!waiter) return
      waiting.delete(message.id)
      clearTimeout(waiter.timer)
      if (message.error)
        waiter.reject(
          problem('CDP_ERROR', '浏览器拒绝了操作：' + String(message.error.message).slice(0, 200))
        )
      else waiter.resolve(message.result ?? {})
      return
    }
    if (message.method)
      for (const listener of listeners) {
        try {
          listener(message.method, message.params ?? {}, message.sessionId)
        } catch (error) {
          console.warn('托管浏览器事件处理失败', error instanceof Error ? error.name : 'UNKNOWN')
        }
      }
  }

  output.setEncoding('utf8')
  output.on('data', (chunk: string) => {
    buffer += chunk
    let end = buffer.indexOf('\0')
    while (end >= 0) {
      dispatch(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\0')
    }
  })
  output.once('close', close)
  output.once('error', close)
  input.once('error', close)

  const send = <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeout = timeoutMs
  ) =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(problem('BROWSER_CLOSED', '托管浏览器已关闭。'))
      const id = ++sequence
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(problem('CDP_TIMEOUT', '浏览器未在时限内响应：' + method))
      }, timeout)
      waiting.set(id, { resolve: resolve as Waiter['resolve'], reject, timer })
      input.write(
        JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }) + '\0'
      )
    })

  return {
    send,
    on: (listener: Listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onClose: (handle: () => void) => {
      if (closed) handle()
      else closers.add(handle)
    },
    close,
    get closed() {
      return closed
    }
  }
}

export type Cdp = ReturnType<typeof createCdp>
export { createCdp }
