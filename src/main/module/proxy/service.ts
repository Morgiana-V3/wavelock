/** 本机显式代理。只监听回环接口，不安装证书，也不接管系统网络。 */
import { openLan } from '../mobile/proxy'
import { createServer, type IncomingMessage } from 'node:http'
import type { SiteIdentity, ConnectionEvents } from '@/main/module/certificate'
import { createEngine, type RuleEngine } from '@/main/module/engine'
import { formatRuleText } from '@/module/rule/document'
import type { Rule } from '@/module/rule'
import { createSync } from './sync'
import { createResponseEdits } from './fields'
import { localSite } from '@/module/https'
import { createInspection, openProject } from './https'
import type { Duplex } from 'node:stream'
import { createServer as createEntry, type Server, type Socket } from 'node:net'
import { limit } from '@/config/limit'
import { problem, getErrorCode } from '@/main/lib/result'
import type { Context } from './context'
import { handleHttp } from './http'
import { handleTunnel, handleUpgrade } from './socket'

/** 单独传入本地项目配置时，其开发服务器也负责热更新。工作台的原文规则始终区分 HTTPS 与 WSS。 */
const standaloneRules = (rules: Rule[]) => {
  const upgrades = rules.filter(
    (rule) =>
      !rule.row && rule.action.kind === 'host' && rule.action.localHttp && /^https?:\/\//.test(rule.site)
  )
  if (!upgrades.length) return formatRuleText(rules)
  return formatRuleText([
    ...rules,
    ...upgrades.map((rule) => ({ ...rule, site: rule.site.replace(/^http/, 'ws') }))
  ])
}

