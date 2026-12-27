/** 默认流式发送。仅为明确设置了字段修改的开发接口缓存一份有限响应。 */
import type { ServerResponse } from 'node:http'
import type { Reply } from '@/main/module/engine'
import { limit } from '@/config/limit'
import { filterHeaders } from '@/main/module/relay'
import type { Capture } from '@/main/module/capture'
import { isJson, type ResponseEdit } from '@/module/response'
import { replaceFields } from './fields'
import { createPreview, getFields } from './preview'

type Options = {
  incoming: Reply
  response: ServerResponse
  capture: Capture
  id: string
  isMapped: boolean
  edit?: ResponseEdit
}

const canEdit = (incoming: Reply) => {
  const headers = incoming.headers
  const status = incoming.statusCode ?? 0
  return (
    isJson(headers['content-type']) &&
    status >= 200 &&
    ![204, 205, 206, 304].includes(status) &&
    !headers['content-range'] &&
    !headers['signature'] &&
    !headers['signature-input'] &&
    !headers['content-digest'] &&
    Number(headers['content-length'] ?? 0) <= limit.editBytes
  )
}

const sendResponse = async ({ incoming, response, capture, id, isMapped, edit }: Options) => {
  const status = incoming.statusCode ?? 502
  const type = incoming.headers['content-type']
  const fields = filterHeaders(incoming.headers, isMapped ? 'mappedResponse' : 'pass')
  if (isMapped) fields['cache-control'] = 'no-store'
  const plan =
    response.req.httpVersion === '1.1' && response.req.method !== 'HEAD' && ![204, 205, 304].includes(status)
      ? incoming.trailerPlan
      : undefined
  const writeHead = () => {
    if (plan) {
      delete fields['content-length']
      fields.trailer = plan.names.join(', ')
    }
    response.writeHead(status, fields)
  }
  const sendTrailers = () => {
    if (!plan || response.destroyed) return
    const trailers = plan.read()
    response.addTrailers(trailers)
    return trailers
  }
  const finishBody = (data: Buffer) => {
    writeHead()
    const trailers = sendTrailers()
    response.end(data)
    return trailers
  }
  const capturedHeaders = () => {
    const headers = getFields(incoming.headers)
    if (plan) {
      delete headers['content-length']
      headers.trailer = plan.names.join(', ')
      headers['transfer-encoding'] = 'chunked'
    }
    return headers
  }

  /** 已读取的前缀和剩余数据依次写入，超限时不会截断或重复。 */
  const stream = (changeNote?: string, prefix?: Buffer) => {
    if (response.destroyed) return incoming.destroy()
    writeHead()
    if (id) {
      const preview = createPreview(incoming.headers)
      if (prefix) preview.write(prefix)
      incoming.on('data', preview.write)
      incoming.once('end', () =>
        capture.finish(id, {
          status,
          type,
          headers: capturedHeaders(),
          trailers: sendTrailers(),
          body: preview.read(),
          sizeBytes: preview.sizeBytes,
          changeNote
        })
      )
    } else if (plan) incoming.once('end', sendTrailers)
    if (prefix) response.write(prefix)
    incoming.pipe(response)
  }
  if (!edit) return stream()
  const unavailable = '响应过大、受签名保护或类型不支持，已保留原始响应。'
  if (!canEdit(incoming)) return stream(unavailable)
  const chunks: Buffer[] = []
  const preview = createPreview(incoming.headers)
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    const data = Buffer.from(chunk)
    chunks.push(data)
    preview.write(data)
    if (preview.sizeBytes > limit.editBytes) break
  }
  if (response.destroyed) return incoming.destroy()
  if (preview.sizeBytes > limit.editBytes) {
    const prefix = Buffer.concat(chunks)
    if (!incoming.readableEnded) return stream(unavailable, prefix)
    const trailers = finishBody(prefix)
    capture.finish(id, {
      status,
      type,
      trailers,
      headers: capturedHeaders(),
      body: preview.read(),
      sizeBytes: prefix.length,
      changeNote: unavailable
    })
    return
  }
  const text = preview.read()
  const result = typeof text === 'string' ? replaceFields(text, edit) : undefined
  if (!result?.changes) {
    const trailers = finishBody(Buffer.concat(chunks))
    capture.finish(id, {
      status,
      type,
      trailers,
      headers: capturedHeaders(),
      body: text,
      sizeBytes: preview.sizeBytes,
      changeNote: result?.changeNote ?? unavailable
    })
    return
  }

  const data = Buffer.from(result.body)
  const headers = capturedHeaders()
  for (const name of [
    'content-encoding',
    'transfer-encoding',
    'etag',
    'last-modified',
    'accept-ranges',
    'content-md5',
    'digest',
    'repr-digest'
  ]) {
    delete fields[name]
    delete headers[name]
  }
  if (!plan) fields['content-length'] = headers['content-length'] = String(data.length)
  fields['cache-control'] = headers['cache-control'] = 'no-store'
  const trailers = finishBody(data)
  capture.finish(id, {
    status,
    type,
    headers,
    trailers,
    body: result.body,
    sizeBytes: data.length,
    changes: result.changes
  })
}
export { sendResponse }
