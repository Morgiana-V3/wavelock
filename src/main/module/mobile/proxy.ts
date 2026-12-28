/** 仅为已扫码的单台设备开启临时 LAN 代理。HTTPS 限定为桌面已经启用的站点。 */
import { createServer, type Server } from 'node:http'
import type { Server as SecureServer } from 'node:https'
import { once } from 'node:events'
import type { AddressInfo, Socket } from 'node:net'
import { getAddresses } from './address'
import { createProbe, getAppName } from './cert-check'
import { createGuide } from './guide-page'
import { createPair } from './pair'
import { problem } from '@/main/lib/result'
import { parseEndpoint } from '@/module/rule/address'
import type { Context } from '../proxy/context'
import { parseRequest } from '../proxy/context'
import { createPac } from '../proxy/pac'
import { handleTunnel, handleUpgrade } from '../proxy/socket'
import { handleHttp } from '../proxy/http'
import type { createInspection } from '../proxy/https'

const preferredPort = 8898

const openLan = async (
  address: string,
  ctx: Context,
  inspection: () => ReturnType<typeof createInspection> | undefined,
  root: () => Buffer,
  issue?: (address: string) => Promise<{ cert: string; key: Buffer }>
) => {
  if (!getAddresses().some((a) => a.ip === address)) throw problem('ADDRESS', '请选择当前的局域网网卡。')
  const pair = createPair(() => {})
  const probe = issue && createProbe(await issue(address), '/check')
  let secureUrl = ''
  const sockets = new Set<Socket>()
  let origin = ''
  let port = 0
  const context = { ...ctx, phone: true }
  const server = createServer((req, res) => {
    if (req.headers.host === origin.slice(7)) {
      if (pair.handle(req, res, '/')) return
      if (req.url === '/proxy.pac' && pair.matches(req.socket.remoteAddress)) {
        const sites = ctx.getHttpsSites?.() ?? []
        const pac = createPac(port, [], [...sites, ...sites.map((site) => site.replace(/^https:/, 'http:'))])
        res
          .writeHead(200, {
            'content-type': 'application/x-ns-proxy-autoconfig',
            'cache-control': 'no-store'
          })
          .end(pac.replaceAll('127.0.0.1:' + port, address + ':' + port))
        return
      }
      if (pair.matches(req.socket.remoteAddress)) {
        if (probe?.handle(req, res, secureUrl)) return
        if (req.url === '/ca.cer') {
          try {
            res
              .writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'cache-control': 'no-store' })
              .end(root())
          } catch {
            res.end()
          }
          return
        }
        const agent = req.headers['user-agent'] ?? ''
        res
          .writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' })
          .end(createGuide({ agent, origin, app: getAppName(agent) }))
        return
      }
    }
    const url = parseRequest(req)
    if (
      !pair.matches(req.socket.remoteAddress) ||
      !url ||
      !ctx.getHttpsSites?.().includes('https://' + url.host)
    )
      return res.writeHead(403).end()
    handleHttp(context, req, res)
  })
  server.maxConnections = 48
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  })
  server.on('upgrade', (req, socket, head) => {
    const url = parseRequest(req, true)
    if (
      !pair.matches(req.socket.remoteAddress) ||
      !url ||
      !ctx.getHttpsSites?.().includes('https://' + url.host)
    )
      return socket.destroy()
    handleUpgrade(context, req, socket, head, url)
  })
  server.on('connect', (req, socket, head) => {
    const target = parseEndpoint(req.url ?? '')
    const site = target?.port && 'https://' + target.hostname + (target.port === 443 ? '' : ':' + target.port)
    if (
      !pair.matches(req.socket.remoteAddress) ||
      !site ||
      !ctx.getHttpsSites?.().includes(site) ||
      !inspection()
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    void handleTunnel(
      context,
      req,
      socket,
      head,
      () => inspection()?.accept(req, socket, head) ?? false
    ).catch(() => socket.destroy())
  })
  // 检测地址同样只接受已配对的手机。
  probe?.secure.prependListener('connection', (socket: Socket) => {
    if (!pair.matches(socket.remoteAddress)) socket.destroy()
  })
  const close = () => {
    server.close()
    probe?.secure.close()
    probe?.secure.closeAllConnections()
    for (const s of sockets) s.destroy()
  }
  const listen = async (target: Server | SecureServer, preferred: number) => {
    target.listen(preferred, address)
    await once(target, 'listening')
    return (target.address() as AddressInfo).port
  }
  try {
    // 端口固定后，手机里填过的自动代理地址下次还能用。被占用时由系统分配。
    port = await listen(server, preferredPort).catch(() => listen(server, 0))
    if (probe) secureUrl = `https://${address}:${await listen(probe.secure, 0)}/`
    origin = 'http://' + address + ':' + port
    await pair.generate(origin)
    const timer = setTimeout(close, 60 * 60 * 1000)
    server.once('close', () => clearTimeout(timer))
    server.on('error', close)
    return {
      close,
      snapshot: () => (server.listening ? { ...pair.snapshot(origin), checks: probe?.results ?? [] } : null)
    }
  } catch (error) {
    close()
    throw error
  }
}
export { openLan }
