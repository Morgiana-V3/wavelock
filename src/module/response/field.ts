/** 将可见的 JSON 展开成可编辑的基础字段。路径使用分段数组，键名中的点号与下标不会改变含义。 */
import { z } from 'zod'
import { limit } from '@/config/limit'
import { hidden, privateName } from '@/tool/sensitive'
import type { Traffic } from '@/type/traffic'

/** 仅处理声明为 UTF-8 或不带字符集的 JSON 文档。 */
const isJson = (mime = '') =>
  /^(?:application|text)\/(?:[a-z0-9_.-]+\+)?json\s*(?:;|$)/i.test(mime) &&
  (!/;\s*charset\s*=/i.test(mime) || /;\s*charset\s*=\s*"?utf-?8"?\s*(?:;|$)/i.test(mime))

const fieldLimit = { depth: 12, name: 160, text: 2048, fields: 32, bytes: 8192, routes: 32 } as const
const safeKey = (key: string) =>
  !privateName.test(key) &&
  !['constructor', 'prototype', '__proto__'].includes(key) &&
  !/[\x00-\x1f]/.test(key)
const validNumber = (value: number) =>
  Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
const segment = z.union([
  z.number().int().min(0).max(limit.editBytes),
  z.string().min(1).max(fieldLimit.name).refine(safeKey)
])
const fieldSchema = z.object({
  path: z.array(segment).min(1).max(fieldLimit.depth),
  value: z.union([
    z
      .string()
      .max(fieldLimit.text)
      .refine((value) => !value.includes(hidden)),
    z.boolean(),
    z.number().refine(validNumber)
  ])
})
type FieldEdit = z.infer<typeof fieldSchema>
type ResponseEdit = { key: string; fields: FieldEdit[] }
const identify = (path: FieldEdit['path']) => JSON.stringify(path)
const fieldList = z
  .array(fieldSchema)
  .min(1)
  .max(fieldLimit.fields)
  .refine(
    (items) =>
      new Set(items.map((item) => identify(item.path))).size === items.length &&
      new TextEncoder().encode(JSON.stringify(items)).length <= fieldLimit.bytes
  )
const fieldCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saveFields'), id: z.string().uuid(), fields: fieldList }),
  z.object({
    kind: z.literal('removeFields'),
    key: z
      .string()
      .min(1)
      .max(limit.urlChars + 16)
  })
])
type FieldCommand = z.infer<typeof fieldCommand>
const responseKey = (url: URL, method: string) => method + ' ' + url.origin + url.pathname
const getKey = (request?: Traffic) => {
  if (request?.source !== 'proxy' || !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method))
    return ''
  const url = URL.parse(request.url)
  if (!url || url.protocol !== 'https:' || request.url.length >= limit.urlChars) return ''
  try {
    if (decodeURIComponent(url.pathname).includes(hidden)) return ''
  } catch {
    return ''
  }
  return responseKey(url, request.method)
}

/** 导出脱敏预览中现有的文本、数字与布尔值。跳过空值、认证字段、复杂键和深层数据。 */
const collectFields = (text: string) => {
  const fields: FieldEdit[] = []
  const visit = (value: unknown, path: FieldEdit['path']) => {
    if (path.length > fieldLimit.depth || value === null) return
    if (Array.isArray(value)) {
      value.forEach((item: unknown, index) => visit(item, [...path, index]))
    } else if (typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (key && key.length <= fieldLimit.name && safeKey(key)) visit(item, [...path, key])
      }
    } else if (
      path.length &&
      (typeof value === 'boolean' ||
        (typeof value === 'string' && value.length <= fieldLimit.text && !value.includes(hidden)) ||
        (typeof value === 'number' && validNumber(value)))
    ) {
      fields.push({ path, value })
    }
  }
  if (text.length > limit.editBytes) return []
  try {
    visit(JSON.parse(text), [])
    return fields
  } catch {
    return []
  }
}

const fieldLabel = (path: FieldEdit['path']) =>
  path
    .map((key, index) => {
      if (typeof key === 'number') return '[' + key + ']'
      if (/[.\[\]"\\]/.test(key)) return '[' + JSON.stringify(key) + ']'
      return (index ? '.' : '') + key
    })
    .join('')
export type { FieldCommand, FieldEdit, ResponseEdit }
export {
  isJson,
  fieldLimit,
  fieldList,
  fieldCommand,
  collectFields,
  identify,
  fieldLabel,
  responseKey,
  getKey
}
