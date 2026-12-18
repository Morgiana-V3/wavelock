/** 将表单中的域名、端口和路径拆开。域名不写协议时匹配 HTTP 与 HTTPS。 */
import { limit } from '@/config/limit'

type Endpoint = {
  hostname: string
  port?: number
}

type Pattern = Endpoint & {
  protocol: string
  wildcard: '' | '*.' | '**.'
  site: string
  pathname: string
}

const validName = (name: string) => {
  if (/^\[[a-f0-9:]+\]$/i.test(name)) return true
  return (
    name.length <= 253 &&
    name.split('.').every((part) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(part))
  )
}

/** 解析不带路径的主机和可选端口。 */
const parseEndpoint = (text: string): Endpoint | undefined => {
  const match = /^(\[[a-f0-9:]+\]|[^:/\\?#@\s]+)(?::(\d{1,5}))?$/i.exec(text.trim())
  if (!match || text.includes('%') || /[\u0000-\u001f]/.test(text)) return
  const port = match[2] ? Number(match[2]) : undefined
  if (port !== undefined && (port < 1 || port > 65535)) return
  const url = URL.parse('http://' + match[1])
  if (!url || !validName(url.hostname)) return
  if (/^[\d.]+$/.test(url.hostname) && match[1] !== url.hostname) return
  return { hostname: url.hostname, port }
}

/** 解析来源，禁止保存查询参数、用户信息以及目录跳转。 */
const parsePattern = (text: string): Pattern | undefined => {
  const value = text.trim()
  if (!value || value.length > limit.urlChars || /[?#\\\s]/.test(value)) return
  const match = /^(?:(https?):\/\/)?(\*\*?\.|)([^/]+)(\/.*)?$/i.exec(value)
  if (!match) return
  const protocol = match[1]?.toLowerCase() ?? ''
  const wildcard = match[2] as Pattern['wildcard']
  const endpoint = parseEndpoint(match[3])
  if (!endpoint || (wildcard && (/^[\d.]+$/.test(endpoint.hostname) || endpoint.hostname.startsWith('['))))
    return
  const path = match[4] ?? '/'
  if (path.startsWith('//') || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) return
  if (path.includes('*') && !/^\/[^*]*\*$/.test(path)) return
  const pathname = new URL(path, 'https://localhost').pathname
  const prefix = protocol ? protocol + '://' : ''
  if ((protocol === 'http' && endpoint.port === 80) || (protocol === 'https' && endpoint.port === 443))
    endpoint.port = undefined
  const port = endpoint.port ? ':' + endpoint.port : ''
  return { ...endpoint, protocol, wildcard, site: prefix + wildcard + endpoint.hostname + port, pathname }
}

/** 将维护人员填写的开发服务地址规范化为完整的基础网址。 */
const parseDestination = (text: string) => {
  const value = text.trim()
  const input = /^https?:\/\//i.test(value) ? value : 'http://' + value
  const pattern = parsePattern(input)
  if (!pattern || pattern.wildcard || pattern.pathname.includes('*')) return
  const url = URL.parse(input)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return
  return url
}

/** 合并端点，未指定端口时自动继承原有端口。 */
const formatEndpoint = (value: Endpoint) => value.hostname + (value.port ? ':' + value.port : '')

export type { Endpoint, Pattern }
export { parseEndpoint, parsePattern, parseDestination, formatEndpoint }
