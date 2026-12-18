/** 主机映射只改变 TCP 目标。URL 转发同时改变路径、Host 和 TLS 校验名称。 */
import { addAbortSignal } from 'node:stream'
import { once } from 'node:events'
import { request, type OutgoingHttpHeaders } from 'node:http'
import { connect, isIP, Socket } from 'node:net'
import { connect as secureConnect, checkServerIdentity } from 'node:tls'
import { limit } from '@/config/limit'
import { getErrorCode } from '@/main/lib/result'
import { parseEndpoint } from '@/module/rule/address'
import { defaultPort } from './pattern'
import type { Plan } from './match'

const unbracket = (host: string) => host.replace(/^\[|\]$/g, '')
const timeoutError = () => Object.assign(new Error('连接超时'), { code: 'ETIMEDOUT' })

const routeFor = (source: URL, plan: Plan) => {
  const mapped = plan.actions.find((op) => op.hit.url)?.hit.url
  const url = new URL(mapped ?? source)
  const host = plan.actions.find((op) => op.type === 'host')
  const proxy = plan.actions.find((op) => op.type === 'proxy')
  const endpoint = host && parseEndpoint(host.value)
  const via = proxy && parseEndpoint(proxy.value)
  const hostname = endpoint?.hostname ?? url.hostname
  const port = endpoint?.port ?? defaultPort(url)
  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  const autoHttp = plan.autoHttp && local && !!endpoint?.port && !via && !mapped
  return { url, hostname, port, via, secure, autoHttp, proxyHostOnly: plan.proxyHostOnly }
}
type Route = ReturnType<typeof routeFor>

/** CONNECT 仅发送目标地址。上游拒绝时终止该请求，不尝试直连。 */
const connectVia = ({ hostname, port, via }: Route, signal: AbortSignal) =>
  new Promise<Socket>((resolve, reject) => {
    if (!via) return reject(new Error('缺少代理地址'))
    const address = hostname + ':' + port
    const tunnel = request({
      hostname: unbracket(via.hostname),
      port: via.port,
      method: 'CONNECT',
      path: address,
      headers: { host: address },
      signal,
      agent: false
    })
    tunnel.on('error', reject)
    tunnel.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || signal.aborted) {
        socket.destroy()
        return reject(new Error('上游无法连接目标'))
      }
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    tunnel.end()
  })

const openSocket = async (route: Route, signal: AbortSignal, encrypted = false): Promise<Socket> => {
  signal.throwIfAborted()
  const host = unbracket(route.hostname)
  const socket = route.via ? await connectVia(route, signal) : connect({ host, port: route.port, signal })
  if (!route.via) await once(socket, 'connect')
  if (signal.aborted) {
    socket.destroy()
    signal.throwIfAborted()
  }
  if (!encrypted) return socket
  const name = unbracket(route.url.hostname)
  const tls = secureConnect({
    socket,
    host: name,
    servername: isIP(name) ? undefined : name,
    rejectUnauthorized: true,
    checkServerIdentity: (_, certificate) => checkServerIdentity(name, certificate)
  })
  addAbortSignal(signal, tls)
  try {
    await once(tls, 'secureConnect')
    return tls
  } catch (error) {
    tls.destroy()
    // 仅明确映射到本机明文服务时重新握手。此时尚未发送业务数据，证书错误也不会降级。
    if (
      route.autoHttp &&
      ['ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_PACKET_LENGTH_TOO_LONG'].includes(getErrorCode(error))
    )
      return openSocket(route, signal)
    throw error
  }
}

/** 超时只约束建连阶段。交给调用方后，长连接由原代理会话负责释放。 */
const dial = async (route: Route, signal: AbortSignal, encrypted = false) => {
  const timer = new AbortController()
  const timeout = setTimeout(() => timer.abort(), limit.timeoutMs)
  try {
    return await openSocket(route, AbortSignal.any([signal, timer.signal]), encrypted)
  } catch (error) {
    if (timer.signal.aborted) throw timeoutError()
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

const connectTunnel = (source: URL, plan: Plan, signal: AbortSignal) => dial(routeFor(source, plan), signal)

type Options = { method: string; headers: OutgoingHttpHeaders; signal: AbortSignal }
const openRequest = (route: Route, { method, headers, signal }: Options) => {
  const { url, hostname, port, secure, via, proxyHostOnly } = route
  const absolute = via && !secure && !proxyHostOnly && !headers.upgrade
  const path = url.pathname + url.search
  const upstream = request({
    method,
    signal,
    headers,
    path: absolute ? 'http://' + hostname + ':' + port + path : path,
    ...(absolute
      ? { hostname: unbracket(via.hostname), port: via.port, agent: false as const }
      : {
          hostname: unbracket(hostname),
          port,
          createConnection(_options, done) {
            void dial(route, signal, secure).then(
              (socket) => {
                if (signal.aborted) socket.destroy()
                done(null, socket)
              },
              (error: Error) => done(error, new Socket().destroy())
            )
            return undefined
          }
        })
  })
  upstream.setTimeout(limit.timeoutMs, () => upstream.destroy(timeoutError()))
  return upstream
}

export type { Options }
export { connectTunnel, openRequest, routeFor }
