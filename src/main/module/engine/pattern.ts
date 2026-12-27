/** 将地址、过滤条件编译一次，列表检查和请求转发复用同一份匹配结果。 */
import type { OutgoingHttpHeaders } from 'node:http'
import { Script } from 'node:vm'
import { networkInterfaces } from 'node:os'
import { limit } from '@/config/limit'
import { parseEndpoint } from '@/module/rule/address'
import { valueOf } from './parse'

type RequestInfo = {
  url: URL
  method: string
  headers: OutgoingHttpHeaders
  clientIp: string
  body?: string
  response?: { status: number; headers: OutgoingHttpHeaders; serverIp?: string }
}
type Match = { rest: string; query?: string; captures?: string[] }
type Pattern = (request: RequestInfo) => Match | undefined
type Filter = ((request: RequestInfo) => boolean) & { stage?: 'body' | 'response' }

/** 按固定片段顺序匹配星号，避免将长串星号编译为回溯正则。 */
const glob = (pattern: string) => {
  const parts = pattern.split(/\*+/)
  const first = parts.shift()!
  const last = parts.pop() ?? ''
  return (value: string) => {
    if (!pattern.includes('*')) return value === first
    if (!value.startsWith(first) || !value.endsWith(last)) return false
    let offset = first.length
    for (const part of parts) {
      const pos = value.indexOf(part, offset)
      if (pos < 0) return false
      offset = pos + part.length
    }
    return offset <= value.length - last.length
  }
}

// 在单独的正则执行上下文限定复杂表达式的耗时，不执行规则里的任意代码。
const expression = (pattern: string) => {
  const source = /^\/(.+)\/([iugms]*)$/.exec(pattern)
  if (!source || source[1].length > 1024) return
  try {
    const re = new RegExp(source[1], source[2].replace('g', ''))
    const exec = (value: string) => {
      try {
        return matcher.runInNewContext({ re, value }, { timeout: limit.ruleMs }) as RegExpExecArray | null
      } catch {
        return null
      }
    }
    return { exec, test: (value: string) => !!exec(value) }
  } catch {
    return
  }
}

const matcher = new Script('re.exec(value)')
const escape = (part: string) => part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
const wildcardPart = (value: string, mode: 'host' | 'path' | 'search') =>
  value
    .split(/(\*+)/)
    .map((part, i) => {
      if (i % 2 === 0) return escape(part)
      if (mode === 'host') return part.length === 1 ? '([^.\\/]+)' : '([^/]+?)'
      if (mode === 'search') return part.length === 1 ? '([^&]*)' : '(.*)'
      return part.length === 1 ? '([^/?]*)' : part.length === 2 ? '([^?]*)' : '(.*)'
    })
    .join('')

const defaultPort = (url: URL) =>
  Number(url.port || (/^(?:https|wss|tunnel):$/.test(url.protocol) ? 443 : 80))
const compilePattern = (source: string): Pattern | undefined => {
  if (source.length > limit.urlChars) return
  if (source.startsWith('/')) {
    const regex = expression(source)
    if (!regex) return
    return ({ url }) => {
      if (url.href.length > limit.urlChars) return
      const captures = regex.exec(url.href)
      if (captures) return { rest: '', captures }
    }
  }
  const exact = source.startsWith('$')
  const wildcard = source.startsWith('^')
  const parts = /^(?:(https?|wss?|tunnel):\/\/)?(\*{1,3}\.)?([^/?]+)(\/[^?]*)?(\?.*)?$/i.exec(
    source.replace(/^[$^]/, '')
  )
  if (!parts) return
  const [, scheme, stars, authority, path, search] = parts
  if (wildcard || (authority !== '*' && authority.includes('*'))) {
    const port = /:(\d+)$/.exec(authority)
    const name = authority.replace(/:\d+$/, '')
    const host =
      name === '*' && !stars
        ? '([^/]+)'
        : (stars === '***.' ? '(?:(.+?)\\.)?' : wildcardPart(stars ?? '', 'host')) +
          wildcardPart(name, 'host')
    const tail = path?.endsWith('$') || search?.endsWith('$')
    const expr =
      '^' +
      host +
      wildcardPart((path ?? '').replace(/\$$/, ''), 'path') +
      wildcardPart((search ?? '').replace(/\$$/, ''), 'search') +
      (tail ? '$' : '(?=[/?]|$)')
    const regex = expression('/' + expr + '/i')
    if (!regex) return
    return ({ url, method }) => {
      if (
        (scheme && url.protocol !== scheme.toLowerCase() + ':') ||
        (port && defaultPort(url) !== Number(port[1]))
      )
        return
      if (method === 'CONNECT' && (search || (path && path !== '/'))) return
      const input = url.hostname + url.pathname + url.search
      const hit = regex.exec(input)
      if (!hit) return
      // 捕获型模式只向目标传递显式引用的内容，普通路径才自动续接后缀。
      return { captures: Array.from(hit), rest: '' }
    }
  }
  const endpoint = authority === '*' ? undefined : parseEndpoint(authority)
  if (!endpoint && (authority !== '*' || stars)) return
  const protocol = scheme && scheme.toLowerCase() + ':'
  return ({ url, method }) => {
    if (protocol && protocol !== url.protocol) return
    if (endpoint) {
      if (endpoint.port && defaultPort(url) !== endpoint.port) return
      const host = url.hostname.toLowerCase()
      if (host === endpoint.hostname) {
        if (stars && stars !== '***.') return
      } else {
        if (!stars || !host.endsWith('.' + endpoint.hostname)) return
        if (stars === '*.' && host.slice(0, -endpoint.hostname.length - 1).includes('.')) return
      }
    }
    if (method === 'CONNECT') return search || exact || (path && path !== '/') ? undefined : { rest: '' }
    if (search && (exact ? search !== url.search : !url.search.startsWith(search))) return
    const prefix = path ?? '/'
    if (exact || search) {
      if (url.pathname !== prefix) return
    } else if (
      url.pathname !== prefix &&
      !url.pathname.startsWith(prefix.endsWith('/') ? prefix : prefix + '/')
    )
      return
    return { rest: url.pathname.slice(prefix.length), query: url.search.slice(search?.length ?? 1) }
  }
}

