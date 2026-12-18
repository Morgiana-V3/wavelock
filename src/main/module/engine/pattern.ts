/** 将地址、过滤条件编译一次，列表检查和请求转发复用同一份匹配结果。 */
import type { OutgoingHttpHeaders } from 'node:http'
import { limit } from '@/config/limit'
import { parseEndpoint } from '@/module/rule/address'
import { valueOf } from './parse'

type RequestInfo = { url: URL; method: string; headers: OutgoingHttpHeaders; clientIp: string }
type Match = { rest: string; captures?: string[] }
type Pattern = (request: RequestInfo) => Match | undefined
type Filter = (request: RequestInfo) => boolean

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

// 主进程只执行有界的简单正则。嵌套量词、反向引用与断言等复杂表达式保留在原文中。
const expression = (pattern: string) => {
  const source = /^\/(.+)\/(i?)$/.exec(pattern)
  if (!source || source[1].length > 512) return
  const plain = source[1].replace(/\\[^1-9]|\[(?:\\.|[^\]\\])*\]/g, '_')
  if (/[{}|]|\\[1-9]|\(\?|\)[*+?]/.test(plain) || (plain.match(/[*+?]/g)?.length ?? 0) > 2) return
  try {
    return new RegExp(source[1], source[2])
  } catch {
    return
  }
}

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
  const endpoint = authority === '*' ? undefined : parseEndpoint(authority)
  if (!endpoint && (authority !== '*' || stars)) return
  const matchPath = wildcard && path ? glob(path) : undefined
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
    if (search && search !== url.search) return
    const prefix = path ?? '/'
    if (matchPath) {
      if (!matchPath(url.pathname)) return
    } else if (exact) {
      if (url.pathname !== prefix) return
    } else if (
      url.pathname !== prefix &&
      !url.pathname.startsWith(prefix.endsWith('/') ? prefix : prefix + '/')
    )
      return
    return { rest: matchPath ? '' : url.pathname.slice(prefix.length) }
  }
}

const compileFilter = (term: string): Filter | undefined => {
  const value = valueOf(term)
  if (!value || value.length > limit.urlChars) return
  const method = /^(?:m|method):([\w|-]+)$/i.exec(value)
  if (method) {
    const names = new Set(method[1].toUpperCase().split('|'))
    return (request) => names.has(request.method)
  }
  const ip = /^(?:i|ip|clientIp):(.+)$/i.exec(value)
  if (ip) {
    const test = glob(ip[1])
    return ({ clientIp }) => test(clientIp)
  }
  const header = /^(?:reqH|reqHeaders?)\.([\w-]+)(?:=(.*))?$/i.exec(value)
  if (header) {
    const key = header[1].toLowerCase()
    const content = header[2]?.toLowerCase()
    return ({ headers }) =>
      headers[key] !== undefined &&
      (content === undefined || String(headers[key]).toLowerCase().includes(content))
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
  if (!value.includes('*')) return ({ url }) => url.href.includes(value)
  const test = glob(value)
  return ({ url }) => test(url.href) || test(url.host + url.pathname + url.search) || test(url.pathname)
}

export type { RequestInfo, Pattern, Filter, Match }
export { compilePattern, compileFilter, defaultPort }
