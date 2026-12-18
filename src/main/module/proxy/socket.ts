/** 在本机显式代理中透传 CONNECT 与 WebSocket。只记录握手结果，不读取隧道内部数据。 */
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import type { Duplex } from 'node:stream'
import { getErrorCode } from '@/main/lib/result'
import { relay } from '@/main/module/relay'
import { parseEndpoint } from '@/module/rule'
import { begin, resolveRequest, isLoop, parseRequest, type Context } from './context'

const reject = (socket: Duplex, status = 400) => {
  if (!socket.destroyed)
    socket.end(`HTTP/1.1 ${status} Proxy Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

/** 客户端断开或停止代理时主动释放对端，交接前将缓冲区中的首段报文按序写出。 */
const bridge = (client: Duplex, server: Duplex, head: Buffer, extra?: Buffer) => {
  client.once('close', () => server.destroy())
  server.once('close', () => client.destroy())
  client.on('error', () => server.destroy())
  server.on('error', () => client.destroy())
  if (head.length) server.write(head)
  if (extra?.length) client.write(extra)
  client.pipe(server).pipe(client)
}

const handleTunnel = async (
  context: Context,
  request: IncomingMessage,
  client: Duplex,
  head: Buffer,
  inspect: () => boolean
) => {
  const endpoint = parseEndpoint(request.url ?? '')
  if (!endpoint?.port) return reject(client)
  const url = new URL('https://' + endpoint.hostname + ':' + endpoint.port)
  const { plan } = await resolveRequest(context, request, url)
  if (client.destroyed) return
  if (!plan.tunnel && inspect()) return
  if (isLoop(url, plan, context.port)) return reject(client, 508)
  const id = begin(context, request, url, plan)
  let version = context.engine.version
  const controller = new AbortController()
  let ready = false
  const fail = (status: number) => {
    if (ready) return
    ready = true
    controller.abort()
    context.capture.finish(id, { status, error: status === 504 ? '建立隧道超时' : '未能建立隧道' })
    reject(client, status)
  }
  client.once('close', () => fail(502))
  client.on('error', () => fail(502))
  try {
    const socket = await context.engine.connectTunnel(url, plan, controller.signal)
    if (ready || client.destroyed) {
      socket.destroy()
      return
    }
    ready = true
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    context.capture.finish(id, { status: 200 })
    bridge(client, socket, head)
  } catch (error) {
    return fail(getErrorCode(error) === 'ETIMEDOUT' ? 504 : 502)
  }
  // 仅让路由或解密状态已改变的隧道重连，编辑其他站点时保持长连接。
  return async (sites: string[]) => {
    if (!plan.tunnel && sites.includes(url.origin)) return true
    if (context.engine.version === version) return false
    version = context.engine.version
    const { plan: next } = await resolveRequest(context, request, url)
    return next.tunnel !== plan.tunnel || JSON.stringify(next.hits) !== JSON.stringify(plan.hits)
  }
}

const renderHeaders = (fields: OutgoingHttpHeaders) => {
  const lines = ['HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket']
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) {
      lines.push(name + ': ' + item)
    }
  }
  return lines.join('\r\n') + '\r\n\r\n'
}

/** 直接转发开发服务器的 WebSocket 握手，供浏览器热更新使用。 */
const forwardUpgrade = async (
  context: Context,
  request: IncomingMessage,
  client: Duplex,
  head: Buffer,
  siteUrl?: URL
) => {
  const url = siteUrl ?? parseRequest(request, true)
  if (!url || request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket')
    return reject(client)
  const { plan, target, isMapped, headers } = await resolveRequest(context, request, url)
  if (client.destroyed) return
  if (
    isLoop(target, plan, context.port) ||
    (context.project && isLoop(target, plan, Number(context.project.site.port)))
  )
    return reject(client, 508)
  const id = begin(context, request, url, plan)
  const controller = new AbortController()
  const upstream = context.engine.upgrade(target, plan, {
    signal: controller.signal,
    method: 'GET',
    headers: { ...headers, connection: 'Upgrade', upgrade: 'websocket' }
  })
  let ready = false
  const fail = (status: number) => {
    if (ready) return
    ready = true
    context.capture.finish(id, { status, error: 'WebSocket 握手失败' })
    reject(client, status)
    controller.abort()
    upstream.destroy()
  }
  client.on('error', () => fail(502))
  client.once('close', () => {
    if (!ready) fail(502)
  })
  upstream.on('error', () => fail(502))
  upstream.once('response', (response) => {
    response.resume()
    fail(response.statusCode ?? 502)
  })
  upstream.once('upgrade', (response, server, extra) => {
    if (ready || client.destroyed) return server.destroy()
    ready = true
    server.setTimeout(0)
    const fields = relay.filterHeaders(response.headers, isMapped ? 'mappedResponse' : 'pass')
    client.write(renderHeaders(fields), 'latin1')
    context.capture.finish(id, { status: 101 })
    bridge(client, server, head, extra)
  })
  upstream.end()
}

const handleUpgrade = (...args: Parameters<typeof forwardUpgrade>) => {
  void forwardUpgrade(...args).catch(() => reject(args[2], 502))
}

export { handleTunnel, handleUpgrade }
