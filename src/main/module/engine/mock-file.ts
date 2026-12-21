/** 本地模拟只处理用户选定的资源和内嵌值，原始响应的正文始终保留为字节。 */
import { validateHeaderName, validateHeaderValue, type IncomingHttpHeaders } from 'node:http'
import { limit } from '@/config/limit'
import { mimeOf, readAsset } from './disk'
import type { Plan } from './match'

const render = (data: Buffer, url: URL, method: string) => {
  const query = new Map<string, string[]>()
  for (const [name, value] of url.searchParams) {
    const list = query.get(name) ?? []
    list.push(value)
    query.set(name, list)
  }
  const params = new Map(
    [...query].map(([key, list]) => [key, list.length === 1 ? list[0] : JSON.stringify(list)])
  )
  const parts = new Map([
    ['method', method],
    ['url', url.href],
    ['url.href', url.href],
    ['url.hostname', url.hostname],
    ['url.host', url.host],
    ['url.port', url.port],
    ['url.protocol', url.protocol],
    ['search', url.search],
    ['query', url.search.slice(1)],
    ['pathname', url.pathname],
    ['path', url.pathname + url.search]
  ])
  let size = data.length
  const text = data
    .toString()
    .replace(
      /(\${0,2})(?:\{\{([\w$.-]+)\}\}|\{([\w$.-]+)\})/g,
      (token: string, dollars: string, double: string, single: string) => {
        const key = double ?? single
        let value: string | undefined
        if (!dollars) value = params.get(key)
        else {
          const field = key.replace(/^url\.(?=query|path|search)/, '')
          value = field.startsWith('query.') ? (params.get(field.slice(6)) ?? '') : parts.get(field)
          if (value !== undefined && dollars === '$$') value = encodeURIComponent(value)
        }
        if (value === undefined) return token
        size += Buffer.byteLength(value) - token.length
        if (size > limit.downloadBytes) throw new RangeError('模板结果过大')
        return value
      }
    )
  return Buffer.from(text)
}

const parseRaw = (data: Buffer, inline: boolean) => {
  const headers: IncomingHttpHeaders = Object.create(null)
  const start = data.subarray(0, 256 * 1024).toString('latin1')
  const boundary = /\r?\n\r?\n/.exec(start)
  if (!boundary) {
    if (/^HTTP\//i.test(start)) throw new Error('原始响应缺少空行')
    return { status: 200, headers, data }
  }
  const lines = start.slice(0, boundary.index).split(/\r?\n/)
  const status = /^HTTP\/\d+(?:\.\d+)?\s+([2-5]\d\d)(?:\s|$)/i.exec(lines.shift() ?? '')
  if (!status) throw new Error('原始响应状态行无效')
  for (const line of lines) {
    const index = line.indexOf(':')
    if (index <= 0) throw new Error('原始响应头无效')
    const key = line.slice(0, index).toLowerCase()
    const value = line.slice(index + 1).trim()
    validateHeaderName(key)
    validateHeaderValue(key, value)
    if (key === 'set-cookie') (headers['set-cookie'] ??= []).push(value)
    else headers[key] = headers[key] === undefined ? value : headers[key] + ', ' + value
  }
  // 由本机 HTTP 服务重新计算消息长度和连接属性。
  for (const key of headers.connection?.split(',') ?? []) delete headers[key.trim().toLowerCase()]
  for (const key of [
    'connection',
    'keep-alive',
    'transfer-encoding',
    'content-length',
    'upgrade',
    'trailer',
    'proxy-connection',
    'proxy-authorization',
    'proxy-authenticate',
    'te'
  ])
    delete headers[key]
  if (inline) delete headers['content-encoding']
  return { status: Number(status[1]), headers, data: data.subarray(boundary.index + boundary[0].length) }
}

/** 响应类型确定后再读文件，避免无关的资源缺失中断上游响应。 */
const loadResponseFiles = async (plan: Plan, type: string, directory?: string) => {
  const mime = type.toLowerCase().split(';', 1)[0]
  const actions = plan.actions.slice()
  let remaining: number = limit.downloadBytes
  for (const [index, op] of actions.entries()) {
    if (!op.textFile) continue
    if (
      op.type !== 'trailers' &&
      !mime.includes('html') &&
      !(op.type === 'cssBody' && mime.includes('css')) &&
      !(op.type === 'jsBody' && mime.includes('javascript'))
    )
      continue
    const { data, type: contentType } = await readAsset(directory, op.value, op.rest)
    remaining -= data.length
    if (remaining < 0 || !/^(?:text\/|application\/json)/.test(contentType)) throw new Error('需要文本资源')
    actions[index] = { ...op, value: data.toString() }
  }
  return { ...plan, actions }
}

const mockFile = async (op: Plan['actions'][number], url: URL, method: string, directory?: string) => {
  const asset = op.asset === 'path' ? await readAsset(directory, op.value, op.rest) : undefined
  const raw = asset?.data ?? Buffer.from(op.value)
  if (op.type === 'rawfile') return parseRaw(raw, !asset)
  const data = op.type === 'tpl' ? render(raw, url, method) : raw
  const key = /:\/\/\{([^}]+)\}$/.exec(op.raw)?.[1]
  const type =
    asset?.type ??
    (key ? mimeOf(key) : undefined) ??
    mimeOf(url.pathname) ??
    (/^\s*[\[{]/.test(data.subarray(0, 128).toString()) ? 'application/json' : 'text/html')
  const headers: IncomingHttpHeaders = {
    'content-type': type + (!asset || op.type === 'tpl' ? '; charset=utf-8' : ''),
    'cache-control': 'no-store'
  }
  return { status: 200, headers, data }
}
export { mockFile, loadResponseFiles }
