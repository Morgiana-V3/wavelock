/** 主机映射只改变 TCP 目标。URL 转发同时改变路径、Host 和 TLS 校验名称。 */
import { request as secureRequest } from 'node:https'
import { openSocks } from './socks'
import { addAbortSignal } from 'node:stream'
import { once } from 'node:events'
import { request, type OutgoingHttpHeaders } from 'node:http'
import { connect, isIP, Socket } from 'node:net'
import { connect as secureConnect, checkServerIdentity } from 'node:tls'
import { limit } from '@/config/limit'
import { getErrorCode, isCertificateError } from '@/main/lib/result'
import { parseEndpoint } from '@/module/rule/address'
import { defaultPort } from './pattern'
import { isIpPath } from './parse'
import { tlsOptions } from './tls-options'
import type { Plan } from './match'

const unbracket = (host: string) => host.replace(/^\[|\]$/g, '')
const loopback = (name: string) => ['localhost', '127.0.0.1', '[::1]'].includes(name)
const timeoutError = () => Object.assign(new Error('连接超时'), { code: 'ETIMEDOUT' })

const routeFor = (source: URL, plan: Plan) => {
  const rewrite = plan.actions.find((op) => op.hit.url)
  const mapped = rewrite?.hit.url
  const url = new URL(mapped ?? source)
  const host = plan.actions.find((op) => op.type === 'host')
  const proxy = plan.actions.find((op) => op.name === 'proxy')
  const endpoint = host && parseEndpoint(host.value)
  const via = proxy && parseEndpoint(proxy.value)
  const hostname = endpoint?.hostname ?? url.hostname
  const port = endpoint?.port ?? defaultPort(url)
  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  // 本机上游的 CONNECT 仍可指向本机 Vite。重试沿用同一上游和目标端口。
  const local = loopback(hostname) && (!via || loopback(via.hostname))
  const localWss = local && url.protocol === 'wss:' && !!url.port
  const ipPath = rewrite?.type === 'inherit' && isIpPath(rewrite.raw)
  const localMapping = local && ((!mapped && !!endpoint?.port) || (ipPath && !!url.port))
  const autoHttp = plan.autoHttp && (localMapping || localWss)
  return {
    url,
    hostname,
    port,
    via,
    upstream: proxy?.type,
    secure,
    optionalHost: host?.raw.startsWith('xhost://') ?? false,
    optionalProxy: proxy?.raw.startsWith('x') ?? false,
    autoHttp,
    // 只沿用明确映射的同协议 IP 路径及本机热更新会话，普通跨站 URL 仍隔离。
    keepSession: url.origin === source.origin || ipPath || (localWss && loopback(url.hostname)),
    tlsValues: plan.actions
      .filter((op) => op.type === 'tlsOptions' || op.type === 'cipher')
      .map((op) => op.value),
    directory: plan.directory,
    proxyHostOnly: plan.proxyHostOnly
  }
}
type Route = ReturnType<typeof routeFor>

