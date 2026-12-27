/** 托管浏览器的临时模拟响应。用 CDP Fetch 在请求发出前拦截，支持状态码、正文、延迟、网络失败和次数限制。 */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { problem } from '@/main/lib/result'

const failures = {
  failed: 'Failed',
  aborted: 'Aborted',
  timedOut: 'TimedOut',
  connectionReset: 'ConnectionReset',
  connectionRefused: 'ConnectionRefused',
  connectionClosed: 'ConnectionClosed',
  nameNotResolved: 'NameNotResolved',
  internetDisconnected: 'InternetDisconnected',
  blockedByClient: 'BlockedByClient'
} as const
type Failure = keyof typeof failures

type MockInput = {
  url: string
  method?: string
  status?: number
  json?: unknown
  body?: string
  contentType?: string
  headers?: Record<string, string>
  delayMs?: number
  failure?: Failure
  times?: number
  ttlMinutes?: number
  label?: string
}
type Mock = Omit<MockInput, 'ttlMinutes'> & {
  id: string
  pattern: string
  hits: number
  createdAt: number
  expiresAt: number
}
type Paused = {
  requestId: string
  networkId?: string
  request: { url: string; method: string; headers: Record<string, string> }
}
type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>

/** 不含 * 的地址按包含匹配，与 CDP Fetch 的 * 和 ? 通配规则一致。 */
const toPattern = (url: string) => (/[*?]/.test(url) ? url : '*' + url + '*')
const toRegex = (pattern: string) =>
  new RegExp(
    '^' +
      pattern
        .split('')
        .map((char) =>
          char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.+^${}()|[\]\\/]/g, '\\$&')
        )
        .join('') +
      '$',
    's'
  )
const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]

/** 只设置了延迟，没有指定要返回的内容。 */
const isDelayOnly = (mock: Mock) =>
  !!mock.delayMs &&
  !mock.failure &&
  [mock.status, mock.json, mock.body, mock.contentType, mock.headers].every((item) => item === undefined)

/** canDelayReal：只设置延迟时，等待后继续请求真实接口，而不是返回空响应。 */
const createMocks = (onChange: () => void, options: { canDelayReal?: boolean } = {}) => {
  let mocks: Mock[] = []
  const matchers = new Map<string, RegExp>()
  const timers = new Map<string, NodeJS.Timeout>()

  const remove = (ids?: string[]) => {
    const next = ids ? mocks.filter((item) => !ids.includes(item.id)) : []
    const removed = mocks.length - next.length
    for (const item of mocks)
      if (!next.includes(item)) {
        clearTimeout(timers.get(item.id))
        timers.delete(item.id)
        matchers.delete(item.id)
      }
    mocks = next
    if (removed) onChange()
    return removed
  }

  const add = (input: MockInput) => {
    if (mocks.length >= limit.mocks) throw problem('TOO_MANY_MOCKS', `最多同时保留 ${limit.mocks} 条模拟。`)
    if (input.json !== undefined && input.body !== undefined)
      throw problem('INVALID_INPUT', 'json 和 body 只能提供一个。')
    if (input.failure && (input.json !== undefined || input.body !== undefined || input.status))
      throw problem('INVALID_INPUT', '网络失败不需要状态码和正文。')
    const now = Date.now()
    const ttl = Math.min(input.ttlMinutes ?? 30, limit.overrideMinutes) * 60_000
    const { ttlMinutes: _ttl, ...rest } = input
    const mock: Mock = {
      ...rest,
      method: input.method?.toUpperCase(),
      id: randomUUID(),
      pattern: toPattern(input.url),
      hits: 0,
      createdAt: now,
      expiresAt: now + ttl
    }
    matchers.set(mock.id, toRegex(mock.pattern))
    timers.set(
      mock.id,
      setTimeout(() => remove([mock.id]), ttl)
    )
    // 新的模拟优先，便于临时覆盖较早的宽泛规则。
    mocks = [mock, ...mocks]
    onChange()
    return mock
  }

  const match = (url: string, method: string) =>
    mocks.find(
      (item) =>
        (!item.method || item.method === method || method === 'OPTIONS') &&
        item.expiresAt > Date.now() &&
        (item.times === undefined || item.hits < item.times) &&
        matchers.get(item.id)?.test(url)
    )

  const respond = (mock: Mock, request: Paused['request']) => {
    const origin = header(request.headers, 'origin')
    const headers: Record<string, string> = {}
    let body = ''
    if (mock.json !== undefined) {
      body = JSON.stringify(mock.json)
      headers['content-type'] = 'application/json; charset=utf-8'
    } else if (mock.body !== undefined) {
      body = mock.body
      headers['content-type'] = 'text/plain; charset=utf-8'
    }
    if (mock.contentType) headers['content-type'] = mock.contentType
    if (origin) {
      headers['access-control-allow-origin'] = origin
      headers['access-control-allow-credentials'] = 'true'
      headers['access-control-expose-headers'] = '*'
      headers.vary = 'Origin'
    }
    Object.assign(headers, mock.headers)
    headers['x-wavelock-mock'] = mock.id
    const status = mock.status ?? 200
    return {
      responseCode: status,
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: [204, 304].includes(status) ? '' : Buffer.from(body).toString('base64')
    }
  }

  /** 先回答命中模拟的跨域预检，再按模拟内容交付；未命中的请求原样放行。 */
  const handle = async (send: Send, paused: Paused, onHit: (networkId: string, mock: Mock) => void) => {
    const { requestId, request } = paused
    const mock = match(request.url, request.method)
    if (!mock) return send('Fetch.continueRequest', { requestId })
    const isReal = options.canDelayReal && isDelayOnly(mock)
    const preflight = request.method === 'OPTIONS' && header(request.headers, 'access-control-request-method')
    if (preflight) {
      if (isReal || mock.method === 'OPTIONS') return send('Fetch.continueRequest', { requestId })
      const origin = header(request.headers, 'origin') ?? '*'
      return send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 204,
        responseHeaders: [
          { name: 'access-control-allow-origin', value: origin },
          { name: 'access-control-allow-credentials', value: 'true' },
          { name: 'access-control-allow-methods', value: preflight },
          {
            name: 'access-control-allow-headers',
            value: header(request.headers, 'access-control-request-headers') ?? '*'
          },
          { name: 'access-control-max-age', value: '5' }
        ]
      })
    }
    if (mock.method && mock.method !== request.method) return send('Fetch.continueRequest', { requestId })
    mock.hits++
    if (paused.networkId) onHit(paused.networkId, mock)
    if (mock.times !== undefined && mock.hits >= mock.times) remove([mock.id])
    else onChange()
    const wait = mock.delayMs ?? (mock.failure === 'timedOut' ? 30_000 : 0)
    if (wait) await delay(wait)
    if (isReal) return send('Fetch.continueRequest', { requestId })
    if (mock.failure) return send('Fetch.failRequest', { requestId, errorReason: failures[mock.failure] })
    return send('Fetch.fulfillRequest', { requestId, ...respond(mock, request) })
  }

  return {
    add,
    remove,
    handle,
    list: () => mocks.filter((item) => item.expiresAt > Date.now()),
    patterns: () => mocks.map((item) => ({ urlPattern: item.pattern, requestStage: 'Request' })),
    dispose: () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      mocks = []
    }
  }
}

export type { Mock, MockInput, Failure, Paused }
export { createMocks, isDelayOnly, failures, toPattern, toRegex }
