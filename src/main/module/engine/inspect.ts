/** 从转发计划提取来源行、命中规则和可以展示的网络摘要。 */
import type { OutgoingHttpHeaders } from 'node:http'
import { formatLine } from '@/module/rule/document'
import type { Rule } from '@/module/rule/dto'
import type { NativeHit } from '@/module/rule/native'
import type { RuleEngine } from './service'
import { applyPac } from './pac'

/** 网络摘要不复制脚本、代理账号、请求头值和模拟正文。 */
const describeHit = (hit: NativeHit) => {
  if (hit.name === 'host') return hit.matcher + (hit.port ? ':' + hit.port : '')
  if (hit.name === 'rule' && hit.url) {
    const target = URL.parse(hit.url)
    if (target && ['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol))
      return target.origin + target.pathname
  }
  return hit.matcher.split('://', 1)[0] || hit.name
}

const inspectRequest = async (
  engine: RuleEngine,
  rules: Rule[],
  url: URL,
  method: string,
  headers: OutgoingHttpHeaders,
  clientIp?: string,
  body?: string,
  directory?: string
) => {
  const address =
    method === 'CONNECT'
      ? 'tunnel://' + url.hostname + ':' + (url.port || 443)
      : String(headers.upgrade).toLowerCase() === 'websocket'
        ? url.href.replace(/^http/, 'ws')
        : url.href
  const plan = await applyPac(
    engine.match({ url: address, method, headers, clientIp, body, directory }),
    address,
    directory
  )
  const { hits } = plan
  const sources = new Set(hits.map((item) => item.raw))
  const matches = rules.filter((item) => item.isEnabled && sources.delete(item.row?.raw ?? formatLine(item)))
  const rule = matches.find((item) => item.row?.raw === hits[0]?.raw) ?? matches[0]
  const ids = matches.map((item) => item.id)
  const mapped = hits.some((item) => item.name === 'host' || item.name === 'rule')
  const summary = hits.map(describeHit)
  if (hits.some((item) => item.name === 'host')) summary.push('Host ' + url.host)
  const description = summary.join(' · ').slice(0, 1024)
  return { ...plan, rule, ids, mapped, description }
}

export type Matched = Awaited<ReturnType<typeof inspectRequest>>
export { inspectRequest }
