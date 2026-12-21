/** 重放只使用可见的脱敏副本。构造请求和工作台共用同一套代理规则，不自动跟随重定向。 */
import { validateHeaderName, validateHeaderValue } from 'node:http'
import { limit } from '@/config/limit'
import { privacy, type Capture } from '@/main/module/capture'
import type { RuleEngine } from '@/main/module/engine'
import { inspectRequest } from '@/main/module/engine/inspect'
import { readBuffer, decode } from '@/main/module/engine/transform'
import { routeFor } from '@/main/module/engine/connection'
import { defaultPort } from '@/main/module/engine/pattern'
import { getFields } from '@/main/module/proxy/preview'
import type { Rule } from '@/module/rule'
import { payload, type Draft } from '@/module/debug'
import { problem } from '@/main/lib/result'

const replay = async (capture: Capture, id: string) => {
  const entry = capture.getRequests().find((r) => r.id === id)
  const detail = await capture.loadDetail(id, 'request')
  if (!entry || !detail || detail.requestPreview) throw problem('NO_BODY', '请求已移除或无法重放该正文。')
  const draft = payload.safeParse({ ...entry, headers: detail.requestHeaders, body: detail.requestBody })
  if (!draft.success || /已隐藏/.test(JSON.stringify(draft.data)))
    throw problem('REDACTED', '请在构造器中检查并补全脱敏内容。')
  return draft.data
}
const compose = async (
  draft: Draft,
  capture: Capture,
  engine: RuleEngine,
  rules: Rule[],
  port: number,
  directory?: string
) => {
  const url = new URL(draft.url)
  if (url.username || url.password) throw problem('URL', '网址不能包含凭据。')
  const method = draft.method
  const headers: Record<string, string> = Object.create(null)
  for (const [name, value] of Object.entries(draft.headers)) {
    const key = name.toLowerCase()
    if (
      /^(host|connection|upgrade|transfer-encoding|content-length|content-encoding|proxy-.*|sec-.*|expect|te|trailer)$/.test(
        key
      )
    )
      continue
    validateHeaderName(key)
    validateHeaderValue(key, value)
    headers[key] = value
  }
  const body = Buffer.from(['HEAD', 'GET'].includes(method) ? '' : draft.body)
  const plan = await inspectRequest(
    engine,
    rules,
    url,
    method,
    headers,
    '127.0.0.1',
    body.toString(),
    directory
  )
  const route = routeFor(url, plan)
  if (
    port &&
    (route.port === port ||
      route.via?.port === port ||
      (route.optionalHost && defaultPort(route.url) === port))
  )
    throw problem('LOOP', '目标端口与本机代理冲突。')
  const id = plan.hidden
    ? ''
    : capture.start({ method, url, source: 'proxy', type: 'fetch', body: body.toString(), headers })
  if (plan.rule)
    capture.mark(id, { kind: plan.rule.action.kind, id: plan.rule.id, ids: plan.ids }, plan.description)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limit.timeoutMs)
  try {
    const reply = await engine.send(url, {
      onStyle: (style) => capture.style(id, style),
      headers,
      method,
      plan,
      body,
      signal: controller.signal,
      directory
    })
    const fields = getFields(reply.headers)
    const status = reply.statusCode ?? 0
    const bytes = await readBuffer(reply, limit.previewBytes)
    const type = fields['content-type'] ?? 'text/plain'
    const data = privacy.getPreview(await decode(bytes, reply.headers), type)
    capture.finish(id, {
      headers: fields,
      trailers: reply.trailerPlan?.read(),
      status,
      body: data,
      type,
      sizeBytes: bytes.length
    })
    return { id, status, data: data.slice(0, 1024 * 1024), headers: privacy.getHeaders(fields) }
  } catch {
    capture.finish(id, { status: 0, error: '请求发送失败' })
    throw problem('SEND_FAILED', '发送失败，请检查地址、代理规则和目标证书。')
  } finally {
    clearTimeout(timer)
  }
}
export { compose, replay }
