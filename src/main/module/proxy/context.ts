/** 请求处理共用的只读代理配置。每次开始一条请求时取最新环境。 */
import type { IncomingMessage } from 'node:http'
import type { RuleEngine } from '@/main/module/engine'
import { inspectRequest, type Matched } from '@/main/module/engine/inspect'
import type { Capture } from '@/main/module/capture'
import { filterHeaders } from '@/main/module/relay'
import { changeOrigin } from '@/tool/address'
import type { Rule } from '@/module/rule'
import { routeFor } from '@/main/module/engine/connection'
import { defaultPort } from '@/main/module/engine/pattern'
import type { ResponseEdit } from '@/module/response'
import { getFields } from './preview'
import { rowStyle } from '../engine/presentation'

type Context = {
  breaks?: import('../debug/break').Breaks
  getDirectory?: () => string | undefined
  phone?: boolean
  /** 请求是否来自 USB 手机的专用入口 */
  isPhone?: (request: IncomingMessage) => boolean
  port: number
  capture: Capture
  engine: RuleEngine
  syncRules?: () => Promise<void>
  getRules: () => Rule[]
  isRecordingAll: () => boolean
  project?: { site: URL; target: URL }
  getSystemPac?: (path: string) => string | undefined
  getBrowserPac?: (path: string) => string | undefined
  /** 没有命中转发或代理规则时使用的上游代理，返回空值表示直连 */
  pickUpstream?: (hostname: string) => string | undefined
  getHttpsSites?: () => string[]
  findEdit?: (url: URL, method: string) => ResponseEdit | undefined
}

type Routed = Matched & Pick<Context, 'pickUpstream'>

/** 代理只接受标准的绝对网址，直接访问监听端口不会进入转发。 */
const parseRequest = (request: IncomingMessage, isUpgrade = false) => {
  const input = request.url ?? ''
  if (!/^http:\/\//i.test(input) && !(isUpgrade && /^ws:\/\//i.test(input))) return
  if (
    input.includes('\\') ||
    input.includes('#') ||
    input.split('://', 2)[1]?.split(/[/?]/, 1)[0].includes('@')
  )
    return
  const url = URL.parse(input)
  if (!url || url.username || url.password || !url.hostname || url.port === '0') return
  if (url.protocol === 'ws:') url.protocol = 'http:'
  return url
}

/** 只有内置的本地 HTTPS 预览入口需要兜底目标。代理请求保留来源，按同一份命中结果转发。 */
const resolveRequest = async (context: Context, request: IncomingMessage, url: URL, body?: string) => {
  if (context.syncRules) await context.syncRules()
  const matched = await inspectRequest(
    context.engine,
    context.getRules(),
    url,
    request.method ?? 'GET',
    request.headers,
    request.socket.remoteAddress,
    body,
    context.getDirectory?.()
  )
  // 规则里的上游 PAC 可能明确要求直连，此时不再套用默认上游。
  const hasPac = matched.hits.some((hit) => hit.name === 'pac')
  const plan = { ...matched, pickUpstream: hasPac ? undefined : context.pickUpstream }
  const project = plan.mapped ? undefined : context.project
  const target = project ? changeOrigin(url, project.target.origin) : url
  const headers = filterHeaders(request.headers, project ? 'mappedRequest' : 'pass')
  if (project && headers.origin === url.origin) headers.origin = target.origin
  if (request.headers.upgrade && request.headers['sec-websocket-protocol'])
    headers['sec-websocket-protocol'] = request.headers['sec-websocket-protocol']
  return { plan, target, headers, project, isMapped: Boolean(project) }
}

const isLoop = (url: URL, plan: Routed, port: number) => {
  const local = (name: string, value: number) =>
    value === port && ['127.0.0.1', 'localhost', '0.0.0.0', '[::1]', '[::ffff:7f00:1]'].includes(name)
  const route = routeFor(url, plan)
  return (
    local(route.hostname, route.port) ||
    (route.optionalHost && local(route.url.hostname, defaultPort(route.url))) ||
    !!(route.via && local(route.via.hostname, route.via.port ?? 80))
  )
}

const begin = (context: Context, request: IncomingMessage, url: URL, plan: Matched) => {
  const { rule } = plan
  const isSelected = url.protocol === 'https:' && request.method !== 'CONNECT'
  if (plan.hidden || (!isSelected && !plan.hits.length && !context.isRecordingAll())) return ''
  const id = context.capture.start({
    style: rowStyle(plan),
    url,
    source: context.phone ? 'phone' : 'proxy',
    isPhone: context.isPhone?.(request),
    method: request.method ?? 'GET',
    type: request.headers['sec-fetch-dest'] ?? '',
    headers: getFields(request.headers)
  })
  if (rule && id) {
    context.capture.mark(id, { kind: rule.action.kind, id: rule.id, ids: plan.ids }, plan.description)
  }
  return id
}

export type { Context }
export { resolveRequest, parseRequest, isLoop, begin }
