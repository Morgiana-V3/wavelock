/** 同一个 TLS 处理器支持已授权站点的 CONNECT 和仅监听回环网卡的本地项目入口。 */
import { createSecureServer as createServer } from 'node:http2'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TLSSocket } from 'node:tls'
import type { Duplex } from 'node:stream'
import { limit } from '@/config/limit'
import type { ConnectionEvents, SiteIdentity } from '@/main/module/certificate'
import { problem, getErrorCode } from '@/main/lib/result'
import { localSite, getLocalProject } from '@/module/https'
import { changeOrigin } from '@/tool/address'
import { parseEndpoint } from '@/module/rule'
import { handleHttp } from './http'
import { handleUpgrade } from './socket'
import { selectIdentity } from '../engine/tls-options'
import type { Context } from './context'

/** TLS 内部仅接受同站点、同端口的相对请求，防止借用连接访问其他主机。 */
const requestUrl = (request: IncomingMessage, site: URL) => {
  const path = request.url ?? ''
  const authority = parseEndpoint(request.headers.host ?? '')
  if (
    !authority ||
    authority.hostname !== site.hostname ||
    (authority.port ?? 443) !== Number(site.port || 443)
  )
    return
  if (!path.startsWith('/') || path.startsWith('//') || /[\\#\r\n]/.test(path)) return
  const url = URL.parse(path, site)
  if (url?.origin !== site.origin) return
  return url
}

const createSite = (context: Context, identity: SiteIdentity, events: ConnectionEvents) => {
  const site = context.project?.site ?? new URL(identity.site)
  const getUrl = (request: IncomingMessage) => {
    if (context.project) {
      if (request.headers.origin && request.headers.origin !== site.origin) return
      if (
        request.headers['sec-fetch-site'] === 'cross-site' &&
        request.headers['sec-fetch-mode'] !== 'navigate'
      )
        return
    }
    return requestUrl(request, site)
  }
  const clients = new Set<Duplex>()
  const server = createServer(
    {
      cert: identity.cert,
      key: identity.key,
      minVersion: 'TLSv1.2',
      allowHTTP1: true,
      SNICallback(host, done) {
        if (host.toLowerCase() !== site.hostname) return done(new Error('站点不匹配'))
        const plan = context.engine.match({ url: site.href, method: 'CONNECT' })
        void selectIdentity(plan, site.hostname, context.getDirectory?.()).then(
          (selected) => done(null, selected),
          () => done(new Error('无法选择该站点的调试证书'))
        )
      },

      handshakeTimeout: 12_000
    },
    (req, res) => {
      // Node 的兼容接口按 HTTP/1 的流处理，伪头在转发之前转换。
      const request = req as unknown as IncomingMessage
      const response = res as unknown as ServerResponse
      if (req.httpVersionMajor === 2) {
        request.headers.host = String(req.headers[':authority'] ?? '')
      }
      const url = getUrl(request)
      if (!url)
        return response.writeHead(421, req.httpVersionMajor === 2 ? {} : { connection: 'close' }).end()
      handleHttp(context, request, response, url)
    }
  )
  server.setTimeout(0)
  server.on('sessionError', () => events.onFailure(identity.site))
  server.prependListener('secureConnection', (socket: TLSSocket) => {
    const host = socket.servername
    if (host && host.toLowerCase() !== site.hostname) {
      socket.destroy()
      return
    }
    events.onSecure()
  })
  server.on('tlsClientError', (_error, socket) => {
    if (clients.size) events.onFailure(identity.site)
    socket.destroy()
  })
  server.on('upgrade', (request, client, head) => {
    const url = getUrl(request)
    if (!url) return client.destroy()
    handleUpgrade(context, request, client, head, url)
  })
  server.on('connect', (_request, client) => client.destroy())

  server.on('connection', (client) => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    client.on('error', () => client.destroy())
  })
  const accept = (client: Duplex, head: Buffer) => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length) client.unshift(head)
    server.emit('connection', client)
  }
  const close = () => {
    if (server.listening) server.close()
    for (const client of clients) client.destroy()
    clients.clear()
  }
  const renew = (item: SiteIdentity) => {
    if (item.site !== identity.site) throw new Error('站点证书与调试来源不匹配')
    server.setSecureContext({ cert: item.cert, key: item.key, minVersion: 'TLSv1.2' })
  }
  return { accept, close, server, renew }
}

/** 优先使用稳定的本机入口。端口冲突时由系统分配，实际请求永远核对监听端口。 */
const openProject = async ({
  context,
  identity,
  events,
  target
}: {
  context: Context
  identity: SiteIdentity
  events: ConnectionEvents
  target: URL
}) => {
  if (identity.site !== localSite || !getLocalProject(target.href))
    throw problem('INVALID_PROJECT', '只允许本机 HTTP 项目。')
  const targetPort = Number(target.port || 80)
  if (targetPort === context.port) throw problem('PROJECT_LOOP', '项目端口与代理端口相同，请修改代理端口。')
  const site = new URL(localSite)
  const gateway = createSite({ ...context, project: { site, target } }, identity, events)
  const { server, close } = gateway
  server.maxConnections = limit.proxyConnections
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => {
        server.off('listening', ready)
        reject(error)
      }
      const ready = () => {
        server.off('error', fail)
        resolve()
      }
      server.once('error', fail)
      server.once('listening', ready)
      server.listen(port, '127.0.0.1')
    })
  try {
    const preferred = 9443
    try {
      await listen(targetPort === preferred ? 0 : preferred)
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(getErrorCode(error))) throw error
      await listen(0)
    }
    server.on('error', (error) => console.warn('本机 HTTPS 服务异常', getErrorCode(error)))
    const address = server.address()
    if (!address || typeof address === 'string' || address.port === targetPort)
      throw new Error('监听端口冲突')
    site.port = String(address.port)
    const preview = (next: URL) => {
      const value = changeOrigin(next, site.origin)
      value.hash = next.hash
      return value
    }
    return { preview: preview(target), close, renew: gateway.renew, target: target.href, retarget: preview }
  } catch {
    close()
    throw problem('LOCAL_PORT', '无法在本机创建 HTTPS 入口，请检查端口是否可用。')
  }
}

/** 仅处理本次明确选择的域名和端口，外部请求只能查表。 */
const createInspection = (context: Context, identities: SiteIdentity[], events: ConnectionEvents) => {
  const sites = new Map<string, ReturnType<typeof createSite>>()
  const update = (next: SiteIdentity[]) => {
    const keep = new Set(next.map((item) => item.site))
    for (const item of next) {
      const existing = sites.get(item.site)
      if (existing) existing.renew(item)
      else sites.set(item.site, createSite(context, item, events))
    }
    for (const [origin, handler] of sites) {
      if (keep.has(origin)) continue
      handler.close()
      sites.delete(origin)
    }
  }
  update(identities)
  const accept = (request: IncomingMessage, client: Duplex, head: Buffer) => {
    const authority = parseEndpoint(request.url ?? '')
    if (!authority?.port) return false
    const port = authority.port === 443 ? '' : ':' + authority.port
    const handler = sites.get('https://' + authority.hostname + port)
    if (!handler) return false
    handler.accept(client, head)
    return true
  }
  const close = () => {
    for (const item of sites.values()) item.close()
    sites.clear()
  }
  return { accept, close, update, renew: (item: SiteIdentity) => sites.get(item.site)?.renew(item) }
}

export { createInspection, openProject }
