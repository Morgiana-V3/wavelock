/** 普通响应和上传保持流式。只有明确要求合并 JSON 时才读取有上限的正文。 */
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { openRequest, routeFor, type Options } from './connection'
import { mergeBody, setLength, updateHeaders, updateParams } from './fields'
import type { Plan } from './match'

type Reply = Readable & { headers: IncomingHttpHeaders; statusCode?: number }
type Input = Options & { body: IncomingMessage | Buffer; plan: Plan }

const prepare = (url: URL, plan: Plan, input: Options) => {
  const route = routeFor(url, plan)
  updateParams(route.url, plan)
  const headers: OutgoingHttpHeaders = { ...input.headers, host: route.url.host }
  // URL 跨站转发、本机 HTTPS 预览与指定上游都不透传原站登录信息。
  if (
    route.url.origin !== url.origin ||
    route.via ||
    (route.secure && plan.actions.some((op) => op.type === 'host'))
  ) {
    delete headers.cookie
    delete headers.authorization
  }
  delete headers['proxy-authorization']
  updateHeaders(headers, plan, 'req')
  if (plan.actions.some((op) => op.type === 'resMerge')) headers['accept-encoding'] = 'identity'
  return { route, headers }
}

const upgrade = (url: URL, plan: Plan, input: Options) => {
  const { route, headers } = prepare(url, plan, input)
  return openRequest(route, { ...input, headers })
}

const upstream = (url: URL, input: Input) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const { signal, plan, body } = input
    const { route, headers } = prepare(url, plan, input)
    const method = plan.actions.find((op) => op.type === 'method')?.value.toUpperCase() ?? input.method
    const replacement = plan.actions.find((op) => op.type === 'reqBody')
    const data = replacement ? Buffer.from(replacement.value) : body
    if (Buffer.isBuffer(data)) setLength(headers, data)
    const outgoing = openRequest(route, { signal, method, headers })
    let response: IncomingMessage | undefined
    outgoing.on('error', (error) => {
      if (response) response.destroy(error)
      else reject(error)
    })
    outgoing.once('response', (incoming) => {
      response = incoming
      resolve(incoming)
    })
    if (Buffer.isBuffer(data)) {
      if (!Buffer.isBuffer(body)) body.resume()
      outgoing.end(data)
    } else data.pipe(outgoing)
  })

const local = (statusCode: number, headers: IncomingHttpHeaders, data: Buffer): Reply => {
  setLength(headers, data)
  if ([204, 304].includes(statusCode)) delete headers['content-length']
  return Object.assign(Readable.from([data]), { statusCode, headers })
}

const readJson = async (response: Reply) => {
  const encoding = response.headers['content-encoding']
  if (encoding && encoding !== 'identity') throw new Error('无法合并压缩的响应')
  const chunks: Buffer[] = []
  let length = 0
  for await (const part of response) {
    length += part.length
    if (length > limit.downloadBytes) throw new RangeError('响应超过合并上限')
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString()
}

const send = async (url: URL, input: Input): Promise<Reply> => {
  const { plan, signal, body } = input
  const get = (type: string) => plan.actions.find((op) => op.type === type)?.value
  const wait = Number(get('reqDelay'))
  if (wait) await delay(wait, undefined, { signal })
  signal.throwIfAborted()
  const status = get('statusCode')
  const redirect = get('redirect')
  const file = get('file')
  let response: Reply
  if (status || redirect || file !== undefined) {
    if (!Buffer.isBuffer(body)) body.resume()
    const headers: IncomingHttpHeaders = { 'cache-control': 'no-store' }
    headers['content-type'] = file?.trimStart().match(/^(?:\{|\[)/)
      ? 'application/json; charset=utf-8'
      : 'text/plain; charset=utf-8'
    if (redirect) headers.location = redirect
    response = local(redirect ? 302 : Number(status ?? 200), headers, Buffer.from(file ?? ''))
  } else response = await upstream(url, input)
  try {
    // 延迟期间仍可能被对方中断。保留流的错误并在交付前检查。
    if (get('resDelay')) {
      const interrupted = new AbortController()
      const stop = () => interrupted.abort()
      response.once('error', stop)
      try {
        await delay(Number(get('resDelay')), undefined, {
          signal: AbortSignal.any([signal, interrupted.signal])
        })
      } catch (error) {
        throw response.errored ?? error
      } finally {
        response.off('error', stop)
      }
    }
    if (response.errored) throw response.errored
    const headers = response.headers
    updateHeaders(headers, plan, 'res')
    const code = Number(get('replaceStatus') ?? response.statusCode ?? 502)
    response.statusCode = code
    if (input.method === 'HEAD' || [204, 205, 304].includes(code)) {
      response.destroy()
      if (input.method !== 'HEAD') return local(code, headers, Buffer.alloc(0))
      return Object.assign(Readable.from([]), { headers, statusCode: code })
    }
    const data = get('resBody')
    const merging = get('resMerge') !== undefined
    if (data === undefined && !merging) return response
    if (data !== undefined) response.destroy()
    const result = merging ? mergeBody(data ?? (await readJson(response)), plan) : Buffer.from(data!)
    return local(code, headers, result)
  } catch (error) {
    response.destroy()
    throw error
  }
}

export type { Reply }
export { send, upgrade }
