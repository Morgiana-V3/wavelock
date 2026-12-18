/** 仅在规则中读取内联字段或同一份原文的值。所有报文头都先检查名称和内容。 */
import {
  validateHeaderName,
  validateHeaderValue,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders
} from 'node:http'
import type { Plan } from './match'

const readObject = (text: string): Record<string, unknown> => {
  if (!text.trimStart().startsWith('{')) return Object.fromEntries(new URLSearchParams(text))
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

const updateHeaders = (
  headers: IncomingHttpHeaders | OutgoingHttpHeaders,
  plan: Plan,
  side: 'req' | 'res'
) => {
  for (const op of plan.actions.slice().reverse()) {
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
}

const updateParams = (url: URL, plan: Plan) => {
  for (const op of plan.actions.slice().reverse()) {
    if (op.type !== 'urlParams') continue
    for (const [key, value] of Object.entries(readObject(op.value))) url.searchParams.set(key, String(value))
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

const mergeBody = (text: string, plan: Plan) => {
  const base = JSON.parse(text)
  if (!base || typeof base !== 'object' || Array.isArray(base)) throw new Error('响应不是 JSON 对象')
  for (const op of plan.actions.slice().reverse()) {
    if (op.type === 'resMerge') merge(base, readObject(op.value))
  }
  return Buffer.from(JSON.stringify(base))
}

export { updateHeaders, updateParams, setLength, mergeBody }
