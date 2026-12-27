/** 每个请求生成独立的执行计划。预览只返回命中摘要，不建立连接或运行转发操作。 */
import type { OutgoingHttpHeaders } from 'node:http'
import type { NativeHit, Inspection } from '@/module/rule/native'
import { parseEndpoint } from '@/module/rule/address'
import type { Line, Operation } from './compile'
import type { Match, RequestInfo } from './pattern'

type Query = Inspection & {
  directory?: string
  headers?: OutgoingHttpHeaders
  clientIp?: string
  body?: string
  response?: RequestInfo['response']
}
type Action = Operation & {
  hit: NativeHit
  props: Set<string>
  rest: string
  /** 换成任意网站也会命中，例如 * 开头的规则 */
  isWide?: () => boolean
}
const multiple = new Set([
  '%',
  'tlsOptions',
  'style',
  'reqHeaders',
  'resHeaders',
  'enable',
  'disable',
  'urlParams',
  'pathReplace',
  'headerReplace',
  'resMerge',
  'reqMerge',
  'reqReplace',
  'resReplace',
  'reqCookies',
  'resCookies',
  'trailers',
  'delete'
])

const destination = (op: Operation, source: URL, match: Match) => {
  const protocol = op.type === 'inherit' ? source.protocol : op.type + ':'
  const address = protocol + '//' + op.value
  const target = URL.parse(
    match.captures ? address.replace(/\$(\d)/g, (_, n) => match.captures?.[Number(n)] ?? '') : address
  )
  if (!target || target.username || target.password || !target.hostname) return
  if (match.rest) target.pathname = target.pathname.replace(/\/$/, '') + '/' + match.rest.replace(/^\//, '')
  if (match.query) {
    const join = target.search && !match.query.startsWith('&') ? '&' : ''
    target.search += join + match.query
  }
  return target.href
}

/** 先按原始条件和操作排除候选，再决定每种协议的首个命中项。 */
const chooseActions = (candidates: Action[]) => {
  const patterns = new Set<string>()
  const operations = new Set<string>()
  const ignored = new Set<string>()
  const retained = new Set<string>()
  for (const { type, value } of candidates) {
    if (type !== 'skip' && type !== 'ignore') continue
    if (type === 'skip' && value.startsWith('pattern=')) patterns.add(value.slice(8))
    else if (type === 'skip' && value.startsWith('operation=')) operations.add(value.slice(10))
    else
      for (const name of value.split(/[|&]/)) {
        if (name.startsWith('-')) retained.add(name.slice(1))
        else ignored.add(name)
      }
  }
  const available = candidates.filter(({ type, name, raw, hit }) => {
    if (type === 'skip' || type === 'ignore' || patterns.has(hit.pattern) || operations.has(raw)) return false
    if (
      !retained.has(type) &&
      !retained.has(name) &&
      (ignored.has('*') || ignored.has(name) || ignored.has(type))
    )
      return false
    return true
  })
  const host = available.find((op) => op.type === 'host')?.hit.matcher.slice('host://'.length)
  const seen = new Set<string>()
  return available.filter(({ type, name, hook, matchHost }) => {
    if (matchHost && (!host || !matchHost(host))) return false
    const key = type === 'plugin' && hook?.native ? 'plugin.' + hook.name : name
    if (seen.has(key) && !multiple.has(name)) return false
    seen.add(key)
    return true
  })
}

/** 用一个不存在的网站再匹配一次，判断规则是否针对当前网站。 */
const probeOf = (request: RequestInfo): RequestInfo => {
  const url = new URL(request.url.protocol + '//wavelock-probe.invalid/wavelock-probe')
  return { ...request, url, headers: { ...request.headers, host: url.host } }
}

type Collected = { actions: Action[]; excluded: boolean; needsBody: boolean; needsResponse: boolean }
const collect = (lines: Line[], request: RequestInfo): Collected => {
  const actions: Action[] = []
  let excluded = false
  let needsBody = false,
    needsResponse = false
  for (const { row, patterns, include, exclude, operations, props } of lines) {
    let match: Match | undefined
    let pattern = ''
    let matched: (typeof patterns)[number] | undefined
    for (const item of patterns) {
      match = item.match(request)
      if (!match) continue
      pattern = item.raw
      matched = item
      break
    }
    if (!match) continue
    const filters = [...include, ...exclude]
    if (request.body === undefined && filters.some((f) => f.stage === 'body')) {
      needsBody = true
      continue
    }
    if (!request.response && filters.some((f) => f.stage === 'response')) {
      needsResponse = true
      continue
    }
    if (include.length && !include.some((check) => check(request))) continue
    if (exclude.some((check) => check(request))) {
      excluded = true
      continue
    }
    const isWide = () => {
      const probe = probeOf(request)
      return !!matched?.match(probe) && (!include.length || include.some((check) => check(probe)))
    }
    for (const original of operations) {
      if (original.group) {
        const nested = collect(original.group, request)
        needsBody ||= nested.needsBody
        if (original.type === 'resRules' && !request.response) {
          needsResponse = true
          // 保留来源行，让只记录命中规则的模式也能关联响应阶段的操作。
          actions.push({
            ...original,
            props,
            rest: match.rest,
            isWide,
            hit: { name: original.name, pattern, raw: row.raw, matcher: original.raw }
          })
          continue
        }
        needsResponse ||= nested.needsResponse
        excluded ||= nested.excluded
        for (const action of nested.actions)
          actions.push({
            ...action,
            hit: { ...action.hit, raw: row.raw },
            isWide: () => isWide() && action.isWide?.() !== false
          })
        continue
      }
      const op =
        match.captures &&
        (original.name !== 'rule' || original.type === 'locationHref') &&
        original.type !== 'pac' &&
        !original.hook &&
        !original.type.endsWith('Replace')
          ? {
              ...original,
              value: original.value.replace(/\$(\d)/g, (_, n) => match?.captures?.[Number(n)] ?? '')
            }
          : original
      const hit: NativeHit = { name: op.name, pattern, raw: row.raw, matcher: op.raw }
      if (op.type === 'host') {
        const entry = parseEndpoint(op.value)!
        hit.matcher = 'host://' + entry.hostname
        if (entry.port) hit.port = String(entry.port)
      } else if (
        op.name === 'rule' &&
        ['http', 'https', 'ws', 'wss', 'tunnel', 'inherit'].includes(op.type)
      ) {
        hit.url = destination(op, request.url, match)
        if (!hit.url) continue
      }
      actions.push({ ...op, hit, props, rest: match.rest, isWide })
    }
  }
  return { actions: chooseActions(actions), excluded, needsBody, needsResponse }
}

const resolve = (lines: Line[], query: Query) => {
  const url = new URL(query.url)
  const request = {
    body: query.body,
    response: query.response,
    url,
    method: query.method.toUpperCase(),
    headers: { ...query.headers, host: url.host },
    clientIp: query.clientIp ?? '127.0.0.1'
  }
  const { actions, excluded, needsBody, needsResponse } = collect(lines, request)
  const target = actions.find((op) => op.hit.url)?.hit.url
  if (target) {
    const finalUrl = new URL(target)
    const final = collect(lines, {
      ...request,
      url: finalUrl,
      headers: { ...request.headers, host: finalUrl.host }
    })
    // URL 改写后按实际目标选择主机和上游，避免沿用来源域名的代理。
    for (const name of ['host', 'proxy', 'pac']) {
      const index = actions.findIndex((op) => op.name === name)
      if (index >= 0) actions.splice(index, 1)
      const mapped = final.actions.find((op) => op.name === name)
      if (mapped) actions.push(mapped)
    }
  }
  const flags = (type: string) =>
    new Set(actions.filter((op) => op.type === type).flatMap((op) => op.value.split('|')))
  const enabled = flags('enable')
  const disabled = flags('disable')
  const host = actions.find((op) => op.type === 'host')
  const proxy = actions.find((op) => op.name === 'proxy') ?? actions.find((op) => op.type === 'pac')
  const flag = (name: string) =>
    !disabled.has(name) && (enabled.has(name) || !!proxy?.props.has(name) || !!host?.props.has(name))
  const proxyHostOnly = flag('proxyHostOnly')
  const proxyFirst = flag('proxyFirst')
  const selected = actions.filter((action) => {
    if (action === host) return !(proxy && proxyFirst)
    if (action === proxy) return host ? proxyFirst || proxyHostOnly || flag('proxyHost') : !proxyHostOnly
    if (action.type === 'pac') return false
    return true
  })
  const hidden = (!disabled.has('hide') && enabled.has('hide')) || (excluded && !selected.length)
  const tunnel = disabled.has('capture') || disabled.has('intercept') || disabled.has('https')
  const hits = selected.filter((act) => act.type !== '%').map((act) => act.hit)
  const responseActions = (response: NonNullable<RequestInfo['response']>): Action[] =>
    resolve(lines, { ...query, response }).actions
  return {
    hits,
    request: { url: query.url, method: request.method, headers: request.headers },
    response: query.response,
    clientIp: request.clientIp,
    directory: query.directory,
    actions: selected,
    hidden,
    tunnel,
    proxyHostOnly,
    flags: flag,
    needsBody,
    needsResponse,
    responseActions,
    autoHttp: !disabled.has('auto2http')
  }
}

export type Plan = ReturnType<typeof resolve>
export type { Query }
export { resolve }