/** CONNECT 仅发送目标地址。上游主动拒绝时不绕过代理。 */
const connectVia = ({ hostname, port, via, upstream }: Route, signal: AbortSignal) =>
  new Promise<Socket>((resolve, reject) => {
    if (!via) return reject(new Error('缺少代理地址'))
    const address = hostname + ':' + port
    const tunnel = (upstream === 'https-proxy' ? secureRequest : request)({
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

const openSocket = async (
  route: Route,
  signal: AbortSignal,
  encrypted = false,
  h2 = false
): Promise<Socket> => {
  signal.throwIfAborted()
  const host = unbracket(route.hostname)
  const options =
    encrypted && route.tlsValues.length ? await tlsOptions(route.tlsValues, route.directory) : undefined
  signal.throwIfAborted()
  const socket =
    route.via && route.upstream === 'socks'
      ? await openSocks(route.via, host, route.port, signal)
      : route.via
        ? await connectVia(route, signal)
        : connect({ host, port: route.port, signal })
  if (!route.via) await once(socket, 'connect')
  if (signal.aborted) {
    socket.destroy()
    signal.throwIfAborted()
  }
  if (!encrypted) return socket
  const name = unbracket(route.url.hostname)
  let tls
  try {
    tls = secureConnect({
      socket,
      ALPNProtocols: h2 ? ['h2', 'http/1.1'] : undefined,
      host: name,
      servername: isIP(name) ? undefined : name,
      ...options,
      rejectUnauthorized: true,
      checkServerIdentity: (_, certificate) => checkServerIdentity(name, certificate)
    })
  } catch (error) {
    socket.destroy()
    throw error
  }
  addAbortSignal(signal, tls)
  try {
    await once(tls, 'secureConnect')
    return tls
  } catch (error) {
    tls.destroy()
    // 仅明确映射到本机明文服务时重新握手。此时尚未发送业务数据，证书错误也不会降级。
    if (
      route.autoHttp &&
      !options &&
      ['ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_PACKET_LENGTH_TOO_LONG'].includes(getErrorCode(error))
    )
      return openSocket(route, signal)
    throw error
  }
}

/** 超时只约束建连阶段。交给调用方后，长连接由原代理会话负责释放。 */
const attempt = async (route: Route, signal: AbortSignal, encrypted = false, h2 = false) => {
  const timer = new AbortController()
  const timeout = setTimeout(() => timer.abort(), limit.timeoutMs)
  try {
    return await openSocket(route, AbortSignal.any([signal, timer.signal]), encrypted, h2)
  } catch (error) {
    if (timer.signal.aborted) throw timeoutError()
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

// 只在建连阶段尝试备用线路。发送正文以后不重放，避免重复提交。
const canRetry = (error: unknown, signal: AbortSignal) => {
  const code = getErrorCode(error)
  return (
    !signal.aborted &&
    !isCertificateError(code) &&
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EAI_AGAIN'
    ].includes(code)
  )
}
const dial = async (route: Route, signal: AbortSignal, encrypted = false, h2 = false): Promise<Socket> => {
  try {
    return await attempt(route, signal, encrypted, h2)
  } catch (error) {
    if (!canRetry(error, signal)) throw error
    if (route.via && route.optionalProxy)
      return dial({ ...route, via: undefined, optionalProxy: false }, signal, encrypted, h2)
    if (!route.via && route.optionalHost)
      return attempt(
        { ...route, hostname: route.url.hostname, port: defaultPort(route.url), autoHttp: false },
        signal,
        encrypted,
        h2
      )
    throw error
  }
}

const connectTunnel = (source: URL, plan: Plan, signal: AbortSignal) => dial(routeFor(source, plan), signal)

type Options = { method: string; headers: OutgoingHttpHeaders; signal: AbortSignal }
const absoluteProxy = (route: Route, headers: OutgoingHttpHeaders) =>
  route.via &&
  route.upstream !== 'socks' &&
  route.upstream !== 'https-proxy' &&
  !route.secure &&
  !route.proxyHostOnly &&
  !headers.upgrade

/** HTTP 代理使用绝对路径。先确认可用的连接，再按选中的线路写请求行。 */
const prepareHttp = async (route: Route, options: Options) => {
  const via = route.via
  if (!via || !route.optionalProxy || !absoluteProxy(route, options.headers)) return
  const endpoint = { ...route, via: undefined, hostname: via.hostname, port: via.port ?? 80 }
  try {
    return await attempt(endpoint, options.signal)
  } catch (error) {
    if (!canRetry(error, options.signal)) throw error
    route.via = undefined
  }
}
const openRequest = (route: Route, { method, headers, signal }: Options, connected?: Socket) => {
  const { url, hostname, port, secure, via } = route
  const absolute = via && absoluteProxy(route, headers)
  const path = url.pathname + url.search
  const upstream = request({
    method,
    signal,
    headers,
    path: absolute ? 'http://' + hostname + ':' + port + path : path,
    ...(absolute
      ? {
          hostname: unbracket(via.hostname),
          port: via.port,
          ...(connected ? { createConnection: () => connected } : { agent: false as const })
        }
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
export { dial, connectTunnel, openRequest, prepareHttp, routeFor }
