/** 进入记录前筛选常用协议字段并遮盖结构化数据，正文在加密暂存前先脱敏。 */
import { limit } from '@/config/limit'
import { isIP } from 'node:net'
import type { Fields, PreviewSource, PreviewReason } from '@/type/traffic'

import { privateName, hidden } from '@/tool/sensitive'
import { maskJson } from './json'

const allowedHeaders = new Set([
  'accept',
  'accept-language',
  'cache-control',
  'content-encoding',
  'content-length',
  'content-type',
  'date',
  'expires',
  'pragma',
  'server',
  'vary',
  'user-agent',
  'accept-encoding',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'connection',
  'transfer-encoding',
  'trailer',
  'server-timing',
  'content-digest',
  'digest',
  'x-content-type-options',
  'host',
  'origin',
  'referer',
  'location',
  'etag',
  'last-modified',
  'if-none-match',
  'if-modified-since',
  'if-range',
  'accept-ranges',
  'range',
  'content-range',
  'content-language',
  'age',
  'allow',
  'retry-after',
  'sec-fetch-user',
  'access-control-allow-origin',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-expose-headers',
  'access-control-allow-credentials',
  'access-control-request-method',
  'access-control-request-headers',
  'x-request-id',
  'x-whistle-response-for',
  'x-correlation-id',
  'traceparent',
  'x-requested-with',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform'
])

/** 日志或回显接口可能把整段结构化请求再作为字符串返回。 */
const maskText = (text: string) =>
  text
    .replace(/\bBearer\s+\S+/gi, hidden)
    .replace(
      /(\b[\w-]{0,36}(?:token|password|secret|session|authorization|api[-_]?key|cookie)[\w-]{0,36}["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^&,\s}\]]+)/gi,
      '$1' + hidden
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, hidden)
    .replace(/\b(?:1[3-9]\d{9}|\d{17}[\dXx])\b/g, hidden)

/** JSON 字符串可能再次包裹一层对象，例如表单参数里的 payload。 */
const maskValue = (value: string, layer = 0): string => {
  if (layer < 3 && /^\s*[\[{"\uFEFF]/.test(value)) {
    try {
      return maskJson(value, (child) => maskValue(child, layer + 1))
    } catch {
      if (privateName.test(value) && /^\s*[\[{]/.test(value)) return hidden
    }
  }
  return maskText(value)
}

/** 只重写被遮盖的值，保留 ?import、重复键、空参数及原来的百分号编码。 */
const maskPairs = (raw: string) =>
  raw
    .split('&')
    .map((pair) => {
      const item = new URLSearchParams(pair).entries().next().value
      if (!item) return pair
      const [name, value] = item
      const safe = privateName.test(name) ? hidden : maskValue(value)
      if (safe === value) return pair
      return pair.split('=', 1)[0] + '=' + encodeURIComponent(safe)
    })
    .join('&')

const maskAddress = (source: URL) => {
  const url = new URL(source.origin)
  url.pathname = maskText(source.pathname)
  url.search = maskPairs(source.search.slice(1))
  return url.href.slice(0, limit.urlChars)
}

const maskHeader = (key: string, text: string) => {
  if (key === 'x-whistle-response-for') return text.split(',').every((ip) => isIP(ip.trim())) ? text : hidden
  if (key === 'referer' || key === 'location' || key === 'origin') {
    const url = URL.parse(text, 'https://relative.invalid')
    if (url && ['http:', 'https:'].includes(url.protocol) && text !== 'null') {
      const safe = maskAddress(url)
      return url.origin === 'https://relative.invalid' ? safe.slice(url.origin.length) : safe
    }
    return text === 'null' ? text : hidden
  }
  return maskText(text)
}

/** 不把未知标头值或认证信息写入记录，前台仍可查看省略了哪些名称。 */
const getHeaders = (fields: Fields) => {
  const result: Fields = {}
  for (const [name, value] of Object.entries(fields)) {
    const key = name.toLowerCase()
    if (allowedHeaders.has(key)) {
      const safe = maskHeader(key, value)
      result[key] = safe.length > 4096 ? safe.slice(0, 4096) + '…' : safe
    }
  }
  return result
}
const omittedHeaders = (fields: Fields) =>
  Object.keys(fields)
    .map((name) => name.toLowerCase())
    .filter((name) => !allowedHeaders.has(name))

const reasons: Record<PreviewReason, string> = {
  large: '正文超过预览上限',
  unavailable: '浏览器未保留正文',
  binary: '此类型不提供正文预览',
  encoding: '无法解码正文',
  evicted: '已释放较早的正文预览',
  invalid: 'JSON 格式无效，已隐藏敏感内容',
  storage: '暂存正文读取失败'
}

type Sanitized = { body: PreviewSource; isJson?: boolean }

const sanitize = (input: PreviewSource, mime: string): Sanitized => {
  if (typeof input !== 'string' || !input) return { body: input }
  if (Buffer.byteLength(input) > limit.previewBytes) return { body: { reason: 'large' } }
  const text = input.replace(/^\uFEFF/, '')
  const type = mime.toLowerCase()
  if (/^\s*[\[{"]/.test(text) || type.includes('json')) {
    try {
      return { body: maskJson(text, maskValue), isJson: true }
    } catch {
      // 保护不完整的敏感字段，普通文本和脚本仍可查看。
      if ((type.includes('json') || /^\s*[\[{]/.test(text)) && privateName.test(text))
        return { body: { reason: 'invalid' } }
    }
  }
  if (type.includes('application/x-www-form-urlencoded')) return { body: maskPairs(text) }
  if (!type || /^text\/|javascript|xml|json|ecmascript/.test(type)) return { body: maskText(text) }
  return { body: { reason: 'binary' } }
}

const describe = (body: PreviewSource) =>
  typeof body === 'string' ? body : 'image' in body ? '图片预览仅在工作台显示' : reasons[body.reason]
const getPreview = (body: PreviewSource, mime: string) => describe(sanitize(body, mime).body)

export const privacy = { maskAddress, maskText, getHeaders, omittedHeaders, getPreview, sanitize, describe }