/** 管理本机代理与可选的本地 HTTPS 入口，停止时统一关闭监听端口和现有连接。 */
const openProxy = async (
  options: Omit<Context, 'engine' | 'syncRules'> & { engine?: RuleEngine; onExtensionChange?: () => void }
) => {
  const engine = options.engine ?? createEngine()
  // 工作台已在每次保存时更新引擎。单独启动代理时由调用方提供即时的规则快照。
  const syncRules = !options.engine ? () => engine.apply(standaloneRules(options.getRules())) : undefined
  let inspection: ReturnType<typeof createInspection> | undefined
  let local: Awaited<ReturnType<typeof openProject>> | undefined
  let isClosed = false
  let sites: string[] = []
  let phoneEntry: Server | undefined
  let phonePort: number | undefined
  const edits = createResponseEdits(options.capture, () => sites)
  const context = {
    ...options,
    engine,
    syncRules,
    isPhone: (request: IncomingMessage) => phonePort !== undefined && request.socket.localPort === phonePort,
    getHttpsSites: () => sites.filter((site) => site !== local?.preview.origin),
    findEdit: edits.find
  }
  const sockets = new Set<Socket>()
  const tunnels = new Map<Duplex, (origins: string[]) => Promise<boolean>>()
  const refreshTunnels = () => {
    if (!tunnels.size) return
    const origins = context.getHttpsSites()
    for (const [client, needsReconnect] of tunnels) {
      void needsReconnect(origins)
        .then((changed) => {
          if (changed && !client.destroyed) client.destroy()
        })
        .catch(() => client.destroy())
    }
  }
  const server = createServer({ headersTimeout: limit.timeoutMs }, (request, response) =>
    handleHttp(context, request, response)
  )
  server.maxConnections = limit.proxyConnections
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  })
  server.on('connect', (request, client, head) => {
    void handleTunnel(
      context,
      request,
      client,
      head,
      () => inspection?.accept(request, client, head) ?? false
    )
      .then((needsReconnect) => {
        if (!needsReconnect || client.destroyed) return
        tunnels.set(client, needsReconnect)
        client.once('close', () => tunnels.delete(client))
      })
      .catch(() => client.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      if (!options.engine) engine.close()
      if (getErrorCode(error) === 'EADDRINUSE') {
        reject(problem('PORT_USED', `端口 ${options.port} 已被占用。请换一个端口，或自动选择可用端口。`))
      } else {
        reject(problem('LISTEN_FAILED', '无法启动本机代理，请选择其他端口。'))
      }
    }
    server.once('error', fail)
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', fail)
      resolve()
    })
  })
  server.on('error', (error) => console.warn('代理监听异常', getErrorCode(error)))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw problem('NO_ADDRESS', '无法获取代理端口。')
  }
  context.port = address.port
  const sync = createSync(context, options.onExtensionChange)
  server.on('upgrade', (request, client, head) => {
    if (!sync.accept(request, client, head)) handleUpgrade(context, request, client, head)
  })
  let lan: Awaited<ReturnType<typeof openLan>> | undefined
  let lanInspection: ReturnType<typeof createInspection> | undefined
  let identitiesNow: SiteIdentity[] = []
  let eventsNow: ConnectionEvents | undefined
  /** 调用方用完会清空私钥。手机可能稍后才配对，这里保留副本，替换或关闭时清空。 */
  const keepIdentities = (items: SiteIdentity[]) => {
    const next = items.map((item) => ({ ...item, key: Buffer.from(item.key) }))
    for (const item of identitiesNow) item.key.fill(0)
    identitiesNow = next
  }
  const stopLan = () => {
    lan?.close()
    lan = undefined
    lanInspection?.close()
    lanInspection = undefined
  }
  const startLan = async (
    address: string | undefined,
    root: () => Buffer,
    issue?: (address: string) => Promise<{ cert: string; key: Buffer }>
  ) => {
    stopLan()
    if (!address) return
    if (!eventsNow || !identitiesNow.length) throw problem('NO_HTTPS', '请先在「HTTPS 范围」里选择站点。')
    const phone = createInspection({ ...context, phone: true }, identitiesNow, eventsNow)
    lanInspection = phone
    try {
      const service = await openLan(address, context, () => lanInspection, root, issue)
      if (isClosed || lanInspection !== phone) service.close()
      else lan = service
    } catch (error) {
      phone.close()
      if (lanInspection === phone) lanInspection = undefined
      throw error
    }
  }
  const stopHttps = () => {
    if (!inspection && !local) return
    stopLan()
    keepIdentities([])
    eventsNow = undefined
    local?.close()
    local = undefined
    inspection?.close()
    inspection = undefined
    sites = []
    edits.clear()
    if (!isClosed) sync.refresh()
  }
  /** 更新调试范围时保留未移除站点的连接和临时修改。新入口准备好后才替换旧入口。 */
  const startHttps = async (identities: SiteIdentity[], events: ConnectionEvents, project?: URL) => {
    const gateway = project && identities.find((item) => item.site === localSite)
    if (project && !gateway) throw problem('LOCAL_CERT', '缺少本地项目证书。')
    let nextLocal: typeof local
    try {
      if (project && gateway) {
        // 同一本地项目只更新目标地址，避免重新监听时抢占端口导致入口地址变化。
        if (local && new URL(local.target).origin === project.origin) {
          nextLocal = local
          nextLocal.renew(gateway)
          nextLocal.target = project.href
          nextLocal.preview = nextLocal.retarget(project)
        } else nextLocal = await openProject({ context, identity: gateway, events, target: project })
      }
      if (isClosed) throw problem('PROXY_CLOSED', '代理已停止。')
      const upstream = identities.filter((item) => item !== gateway)
      if (nextLocal && upstream.some((item) => item.site === nextLocal?.preview.origin))
        throw problem('SITE_CONFLICT', '本地 HTTPS 地址与选中的站点冲突。')
      if (inspection) inspection.update(upstream)
      else inspection = createInspection(context, upstream, events)
      keepIdentities(upstream)
      eventsNow = events
      lanInspection?.update(upstream)
      const nextSites = upstream.map((item) => item.site)
      if (local !== nextLocal) local?.close()
      local = nextLocal
      if (local) nextSites.push(local.preview.origin)
      edits.retain(nextSites.filter((site) => sites.includes(site)))
      sites = nextSites
      refreshTunnels()
      const renew = (items: SiteIdentity[]) => {
        for (const item of items) {
          if (local && item.site === localSite) local.renew(item)
          else {
            inspection?.renew(item)
            lanInspection?.renew(item)
            keepIdentities(identitiesNow.map((v) => (v.site === item.site ? item : v)))
          }
        }
      }
      return { close: stopHttps, preview: local?.preview, renew }
    } catch (error) {
      if (nextLocal !== local) nextLocal?.close()
      throw error
    }
  }
  /** USB 手机经 adb 接入后与本机程序的来源地址相同，用单独的端口区分，处理方式不变。 */
  const openPhone = () =>
    new Promise<number>((resolve, reject) => {
      if (phonePort) return resolve(phonePort)
      const entry = createEntry((socket) => server.emit('connection', socket))
      entry.maxConnections = limit.proxyConnections
      entry.once('error', () => reject(problem('LISTEN_FAILED', '无法为手机打开本机代理入口。')))
      entry.listen(0, '127.0.0.1', () => {
        const target = entry.address()
        if (isClosed || !target || typeof target === 'string') {
          entry.close()
          return reject(problem('PROXY_CLOSED', '代理已停止。'))
        }
        // 同时打开两次时只保留先完成的入口。
        if (phonePort) entry.close()
        else {
          phoneEntry = entry
          phonePort = target.port
        }
        resolve(phonePort)
      })
    })
  const close = () => {
    if (isClosed) return
    isClosed = true
    phoneEntry?.close()
    // 先停监听及扩展同步，避免撤销 HTTPS 时再次通知浏览器下载即将失效的 PAC。
    server.close()
    sync.close()
    stopHttps()
    for (const socket of sockets) {
      socket.destroy()
    }
    sockets.clear()
    tunnels.clear()
    engine.pages.clear()
    if (!options.engine) engine.close()
  }
  return {
    port: context.port,
    close,
    startHttps,
    startLan,
    openPhone,
    lanState: () => lan?.snapshot() ?? null,
    edits,
    getExtension: sync.getExtension,
    refresh: () => {
      if (syncRules) void syncRules().then(refreshTunnels).catch(close)
      else refreshTunnels()
      sync.refresh()
    }
  }
}

export { openProxy }
