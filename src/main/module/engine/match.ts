/** 每个请求生成独立的执行计划。预览只返回命中摘要，不建立连接或运行转发操作。 */
import type { OutgoingHttpHeaders } from 'node:http'
import type { NativeHit, Inspection } from '@/module/rule/native'
import { parseEndpoint } from '@/module/rule/address'
import type { Line, Operation } from './compile'
import type { Match, RequestInfo } from './pattern'

type Query = Inspection & { headers?: OutgoingHttpHeaders; clientIp?: string }
type Action = Operation & { hit: NativeHit; props: Set<string> }
const multiple = new Set(['reqHeaders', 'resHeaders', 'enable', 'disable', 'ignore', 'urlParams', 'resMerge'])

const destination = (op: Operation, source: URL, match: Match) => {
  const address = op.type + '://' + op.value
  const target = URL.parse(
    match.captures ? address.replace(/\$(\d)/g, (_, n) => match.captures?.[Number(n)] ?? '') : address
  )
  if (!target || target.username || target.password || !target.hostname) return
  if (match.rest) target.pathname = target.pathname.replace(/\/$/, '') + '/' + match.rest.replace(/^\//, '')
  if (source.search) target.search += (target.search ? '&' : '?') + source.search.slice(1)
  return target.href
}

const collect = (lines: Line[], request: RequestInfo) => {
  const actions: Action[] = []
  const seen = new Set<string>()
  let excluded = false
  for (const { row, patterns, include, exclude, operations, props } of lines) {
    let match: Match | undefined
    let pattern = ''
    for (const item of patterns) {
      match = item.match(request)
      if (!match) continue
      pattern = item.raw
      break
    }
    if (!match || (include.length && !include.some((check) => check(request)))) continue
    if (exclude.some((check) => check(request))) {
      excluded = true
      continue
    }
    for (const op of operations) {
      if (seen.has(op.name) && !multiple.has(op.name)) continue
      const hit: NativeHit = { name: op.name, pattern, raw: row.raw, matcher: op.raw }
      if (op.type === 'host') {
        const entry = parseEndpoint(op.value)!
        hit.matcher = 'host://' + entry.hostname
        if (entry.port) hit.port = String(entry.port)
      } else if (op.name === 'rule' && ['http', 'https', 'ws', 'wss', 'tunnel'].includes(op.type)) {
        hit.url = destination(op, request.url, match)
        if (!hit.url) continue
      }
      actions.push({ ...op, hit, props })
      seen.add(op.name)
    }
  }
  return { actions, excluded }
}

const resolve = (lines: Line[], query: Query) => {
  const url = new URL(query.url)
  const { actions, excluded } = collect(lines, {
    url,
    method: query.method.toUpperCase(),
    headers: { ...query.headers, host: url.host },
    clientIp: query.clientIp ?? '127.0.0.1'
  })
  const flags = (type: string) =>
    new Set(actions.filter((op) => op.type === type).flatMap((op) => op.value.split('|')))
  const ignored = flags('ignore')
  const enabled = ignored.has('enable') || ignored.has('*') ? new Set<string>() : flags('enable')
  const disabled = ignored.has('disable') || ignored.has('*') ? new Set<string>() : flags('disable')
  const active = actions.filter((op) => !ignored.has(op.name) && !ignored.has(op.type) && !ignored.has('*'))
  const host = active.find((op) => op.type === 'host')
  const proxy = active.find((op) => op.type === 'proxy')
  const flag = (name: string) => !disabled.has(name) && (enabled.has(name) || !!proxy?.props.has(name))
  const proxyHostOnly = flag('proxyHostOnly')
  const proxyFirst = flag('proxyFirst')
  const selected = active.filter((action) => {
    if (action === host) return !(proxy && proxyFirst)
    if (action === proxy) return host ? proxyFirst || proxyHostOnly || flag('proxyHost') : !proxyHostOnly
    return true
  })
  const hidden = (!disabled.has('hide') && enabled.has('hide')) || (excluded && !selected.length)
  const tunnel = disabled.has('capture') || disabled.has('intercept') || disabled.has('https')
  const hits = selected.map((act) => act.hit)
  return { hits, actions: selected, hidden, tunnel, proxyHostOnly, autoHttp: !disabled.has('auto2http') }
}

export type Plan = ReturnType<typeof resolve>
export type { Query }
export { resolve }