// host= 只检查 host 规则选中的目标，普通地址过滤仍检查 URL。
const compileHostFilter = (term: string) => {
  const value = valueOf(term).slice(5)
  const negative = value.startsWith('!')
  const raw = negative ? value.slice(1) : value
  if (!raw) return
  if (raw.startsWith('/')) {
    const regex = expression(raw)
    if (!regex) return
    return (host: string) => regex.test(host) !== negative
  }
  const name = raw.toLowerCase()
  if (name === '<local>') {
    const local = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0'])
    for (const items of Object.values(networkInterfaces())) {
      for (const item of items ?? []) local.add(item.address.toLowerCase())
    }
    return (host: string) => local.has(host.replace(/^\[|\]$/g, '')) !== negative
  }
  return (host: string) => (name.endsWith(':') ? host.startsWith(name) : host === name) !== negative
}

const compileFilter = (term: string): Filter | undefined => {
  const value = valueOf(term)
  if (!value || value.length > limit.urlChars) return
  const condition =
    /^(m|method|i|ip|clientIp|serverIp|b|body|s|statusCode|chance|(?:reqH|reqHeaders?|resH|resHeaders?)\.[\w-]+)(?:[:=](.*))?$/i.exec(
      value
    )
  if (condition) {
    const key = condition[1].toLowerCase()
    const raw = condition[2] ?? ''
    const regex = raw.startsWith('/') ? expression(raw) : undefined
    if (raw.startsWith('/') && !regex) return
    const test = (item: unknown, exact = false) => {
      if (item === undefined) return false
      const str = String(item)
      if (regex) return regex.test(str)
      if (exact) return raw.split('|').some((v) => v.toLowerCase() === str.toLowerCase())
      return str.toLowerCase().includes(raw.toLowerCase())
    }
    if (key === 'chance') return () => Math.random() < Number(raw)
    if (key === 'm' || key === 'method')
      return (r) => (regex ? regex.test(r.method) : r.method === raw.toUpperCase())
    if (key === 'clientip' || key === 'i' || key === 'ip') {
      const matches = glob(raw)
      return (r) => (regex ? test(r.clientIp) : matches(r.clientIp))
    }
    if (key === 'b' || key === 'body')
      return Object.assign((r: RequestInfo) => test(r.body), { stage: 'body' as const })
    const name = key.split('.')[1]
    if (key.startsWith('req')) return (r) => test(r.headers[name])
    return Object.assign(
      (r: RequestInfo) => {
        if (key === 'serverip') return test(r.response?.serverIp, true)
        return name ? test(r.response?.headers[name]) : test(r.response?.status, true)
      },
      { stage: 'response' as const }
    )
  }
  if (/^\/.+\/i?$/.test(value)) {
    const regex = expression(value)
    if (!regex) return
    return ({ url }) => url.href.length <= limit.urlChars && regex.test(url.href)
  }
  if (
    /^[\w.-]+[:.]/.test(value) &&
    !/^(?:https?|wss?):\/\//i.test(value) &&
    /[:=]/.test(value) &&
    !/^[^/]+:\d+(?:\/|$)/.test(value)
  )
    return
  // 地址过滤和普通规则一样从主机开始。*/shared/* 只匹配根目录下的 shared。
  const path = value.indexOf('/', value.indexOf('://') < 0 ? 0 : value.indexOf('://') + 3)
  const match = compilePattern(
    path >= 0 && value.slice(path).includes('*') && !/^[$^]/.test(value) ? '^' + value : value
  )
  return match && ((request) => !!match(request))
}

export type { RequestInfo, Pattern, Filter, Match }
export { compilePattern, compileFilter, compileHostFilter, defaultPort }
