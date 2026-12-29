/** 普通响应和上传保持流式。只有正文操作和页面调试才读取有上限的正文。 */
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { applyScript } from './script'
import { readAsset } from './disk'
import type { Pages } from './pages'
import { locationPage, rowStyle } from './presentation'
import { record, type Output } from './save'
import type { Traffic } from '@/type/traffic'
import { mockFile, loadResponseFiles } from './mock-file'
import { planTrailers, type TrailerPlan } from './trailers'
import { sendH2 } from './h2'
import { pace, upload } from './speed'
import { acceptEncoding, canDecode, injectPage, isPageRequest } from './inject'
import { limit } from '@/config/limit'
import { getErrorCode } from '@/main/lib/result'
import { openRequest, prepareHttp, routeFor, type Options } from './connection'
import { readBuffer, transform, needsBody, responseBody } from './transform'
import { readObject, setLength, updateHeaders, updateParams } from './fields'
import type { Plan } from './match'

type Reply = Readable & {
  headers: IncomingHttpHeaders
  statusCode?: number
  trailerPlan?: TrailerPlan
  rawHeaders?: string[]
  statusMessage?: string
}
type Input = Options & {
  directory?: string
  body: IncomingMessage | Buffer
  plan: Plan
  output?: Output
  pages?: Pages
  isPhone?: boolean
  isUsb?: boolean
  onStyle?: (style: Traffic['style']) => void
  request?: IncomingMessage
}

/** 命中规则的网页默认抓取日志，请求前就要避免拿到缓存和无法解压的内容。 */
const shouldWatch = (plan: Plan, input: Options & { pages?: Pages }) =>
  isPageRequest(input.headers) && !!input.pages?.isWatching(plan)

