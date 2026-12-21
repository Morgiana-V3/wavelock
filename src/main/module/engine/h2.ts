/** 只有显式选择 HTTP/2 时才协商上游协议。未协商到 h2 时，发送请求前交回 HTTP/1.1。 */
import { connect, type OutgoingHttpHeaders } from 'node:http2'
import { TLSSocket } from 'node:tls'
import { dial, type Options, type routeFor } from './connection'
import type { Reply } from './http'
import type { Readable } from 'node:stream'
import { limit } from '@/config/limit'
import { upload } from './speed'
const sendH2 = async (
  route: ReturnType<typeof routeFor>,
  options: Options,
  body: Readable | Buffer,
  speed?: string
) => {
  const socket = await dial(route, options.signal, true, true)
  if (!(socket instanceof TLSSocket) || socket.alpnProtocol !== 'h2') {
    socket.destroy()
    return
  }
  const client = connect(route.url.origin, { createConnection: () => socket })
  const headers: OutgoingHttpHeaders = {
    ':authority': route.url.host,
    ':method': options.method,
    ':path': route.url.pathname + route.url.search
  }
  for (const [k, v] of Object.entries(options.headers)) {
    if (
      !k.startsWith(':') &&
      ![
        'host',
        'te',
        'proxy-connection',
        'connection',
        'upgrade',
        'transfer-encoding',
        'keep-alive'
      ].includes(k)
    )
      headers[k] = v
  }
  return new Promise<Reply>((resolve, reject) => {
    client.on('error', reject)
    const stream = client.request(headers, { signal: options.signal, endStream: false })
    stream.setTimeout(limit.timeoutMs, () => stream.destroy(new Error('HTTP/2 超时')))
    stream.on('error', reject)
    stream.once('close', () => {
      client.destroy()
      if (!stream.readableEnded) reject(new Error('HTTP/2 中断'))
    })
    stream.once('response', (fields) => {
      const { ':status': statusCode, ...other } = fields
      resolve(Object.assign(stream, { statusCode, headers: other }))
    })
    upload(body, stream, speed, options.signal)
  })
}
export { sendH2 }
