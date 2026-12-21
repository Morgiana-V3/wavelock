/** 负责独立窗口与手机共享中的有界转发，复用工作台的规则快照。 */
import { createEngine, type RuleEngine, type Plan, type Reply as ResponseStream } from '@/main/module/engine'
import { demoHost } from '@/module/rule/document'
import { limit } from '@/config/limit'
import { getErrorCode, isCertificateError } from '@/main/lib/result'
import { isLoopback } from '@/tool/address'
import type { Fields, Traffic } from '@/type/traffic'
import { filterHeaders } from './http'

type Input = {
  onStyle?: (style: Traffic['style']) => void
  directory?: string
  url: URL
  method: string
  headers: Fields
  body: Buffer
  engine?: RuleEngine
  plan?: Plan
  isDesktop?: boolean
  signal: AbortSignal
}
type Reply = { status: number; headers: Fields; body: Buffer }

const publicHeaders = new Set([
  'content-type',
  'content-disposition',
  'content-language',
  'content-range',
  'accept-ranges',
  'last-modified',
  'content-security-policy',
  'x-content-type-options',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-allow-credentials',
  'content-encoding'
])
const jsonReply = (status: number, json: string): Reply => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: Buffer.from(json)
})
const fail = (status: number, message: string) =>
  jsonReply(status, JSON.stringify({ success: false, code: 'RELAY_ERROR', message }))

const readResponse = async (response: ResponseStream) => {
  const chunks: Buffer[] = []
  let length = 0
  for await (const part of response) {
    const data = Buffer.from(part)
    length += data.length
    if (length > limit.downloadBytes) throw new RangeError('开发服务响应过大')
    chunks.push(data)
  }
  return Buffer.concat(chunks)
}

const forward = async (input: Input): Promise<Reply> => {
  const inScope = input.engine && (input.isDesktop || input.url.hostname === demoHost)
  if (!isLoopback(input.url) && !inScope) return fail(403, '仅允许已选的开发服务。')
  if (input.body.length > limit.uploadBytes) return fail(413, '请求正文超过转发上限。')
  const headers = filterHeaders(input.headers, input.isDesktop ? 'pass' : 'mappedRequest')
  delete headers['content-length']
  headers['accept-encoding'] = 'identity'
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(limit.timeoutMs)])
  const engine = input.engine ?? createEngine()
  const plan = input.plan ?? engine.match({ url: input.url.href, method: input.method, headers })
  const response = await engine.send(input.url, {
    onStyle: input.onStyle,
    directory: input.directory,
    method: input.method,
    headers,
    signal,
    plan,
    body: ['GET', 'HEAD'].includes(input.method) ? Buffer.alloc(0) : input.body
  })
  const output: Fields = { 'cache-control': 'no-store' }
  for (const [key, value] of Object.entries(response.headers)) {
    if (
      (publicHeaders.has(key) ||
        (input.isDesktop &&
          !['connection', 'content-length', 'transfer-encoding', 'keep-alive'].includes(key))) &&
      typeof value === 'string'
    ) {
      output[key] = value
    }
  }
  const location = response.headers.location
  if (location) {
    const redirect = URL.parse(location, input.url)
    if (!redirect || redirect.origin !== input.url.origin || redirect.pathname.startsWith('//')) {
      response.destroy()
      return fail(502, '目标重定向到了其他站点，已停止转发。')
    }
    output.location = redirect.pathname + redirect.search + redirect.hash
  }
  return { status: response.statusCode ?? 502, headers: output, body: await readResponse(response) }
}

/** 独立窗口和手机共享共用相同的响应大小与超时限制。 */
const respond = async (input: Input): Promise<Reply> => {
  try {
    return await forward(input)
  } catch (error) {
    if (input.signal.aborted) return fail(503, '调试已结束。')
    const code = getErrorCode(error)
    console.warn('开发服务请求失败', code)
    if (error instanceof RangeError) return fail(502, '开发服务响应超过转发上限。')
    if (code === 'ETIMEDOUT' || code === 'ABORT_ERR') return fail(504, '开发服务响应超时。')
    if (isCertificateError(code)) return fail(502, 'HTTPS 证书验证失败，请检查服务证书与原域名。')
    return fail(502, '无法连接到开发服务，请检查地址和端口。')
  }
}

export const relay = { respond, filterHeaders }