const prepare = async (url: URL, plan: Plan, input: Options) => {
  const route = routeFor(url, plan)
  updateParams(route.url, plan)
  const headers: OutgoingHttpHeaders = { ...input.headers, host: route.url.host }
  // 会话字段只交给业务请求，建立上游 CONNECT 的请求始终独立构造。
  const stripAuth = !route.keepSession
  if (stripAuth) {
    delete headers.cookie
    delete headers.authorization
  }
  delete headers['proxy-authorization']
  if (plan.actions.some((op) => op.type === 'log' || op.type === 'weinre') || shouldWatch(plan, input)) {
    delete headers['if-none-match']
    delete headers['if-modified-since']
    headers['accept-encoding'] = acceptEncoding(headers['accept-encoding'])
  }
  const auth = plan.actions.find((op) => op.type === 'auth' && /^auth:\/\/[^{(=?&]+\.json$/i.test(op.raw))
  if (auth && !stripAuth) {
    const value = (await readAsset(plan.directory, auth.value, '', 'config')).data.toString()
    if (!value.trimStart().startsWith('{')) throw new Error('认证配置需要 JSON 对象')
    const fields = readObject(value)
    const pair =
      String(fields.username ?? '') + (fields.password == null ? '' : ':' + String(fields.password))
    plan = { ...plan, actions: plan.actions.map((op) => (op === auth ? { ...auth, value: pair } : op)) }
  }
  updateHeaders(headers, plan, 'req')
  if (stripAuth) delete headers.authorization
  if (needsBody(plan, 'res') || plan.needsResponse) headers['accept-encoding'] = 'identity'
  return { route, headers }
}

const upgrade = async (url: URL, plan: Plan, input: Options) => {
  const { route, headers } = await prepare(url, plan, input)
  return openRequest(route, { ...input, headers })
}

const upstream = async (url: URL, input: Input) => {
  const { signal, plan, body } = input
  const { route, headers } = await prepare(url, plan, input)
  const method = plan.actions.find((op) => op.type === 'method')?.value.toUpperCase() ?? input.method
  const replacement = plan.actions.find((op) => op.type === 'reqBody')
  let data = replacement ? Buffer.from(replacement.value) : body
  if (replacement) delete headers['content-encoding']
  if (needsBody(plan, 'req', String(headers['content-type'] ?? '')))
    data = await transform(
      Buffer.isBuffer(data) ? data : await readBuffer(data, limit.uploadBytes),
      headers,
      plan,
      'req'
    )
  if (Buffer.isBuffer(data)) {
    if (data === body) headers['content-length'] = data.length
    else setLength(headers, data)
  }
  const speed = plan.actions.find((op) => op.type === 'reqSpeed')?.value
  record(input.output, plan, data, url, headers, method, undefined, input.request)
  if (Buffer.isBuffer(data) && !Buffer.isBuffer(body)) body.resume()
  if (route.secure && plan.flags('http2')) {
    const reply = await sendH2(route, { method, signal, headers }, data, speed)
    if (reply) return reply
  }
  const options = { signal, method, headers }
  const connected = await prepareHttp(route, options)
  return new Promise<IncomingMessage>((resolve, reject) => {
    const outgoing = openRequest(route, options, connected)
    let response: IncomingMessage | undefined
    outgoing.on('error', (error) => {
      if (response) response.destroy(error)
      else reject(error)
    })
    outgoing.once('response', (incoming) => {
      response = incoming
      resolve(incoming)
    })
    upload(data, outgoing, speed, signal)
  })
}

const local = (statusCode: number, headers: IncomingHttpHeaders, data: Buffer): Reply => {
  setLength(headers, data)
  if ([204, 304].includes(statusCode)) delete headers['content-length']
  return Object.assign(Readable.from([data]), { statusCode, headers })
}

const send = async (url: URL, input: Input): Promise<Reply> => {
  const { signal, body } = input
  let plan = await applyScript(input.plan, 'req', url, input.method)
  const get = (type: string) => plan.actions.find((op) => op.type === type)?.value
  const wait = Number(get('reqDelay'))
  if (wait) await delay(wait, undefined, { signal })
  signal.throwIfAborted()
  const status = get('statusCode')
  const redirect = get('redirect')
  const location = get('locationHref')
  const page = location && locationPage(location, url, input.headers['sec-fetch-dest'] === 'script')
  let response: Reply
  let localFile = false
  const consume = () => {
    record(input.output, plan, body, url, input.headers, input.method, undefined, input.request)
    if (!Buffer.isBuffer(body)) body.resume()
  }
  const file = plan.actions.find((op) => op.asset)
  if (file) {
    try {
      const asset = await mockFile(file, url, input.method, input.directory)
      localFile = true
      consume()
      asset.headers['content-length'] = String(asset.data.length)
      response = Object.assign(Readable.from([asset.data]), {
        statusCode: asset.status,
        headers: asset.headers
      })
    } catch (error) {
      const missing = ['ENOENT', 'ENOTDIR'].includes(getErrorCode(error))
      if (file.raw.startsWith('x') && missing) {
        response = await upstream(url, { ...input, plan })
      } else {
        consume()
        response = local(
          missing || file.type === 'file' ? 404 : 502,
          { 'content-type': 'text/plain; charset=utf-8' },
          Buffer.from('WAVELOCK · 请检查资源目录、文件路径和模拟内容')
        )
      }
    }
  } else if (page) {
    consume()
    response = local(200, { 'content-type': page.type + '; charset=utf-8' }, page.body)
  } else if (status || redirect) {
    consume()
    const headers: IncomingHttpHeaders = { 'cache-control': 'no-store' }
    headers['content-type'] = 'text/plain; charset=utf-8'
    if (redirect) headers.location = redirect
    response = local(redirect ? 302 : Number(status ?? 200), headers, Buffer.alloc(0))
  } else response = await upstream(url, { ...input, plan })
  try {
    if (plan.needsResponse)
      plan = {
        ...plan,
        actions: plan.responseActions({
          status: response.statusCode ?? 502,
          headers: response.headers,
          serverIp: 'socket' in response ? (response as IncomingMessage).socket?.remoteAddress : undefined
        })
      }
    plan = { ...plan, response: { status: response.statusCode ?? 502, headers: response.headers } }
    const onError = () => response.destroy()
    response.once('error', onError)
    try {
      plan = await applyScript(plan, 'res', url, input.method, response.statusCode)
    } finally {
      response.off('error', onError)
    }
    input.onStyle?.(rowStyle(plan))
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
    const attachment = get('attachment')
    if (attachment !== undefined) {
      const name = attachment || url.pathname.split('/').pop() || 'download'
      const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16))
      headers['content-disposition'] = 'attachment; filename="' + encoded + '"'
    }
    const code = Number(get('replaceStatus') ?? response.statusCode ?? 502)
    const meta = {
      rawHeaders: response.rawHeaders,
      httpVersion: input.request?.httpVersion,
      statusMessage: code === response.statusCode ? response.statusMessage : undefined
    }
    response.statusCode = code
    if (input.method === 'HEAD' || [204, 205, 304].includes(code)) {
      response.destroy()
      record(input.output, plan, Buffer.alloc(0), url, headers, input.method, code, meta)
      if (input.method !== 'HEAD') return local(code, headers, Buffer.alloc(0))
      return Object.assign(Readable.from([]), { headers, statusCode: code })
    }
    if (plan.actions.some((op) => op.textFile)) {
      // 等待文件时，上游也可能提前断开。
      const interrupted = () => response.destroy()
      response.once('error', interrupted)
      try {
        plan = await loadResponseFiles(plan, String(headers['content-type']), input.directory)
      } finally {
        response.off('error', interrupted)
      }
      if (response.errored) throw response.errored
      signal.throwIfAborted()
    }
    const speed = get('resSpeed')
    const trailerPlan = planTrailers(response, plan)
    const deliver = (reply: Reply) => {
      record(input.output, plan, reply, url, headers, input.method, code, meta)
      const result: Reply = speed
        ? Object.assign(pace(reply, speed, signal), { headers, statusCode: code })
        : reply
      if (trailerPlan) result.trailerPlan = trailerPlan
      return result
    }
    const type = String(headers['content-type'])
    const script = /^(application|text)\/(?:x-)?(?:java|ecma)script\b/i.test(type)
    // 开发服务常对图标、接口等未知路径返回首页，只给浏览器打开的页面注入。
    const accept = String(input.headers.accept ?? 'text/html')
    const html = /^text\/html\b/i.test(type) && accept.includes('text/html')
    const canInject =
      code === 200 && (script || html) && !headers['content-disposition'] && canDecode(headers)
    const opened = canInject
      ? input.pages?.open(plan, url, {
          localFile,
          script,
          hasPolicy: !!headers['content-security-policy'],
          isPage: isPageRequest(input.headers),
          isPhone: input.isPhone,
          isUsb: input.isUsb
        })
      : undefined
    const tag = typeof opened === 'string' ? opened : undefined
    const page = typeof opened === 'object' ? opened : undefined
    const deliverPage = async (reply: Reply) =>
      deliver(page ? Object.assign(await injectPage(reply, headers, page), { statusCode: code }) : reply)
    const data = responseBody(plan, type)
    if (!tag && data === undefined && !needsBody(plan, 'res', type)) return deliverPage(response)
    if (data !== undefined) {
      response.destroy()
      delete headers['content-encoding']
    }
    const bytes = data !== undefined ? Buffer.from(data) : await readBuffer(response, limit.downloadBytes)
    const result = await transform(bytes, headers, plan, 'res', tag)
    if (tag) headers['cache-control'] = 'no-store'
    return deliverPage(local(code, headers, result))
  } catch (error) {
    response.destroy()
    throw error
  }
}

export type { Reply }
export { send, upgrade }
