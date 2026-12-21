/** 仅在规则中读取内联字段或同一份原文的值。所有报文头都先检查名称和内容。 */
import {
  validateHeaderName,
  validateHeaderValue,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders
} from 'node:http'
import type { Plan } from './match'
import { limit } from '@/config/limit'
import { replaceText } from './replace'
import { isIP } from 'node:net'

const readObject = (text: string): Record<string, unknown> => {
  if (!text.trimStart().startsWith('{')) {
    if (/^[^:=\r\n]+:(?:\s|$)/.test(text.trimStart())) {
      const entries = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const index = line.indexOf(':')
          if (index <= 0) throw new Error('需要键值对')
          return [line.slice(0, index).trim(), line.slice(index + 1).trim()]
        })
      return Object.fromEntries(entries)
    }
    return Object.fromEntries(new URLSearchParams(text))
  }
  const data = JSON.parse(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('需要一个 JSON 对象')
  return data
}

const types: Record<string, string> = {
  json: 'application/json',
  text: 'text/plain',
  html: 'text/html',
  js: 'application/javascript',
  xml: 'application/xml',
  css: 'text/css',
  form: 'application/x-www-form-urlencoded'
}
const protectedFields = new Set([
  'transfer-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'upgrade',
  'te',
  'trailer'
])

const applyCache = (headers: OutgoingHttpHeaders, value: string) => {
  const seconds = Number(value)
  if (seconds === 0 || value === 'reserve') return
  if (seconds > 0) {
    headers['cache-control'] = 'max-age=' + seconds
    headers.expires = new Date(Date.now() + seconds * 1000).toUTCString()
    delete headers.pragma
  } else {
    headers['cache-control'] = value === 'no-store' ? 'no-store' : 'no-cache'
    headers.pragma = 'no-cache'
    headers.expires = new Date(0).toUTCString()
  }
}

