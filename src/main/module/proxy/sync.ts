/** 扩展只接收本机 PAC 版本号。工作台不向它发送规则、请求内容或证书。 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { createPac } from './pac'
import type { Context } from './context'

type Mode = 'rules' | 'https'

const createSync = (context: Context, onChange?: () => void) => {
  const server = new WebSocketServer({ noServer: true, maxPayload: 128, perMessageDeflate: false })
  const clients = new Map<WebSocket, Mode>()
  const versions = new Map<Mode, { body: string; id: number }>()
  const current = (mode: Mode) => {
    const body = createPac(
      context.port,
      mode === 'rules' ? context.getRules() : [],
      context.getHttpsSites?.()
    )
    const last = versions.get(mode)
    if (last?.body === body) return last
    const next = { body, id: Math.max(Date.now(), (last?.id ?? 0) + 1) }
    versions.set(mode, next)
    return next
  }

  const refresh = () => {
    if (!clients.size) return
    for (const mode of new Set(clients.values())) {
      const previous = versions.get(mode)
      const next = current(mode)
      if (previous === next) continue
      for (const [client, scope] of clients) {
        if (scope === mode && client.readyState === WebSocket.OPEN) client.send('v' + next.id)
      }
    }
  }

  // Chromium 扩展进程空闲时会休眠。心跳不包含调试数据。
  const timer = setInterval(() => {
    for (const client of clients.keys()) {
      if (client.readyState === WebSocket.OPEN) client.send('ping')
    }
  }, 20_000)
  timer.unref()

  const accept = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = /^\/wavelock\/sync\/(rules|https)$/.exec(request.url ?? '')
    if (!match) return false
    if (
      request.headers.host !== '127.0.0.1:' + context.port ||
      !/^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.origin ?? '') ||
      clients.size >= 8
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return true
    }
    const mode: Mode = match[1] === 'rules' ? 'rules' : 'https'
    server.handleUpgrade(request, socket, head, (client) => {
      clients.set(client, mode)
      client.once('close', () => {
        if (clients.delete(client)) onChange?.()
      })
      client.on('error', () => client.terminate())
      client.on('message', () => client.close(1008))
      client.send('v' + current(mode).id)
      onChange?.()
    })
    return true
  }
  const getExtension = (): Mode | null => {
    if (!clients.size) return null
    return [...clients.values()].includes('rules') ? 'rules' : 'https'
  }
  const close = () => {
    clearInterval(timer)
    for (const client of clients.keys()) client.terminate()
    clients.clear()
    server.close()
  }

  return { accept, refresh, getExtension, close }
}

export { createSync }
