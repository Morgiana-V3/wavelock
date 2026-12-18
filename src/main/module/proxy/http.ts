/** 规则命中和实际转发共用同一个请求快照，保留流式预览及临时字段修改。 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getErrorCode, isCertificateError } from '@/main/lib/result'
import { checkSite } from '@/module/https'
import { begin, resolveRequest, isLoop, parseRequest, type Context } from './context'
import { createPac } from './pac'
import { createPreview } from './preview'
import { replaceFields } from './fields'
import { sendResponse } from './response'

const reply = (
  response: ServerResponse,
  status: number,
  body: string,
  type = 'text/plain; charset=utf-8'
) => {
  if (response.destroyed) return
  if (response.headersSent) return response.destroy()
  response
    .writeHead(status, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    })
    .end(body)
}

const localPage = (context: Context, request: IncomingMessage, response: ServerResponse) => {
  request.resume()
  if (
    request.headers.host === '127.0.0.1:' + context.port &&
    request.method === 'GET' &&
    !request.headers.origin
  ) {
    const path = request.url ?? ''
    const systemPac = context.getSystemPac?.(path)
    if (systemPac) return reply(response, 200, systemPac, 'application/x-ns-proxy-autoconfig')
    if (!/^\/(?:proxy|https)\.pac(?:\?v=\d{1,20})?$/.test(path))
      return reply(response, 400, 'WAVELOCK · 请在应用的代理设置中填入这个地址。')
    return reply(
      response,
      200,
      createPac(
        context.port,
        request.url?.startsWith('/https.pac') ? [] : context.getRules(),
        context.getHttpsSites?.()
      ),
      'application/x-ns-proxy-autoconfig'
    )
  }
  return reply(response, 400, 'WAVELOCK · 请在应用的代理设置中填入这个地址。')
}

/** 用户停止代理、浏览器取消请求或上游意外中止时，成对清理连接和记录。 */
const forwardHttp = async (
  context: Context,
  request: IncomingMessage,
  response: ServerResponse,
  siteUrl?: URL
) => {
  const url = siteUrl ?? parseRequest(request)
  if (!url) return localPage(context, request, response)
  const method = request.method ?? 'GET'
  const { plan, target, isMapped, headers, project } = await resolveRequest(context, request, url)
  if (response.destroyed) return
  const { capture, port } = context
  const id = begin(context, request, url, plan)
  const controller = new AbortController()
  const fail = (status: number, message: string) => {
    if (controller.signal.aborted) return
    controller.abort()
    request.resume()
    capture.finish(id, { status, error: message })
    reply(response, status, message)
  }
  const handleError = (error: unknown) => {
    const code = getErrorCode(error)
    if (code === 'ETIMEDOUT') return fail(504, '目标响应超时。')
    if (code === 'ENOTFOUND') return fail(502, '找不到目标主机，请检查域名。')
    if (isCertificateError(code)) return fail(502, '目标的 HTTPS 证书校验失败。')
    if (code === 'ECONNREFUSED')
      return fail(502, 'WAVELOCK · 目标拒绝连接，请检查服务是否已启动、端口是否正确。')
    if (context.project) return fail(502, '无法连接本地项目。请先启动项目并检查服务端口。')
    return fail(502, '无法连接到目标，请检查服务地址和端口。')
  }
  request.on('error', handleError)
  response.on('error', handleError)
  response.once('close', () => {
    if (response.writableFinished) return
    controller.abort()
    capture.finish(id, { status: 0, error: '连接已关闭' })
  })
  if (id) {
    const preview = createPreview(request.headers)
    // 创建上游前先暂停，避免等待连接或延迟指令时提前消费请求体。
    request.pause()
    request.on('data', preview.write)
    request.once('end', () => capture.setRequestBody(id, preview.read()))
  }
  const edit = siteUrl && !plan.hidden ? context.findEdit?.(siteUrl, method) : undefined
  if (siteUrl?.origin === checkSite && !plan.mapped) {
    request.resume()
    const original = JSON.stringify(
      {
        message: 'HTTPS 调试已连接',
        service: 'WAVELOCK',
        path: siteUrl.pathname,
        time: new Date().toISOString()
      },
      null,
      2
    )
    const { body, changes, changeNote } = replaceFields(original, edit)
    const type = 'application/json; charset=utf-8'
    reply(response, 200, body, type)
    capture.finish(id, {
      status: 200,
      type,
      body,
      changes,
      changeNote,
      headers: { 'content-type': type },
      sizeBytes: Buffer.byteLength(body)
    })
    return
  }
  const localReply = plan.actions.some((op) => ['statusCode', 'redirect', 'file'].includes(op.type))
  if (
    !localReply &&
    (isLoop(target, plan, port) ||
      (context.project && isLoop(target, plan, Number(context.project.site.port))))
  )
    return fail(508, '目标指向了 WAVELOCK 自己，请更换目标端口。')
  if (edit) {
    headers['accept-encoding'] = 'identity'
    delete headers['if-modified-since']
    delete headers['if-none-match']
  }
  try {
    const incoming = await context.engine.send(target, {
      method,
      headers,
      signal: controller.signal,
      body: request,
      plan
    })
    incoming.on('error', handleError)
    if (response.destroyed || controller.signal.aborted) return incoming.destroy()
    response.once('close', () => incoming.destroy())
    if (project && incoming.headers.location) {
      const redirect = URL.parse(incoming.headers.location, target)
      if (redirect && redirect.origin === project.target.origin && !redirect.username && !redirect.password) {
        incoming.headers.location = project.site.origin + redirect.pathname + redirect.search + redirect.hash
      }
    }
    await sendResponse({ incoming, response, capture, id, isMapped, edit })
  } catch (error) {
    handleError(error)
  }
}

const handleHttp = (context: Context, request: IncomingMessage, response: ServerResponse, siteUrl?: URL) => {
  void forwardHttp(context, request, response, siteUrl).catch(() => {
    request.resume()
    reply(response, 502, 'WAVELOCK · 未能处理请求。')
  })
}

export { handleHttp }