const updateHeaders = (
  headers: IncomingHttpHeaders | OutgoingHttpHeaders,
  plan: Plan,
  side: 'req' | 'res'
) => {
  for (const op of plan.actions.slice().reverse()) {
    if (side === 'req' && op.type === 'forwardedFor') {
      const address = isIP(op.value) ? op.value : plan.clientIp.replace(/^::ffff:(?=\d+\.)/i, '')
      if (isIP(address)) headers['x-forwarded-for'] = address
    }
    if (side === 'req' && op.type === 'auth') {
      // 2.9.85 对内联值直接编码，不会为单独的用户名补冒号。
      headers.authorization = 'Basic ' + Buffer.from(op.value).toString('base64')
    }
    if (side === 'req' && (op.type === 'ua' || op.type === 'referer')) {
      const name = op.type === 'ua' ? 'user-agent' : 'referer'
      const value = op.value.trim()
      validateHeaderValue(name, value)
      headers[name] = value
    }
    if (side === 'res' && op.type === 'cache') applyCache(headers, op.value.toLowerCase())
    if (side === 'res' && op.type === 'responseFor')
      headers['x-whistle-response-for'] = op.value
        .split(',')
        .map((ip) => ip.trim())
        .join(',')
    if (op.type === side + 'Charset') {
      headers['content-type'] =
        String(headers['content-type'] ?? 'text/plain').split(';')[0] + '; charset=' + op.value
    }
    if (op.type === 'delete' && op.value.startsWith(side + 'Headers.')) {
      const key = op.value.slice(side.length + 8).toLowerCase()
      if (!protectedFields.has(key)) delete headers[key]
    }
    if (op.type === side + 'Cors') {
      const props = op.value === '*' ? { origin: '*' } : readObject(op.value)
      if (side === 'req') {
        if (props.origin) headers.origin = String(props.origin)
      } else {
        for (const [key, suffix] of Object.entries({
          origin: 'allow-origin',
          methods: 'allow-methods',
          headers: 'allow-headers',
          credentials: 'allow-credentials',
          maxAge: 'max-age',
          exposeHeaders: 'expose-headers'
        })) {
          if (props[key] !== undefined) headers['access-control-' + suffix] = String(props[key])
        }
      }
    }
    if (op.type === side + 'Cookies') {
      const fields = readObject(op.value)
      if (side === 'req') {
        const cookies = new Map<string, string>()
        for (const pair of String(headers.cookie ?? '').split(/;\s*/)) {
          const index = pair.indexOf('=')
          if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1))
        }
        for (const [key, value] of Object.entries(fields)) cookies.set(key, encodeURIComponent(String(value)))
        headers.cookie = [...cookies].map(([k, v]) => k + '=' + v).join('; ')
      } else {
        let cookies = [...(headers['set-cookie'] ?? [])]
        for (const [key, value] of Object.entries(fields)) {
          validateHeaderName(key)
          const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : { value }
          const line = [key + '=' + encodeURIComponent(String(v.value ?? ''))]
          for (const field of ['path', 'domain', 'maxAge', 'sameSite', 'expires'])
            if (v[field] !== undefined)
              line.push((field === 'maxAge' ? 'Max-Age' : field) + '=' + String(v[field]))
          if (v.secure) line.push('Secure')
          if (v.httpOnly) line.push('HttpOnly')
          cookies = cookies.filter((c) => !c.startsWith(key + '='))
          cookies.push(line.join('; '))
        }
        headers['set-cookie'] = cookies
      }
    }
    if (op.type === side + 'Type') {
      const value = Object.hasOwn(types, op.value) ? types[op.value] + '; charset=utf-8' : op.value
      validateHeaderValue('content-type', value)
      headers['content-type'] = value
    }
    if (op.type !== side + 'Headers') continue
    for (const [key, field] of Object.entries(readObject(op.value))) {
      const name = key.toLowerCase()
      if (protectedFields.has(name) || name === '__proto__') continue
      validateHeaderName(name)
      const value = String(field)
      validateHeaderValue(name, value)
      headers[name] = value
    }
  }
  // 先写入完整字段，再替换局部内容。重复的 Set-Cookie 分别处理。
  for (const op of plan.actions) {
    if (op.type !== 'headerReplace') continue
    const index = op.value.indexOf(':')
    const [direction, ...parts] = op.value.slice(0, index).toLowerCase().split('.')
    const name = parts.join('.')
    const old = headers[name]
    if (direction !== side || !Object.hasOwn(headers, name) || old === undefined || protectedFields.has(name))
      continue
    const pairs = new URLSearchParams(op.value.slice(index + 1))
    const replace = (value: string | number) => {
      let text = String(value)
      for (const [key, target] of pairs) text = replaceText(text, key, target, false, limit.editBytes)
      validateHeaderValue(name, text)
      return text
    }
    headers[name] = Array.isArray(old) ? old.map(replace) : replace(old)
  }
}

const updateParams = (url: URL, plan: Plan) => {
  for (const op of plan.actions.slice().reverse()) {
    if (op.type !== 'urlParams') continue
    for (const [key, value] of Object.entries(readObject(op.value))) url.searchParams.set(key, String(value))
  }
  // 路径不含首个斜线，包含查询串。只写回这两个部分，保留主机与协议。
  for (const op of plan.actions) {
    if (op.type !== 'pathReplace') continue
    let path = url.pathname.slice(1) + url.search
    for (const [key, value] of Object.entries(readObject(op.value)))
      path = replaceText(path, key, String(value), true, limit.urlChars)
    const query = path.indexOf('?')
    url.pathname = '/' + (query < 0 ? path : path.slice(0, query))
    url.search = query < 0 ? '' : path.slice(query)
  }
}

const setLength = (headers: IncomingHttpHeaders | OutgoingHttpHeaders, body: Buffer) => {
  for (const key of [
    'content-encoding',
    'transfer-encoding',
    'content-range',
    'etag',
    'last-modified',
    'accept-ranges',
    'content-md5',
    'digest',
    'content-digest',
    'repr-digest'
  ])
    delete headers[key]
  headers['content-length'] = String(body.length)
}

const merge = (base: Record<string, unknown>, patch: Record<string, unknown>, depth = 0) => {
  if (depth > 64) throw new Error('嵌套层级过深')
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue
    const original = base[key]
    if (
      original &&
      typeof original === 'object' &&
      !Array.isArray(original) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      merge(original as Record<string, unknown>, value as Record<string, unknown>, depth + 1)
    else base[key] = value
  }
}

export { updateHeaders, updateParams, setLength, merge, readObject }
