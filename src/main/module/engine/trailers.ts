/** 响应头阶段只声明名称，上游的尾部字段在正文结束后才能读取。 */
import { validateHeaderValue, type IncomingMessage } from 'node:http'
import type { Fields } from '@/type/traffic'
import { readObject } from './fields'
import type { Reply } from './http'
import type { Plan } from './match'

const blocked = new Set([
  'connection',
  'upgrade',
  'keep-alive',
  'transfer-encoding',
  'trailer',
  'te',
  'host',
  'content-length',
  'content-type',
  'content-range',
  'content-encoding',
  'authorization',
  'proxy-authorization',
  'proxy-connection',
  'proxy-authenticate',
  'www-authenticate',
  'cookie',
  'set-cookie',
  'location',
  'cache-control',
  'vary',
  'expires',
  'content-disposition',
  'strict-transport-security',
  'clear-site-data'
])
const planTrailers = (response: Reply, plan: Plan) => {
  const names = new Set<string>()
  const add = (field: string) => {
    const name = field.trim().toLowerCase()
    if (!name || blocked.has(name) || !/^[!#$%&'*+.^_`|~a-z0-9-]+$/.test(name)) return
    names.add(name)
    return name
  }
  for (const name of response.headers.trailer?.split(',') ?? []) add(name)
  const overrides: Fields = Object.create(null)
  for (const op of plan.actions) {
    if (op.type !== 'trailers') continue
    for (const [key, value] of Object.entries(readObject(op.value))) {
      const name = add(key)
      if (!name || Object.hasOwn(overrides, name)) continue
      const text = String(value ?? '')
      validateHeaderValue(name, text)
      overrides[name] = text
    }
  }
  if (!names.size) return
  const read = () => {
    const original = (response as Partial<IncomingMessage>).trailers
    const result: Fields = Object.create(null)
    for (const name of names) {
      const value = overrides[name] ?? original?.[name]
      if (typeof value === 'string') result[name] = value
    }
    return result
  }
  return { names: [...names], read }
}
type TrailerPlan = NonNullable<ReturnType<typeof planTrailers>>
export type { TrailerPlan }
export { planTrailers }
