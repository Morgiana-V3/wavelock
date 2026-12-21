/** 只共享用户选定的本机 H5 来源，无系统代理或证书安装，关闭后回收所有连接。 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { limit } from '@/config/limit'
import { server } from '@/main/lib/server'
import { problem, getErrorCode } from '@/main/lib/result'
import { readPreview, type Capture } from '@/main/module/capture'
import { relay } from '@/main/module/relay'
import { createEngine, type RuleEngine } from '@/main/module/engine'
import { inspectRequest } from '@/main/module/engine/inspect'
import { demoHost, formatRuleText } from '@/module/rule/document'
import { isLoopback, changeOrigin } from '@/tool/address'
import type { Rule } from '@/module/rule'
import { createPair } from './pair'

type Options = {
  address: string
  url: URL
  isDemo?: boolean
  engine?: RuleEngine
  getRules: () => Rule[]
  getDirectory?: () => string | undefined
  capture: Capture
  onChange: () => void
}

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const part = Buffer.from(chunk)
    length += part.length
    if (length > limit.uploadBytes) {
      request.resume()
      return null
    }
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}

const reject = (response: ServerResponse, status: number, message: string) => {
  response
    .writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    .end(message)
}

/** 绑定指定接口，创建一台手机专用的 H5 调试入口。 */
const openMobile = async ({
  address,
  url,
  isDemo,
  capture,
  engine: shared,
  getRules,
  getDirectory,
  onChange
}: Options) => {
  if (!isLoopback(url)) throw problem('LOCAL_ONLY', '仅本机开发页面支持手机共享。')
  const engine = shared ?? createEngine()
  const pair = createPair(onChange)
  const controller = new AbortController()

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const origin = connection.origin
    if (
      request.headers.host !== new URL(origin).host ||
      (request.headers.origin && request.headers.origin !== origin)
    ) {
      return reject(response, 403, '请求来源不匹配。')
    }
    if (pair.handle(request, response, url.pathname + url.search + url.hash)) return
    if (!pair.isPaired(request)) return reject(response, 403, '请在电脑端扫码配对。')

    const method = request.method ?? 'GET'
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method))
      return reject(response, 405, '不支持此请求方法。')
    const path = request.url ?? ''
    const source = URL.parse(path, origin)
    if (!path.startsWith('/') || !source || source.origin !== origin)
      return reject(response, 400, '请求路径无效。')

    const body = await readBody(request)
    if (!body) return reject(response, 413, '请求正文过大。')
    const target = changeOrigin(source, url.origin)
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
    if (!shared) await engine.apply(formatRuleText(getRules()))
    const evaluated = isDemo ? new URL(target.pathname + target.search, 'http://' + demoHost) : target
    const directory = getDirectory?.()
    const plan = await inspectRequest(
      engine,
      getRules(),
      evaluated,
      method,
      headers,
      request.socket.remoteAddress,
      body.toString(),
      directory
    )
    const { rule } = plan
    const id = plan.hidden
      ? ''
      : capture.start({
          isDemo,
          url: target,
          method,
          source: 'phone',
          type: headers['sec-fetch-dest'] ?? '',
          headers,
          body: readPreview(body, headers['content-type'], headers['content-encoding'])
        })
    if (rule) {
      const action = rule.action
      capture.mark(id, { kind: action.kind, id: rule.id, ids: plan.ids }, plan.description)
    }

    const result = await relay.respond({
      onStyle: (style) => capture.style(id, style),
      directory,
      url: isDemo && plan.mapped ? evaluated : target,
      headers,
      method,
      body,
      engine,
      plan,
      signal: controller.signal
    })
    const type = result.headers['content-type'] ?? ''
    capture.finish(id, {
      status: result.status,
      type,
      headers: result.headers,
      sizeBytes: result.body.length,
      body: readPreview(result.body, type, result.headers['content-encoding'])
    })
    if (!response.destroyed) {
      response.writeHead(result.status, {
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        ...result.headers
      })
      response.end(result.body)
    }
  }

  const connection = await server
    .listen(address, (request, response) => {
      void handle(request, response).catch((error) => {
        console.warn('手机调试请求失败', getErrorCode(error))
        if (!response.headersSent && !response.destroyed) {
          reject(response, 502, '转发失败。')
        }
      })
    })
    .catch((error) => {
      if (!shared) engine.close()
      throw error
    })

  const close = () => {
    if (!shared) engine.close()
    controller.abort()
    connection.close()
  }
  try {
    await pair.generate(connection.origin)
  } catch (error) {
    close()
    throw error
  }
  return { close, snapshot: () => pair.snapshot(connection.origin) }
}

export { openMobile }
