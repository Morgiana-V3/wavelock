/** 移除逐跳字段。手机共享和内置项目预览额外限制跨来源传递的字段。 */
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http'

const hopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])
const allowedWhenMapped = new Set([
  'accept',
  'accept-language',
  'content-type',
  'content-length',
  'range',
  'origin',
  'access-control-request-method',
  'access-control-request-headers',
  'user-agent',
  'sec-fetch-dest',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions'
])

/** 代理模式保留端到端字段。共享预览入口额外移除凭据。 */
const filterHeaders = (headers: IncomingHttpHeaders, mode: 'pass' | 'mappedRequest' | 'mappedResponse') => {
  const fields: OutgoingHttpHeaders = Object.create(null)
  const extra =
    headers.connection
      ?.toLowerCase()
      .split(',')
      .map((name) => name.trim()) ?? []
  for (const [key, value] of Object.entries(headers)) {
    if (key.startsWith(':') || !value || hopHeaders.has(key) || extra.includes(key)) continue
    if (mode === 'mappedRequest' && !allowedWhenMapped.has(key)) continue
    if (
      mode === 'mappedResponse' &&
      [
        'set-cookie',
        'set-cookie2',
        'www-authenticate',
        'strict-transport-security',
        'alt-svc',
        'clear-site-data'
      ].includes(key)
    )
      continue
    fields[key] = value
  }
  return fields
}

export { filterHeaders }
