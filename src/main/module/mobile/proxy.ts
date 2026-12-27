/** 仅为已扫码的单台设备开启临时 LAN 代理。HTTPS 限定为桌面已经启用的站点。 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { Socket } from 'node:net'
import { getAddresses } from './address'
import { createPair } from './pair'
import { problem } from '@/main/lib/result'
import { parseEndpoint } from '@/module/rule/address'
import type { Context } from '../proxy/context'
import { parseRequest } from '../proxy/context'
import { createPac } from '../proxy/pac'
import { handleTunnel, handleUpgrade } from '../proxy/socket'
import { handleHttp } from '../proxy/http'
import type { createInspection } from '../proxy/https'

const openLan = async (
  address: string,
  ctx: Context,
  inspection: () => ReturnType<typeof createInspection> | undefined,
  root: () => Buffer
) => {
  if (!getAddresses().some((a) => a.ip === address)) throw problem('ADDRESS', '请选择当前的局域网网卡。')
  const pair = createPair(() => {})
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
      if (pair.isPaired(req)) {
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
        res
          .writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' })
          .end(
            '<meta name="viewport" content="width=device-width,initial-scale=1"><h2>WAVELOCK</h2><p>在 Wi-Fi 的自动代理配置中填写</p><code>' +
              origin +
              '/proxy.pac</code><p>不支持自动配置时，手动代理填写 ' +
              origin.slice(7) +
              '</p><p>改用手动代理时，只能打开 HTTPS 范围里的站点。用完请关闭代理并移除证书。</p><a href="/ca.cer">下载调试根证书</a>'
          )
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
  const close = () => {
    server.close()
    for (const s of sockets) s.destroy()
  }
  server.listen(0, address)
  await once(server, 'listening')
  try {
    const bind = server.address()
    if (!bind || typeof bind === 'string') throw new Error('LAN 代理启动失败')
    port = bind.port
    origin = 'http://' + address + ':' + bind.port
    await pair.generate(origin)
    const timer = setTimeout(close, 60 * 60 * 1000)
    server.once('close', () => clearTimeout(timer))
    server.on('error', close)
    return { close, snapshot: () => (server.listening ? pair.snapshot(origin) : null) }
  } catch (error) {
    close()
    throw error
  }
}
export { openLan }
