/** 在本机显式代理中透传 CONNECT 与 WebSocket。仅解析已调试的 WebSocket 消息，普通隧道保持直通。 */
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Plan } from '../engine/match'
import { socketPipes } from '../engine/stream-hook'
import { observeFrames } from '@/main/module/capture/frames'
import { createFlow, type Flow } from './ws-flow'
import { getErrorCode } from '@/main/lib/result'
import { filterHeaders } from '@/main/module/relay'
import { parseEndpoint } from '@/module/rule'
import { begin, resolveRequest, isLoop, parseRequest, type Context } from './context'

const reject = (socket: Duplex, status = 400) => {
  if (!socket.destroyed)
    socket.end(`HTTP/1.1 ${status} Proxy Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

/** 客户端断开或停止代理时主动释放对端，交接前将缓冲区中的首段报文按序写出。 */
const bridge = (client: Duplex, server: Duplex, head: Buffer, plan: Plan, extra?: Buffer, flow?: Flow) => {
  client.once('close', () => server.destroy())
  server.once('close', () => client.destroy())
  client.on('error', () => server.destroy())
  server.on('error', () => client.destroy())
  const forward = (from: Duplex, to: Duplex, first: Buffer | undefined, stages: (Duplex | undefined)[]) => {
    let target = to
    for (const stage of stages.reverse()) {
      if (!stage) continue
      stage.on('error', () => {
        client.destroy()
        server.destroy()
      })
      from.once('close', () => stage.destroy())
      stage.pipe(target)
      target = stage
    }
    if (first?.length) target.write(first)
    from.pipe(target)
  }
  const type = extra === undefined ? 'tunnel' : 'ws'
  forward(client, server, head, [flow?.send, ...socketPipes(plan, type, 'Req')])
  forward(server, client, extra, [...socketPipes(plan, type, 'Res'), flow?.receive])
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
    bridge(client, socket, head, plan)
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
  const dropping = plan.flags('ignoreSend') || plan.flags('ignoreReceive')
  if (dropping || plan.actions.some((op) => op.type === 'pipe' && op.hook?.native))
    delete headers['sec-websocket-extensions']
  const upstream = await context.engine
    .upgrade(target, plan, {
      signal: controller.signal,
      method: 'GET',
      headers: { ...headers, connection: 'Upgrade', upgrade: 'websocket' }
    })
    .catch(() => undefined)
  if (!upstream) {
    context.capture.finish(id, { status: 502, error: 'WebSocket 请求配置无效' })
    return reject(client, 502)
  }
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
    const fields = filterHeaders(response.headers, isMapped ? 'mappedResponse' : 'pass')
    client.write(renderHeaders(fields), 'latin1')
    context.capture.finish(id, { status: 101 })
    if (id) {
      const send = observeFrames('send', (frame) => context.capture.storeFrame(id, frame))
      const receive = observeFrames('receive', (frame) => context.capture.storeFrame(id, frame))
      send(head)
      receive(extra)
      client.on('data', send)
      server.on('data', receive)
    }
    let flow: Flow | undefined
    if ((id || dropping) && response.headers['sec-websocket-accept']) {
      flow = createFlow(plan.flags, !response.headers['sec-websocket-extensions'], !!id)
      if (id) client.once('close', context.capture.bindFlow(id, flow))
    }
    bridge(client, server, head, plan, extra, flow)
  })
  upstream.end()
}

const handleUpgrade = (...args: Parameters<typeof forwardUpgrade>) => {
  void forwardUpgrade(...args).catch(() => reject(args[2], 502))
}

export { handleTunnel, handleUpgrade }
