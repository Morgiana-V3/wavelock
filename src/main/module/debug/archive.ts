/** HAR 1.2 保存脱敏后的文本和已识别的栅格图片。读入前完整校验，历史数据不会发起请求。 */
import { readPreview } from '../capture/decode'
import { z } from 'zod'
import type { Capture } from '@/main/module/capture'
import { problem } from '@/main/lib/result'
import { limit } from '@/config/limit'
const headers = z
  .array(z.object({ name: z.string().max(256), value: z.string().max(32768) }))
  .max(500)
  .default([])
const schema = z.object({
  log: z.object({
    entries: z
      .array(
        z.object({
          startedDateTime: z.string(),
          time: z.number(),
          request: z.object({
            url: z.url({ protocol: /^https?$/ }),
            method: z.string().regex(/^[A-Z]+$/),
            headers,
            postData: z.object({ text: z.string().optional() }).optional()
          }),
          response: z.object({
            status: z.int().min(0).max(599),
            headers,
            _trailers: headers.optional(),
            content: z.object({
              text: z.string().optional(),
              encoding: z.string().optional(),
              size: z.number(),
              mimeType: z.string()
            })
          })
        })
      )
      .max(limit.requests)
  })
})
const fields = (headers: z.infer<typeof schema>['log']['entries'][number]['request']['headers']) =>
  Object.fromEntries(headers.map((h) => [h.name.toLowerCase(), h.value]))
const restore = (capture: Capture, text: string) => {
  if (capture.isPaused) throw problem('PAUSED', '请先恢复记录。')
  const data = schema.safeParse(JSON.parse(text))
  if (!data.success) throw problem('HAR_FORMAT', 'HAR 格式有误或超过 500 条。')
  for (const entry of data.data.log.entries) {
    const { request: req, response: res } = entry
    const id = capture.start({
      source: 'proxy',
      url: new URL(req.url),
      method: req.method,
      type: res.content.mimeType,
      headers: fields(req.headers),
      startedAt: Date.parse(entry.startedDateTime) || Date.now(),
      body: req.postData?.text
    })
    capture.finish(id, {
      status: res.status,
      headers: fields(res.headers),
      trailers: res._trailers && fields(res._trailers),
      type: res.content.mimeType,
      body:
        res.content.encoding === 'base64' && res.content.text
          ? readPreview(Buffer.from(res.content.text, 'base64'), res.content.mimeType)
          : res.content.encoding
            ? { reason: 'binary' }
            : res.content.text,
      durationMs: Math.max(0, entry.time),
      sizeBytes: Math.max(0, res.content.size),
      changeNote: 'HAR 导入'
    })
  }
  return { count: data.data.log.entries.length }
}
const pairs = (headers: Record<string, string>) =>
  Object.entries(headers).map(([name, value]) => ({ name, value }))
const archive = async (capture: Capture, ids?: string[]) => {
  const entries = []
  let size = 0
  for (const r of capture.getRequests()) {
    if ((ids && !ids.includes(r.id)) || !/^https?:/.test(r.url)) continue
    const d = await capture.loadDetail(r.id)
    if (!d) continue
    const image = d.responsePreview && 'image' in d.responsePreview ? d.responsePreview.image : undefined
    const common = { cookies: [], headersSize: -1, httpVersion: '', bodySize: -1 }
    const entry = {
      startedDateTime: new Date(r.startedAt).toISOString(),
      time: r.durationMs,
      request: {
        ...common,
        method: r.method,
        url: r.url,
        headers: pairs(d.requestHeaders),
        queryString: Array.from(new URL(r.url).searchParams, ([name, value]) => ({ name, value })),
        postData:
          d.requestBody && !d.requestPreview
            ? { mimeType: d.requestHeaders['content-type'] ?? 'text/plain', text: d.requestBody }
            : undefined
      },
      response: {
        ...common,
        status: r.status ?? 0,
        statusText: '',
        headers: pairs(d.responseHeaders),
        _trailers: d.responseTrailers && pairs(d.responseTrailers),
        redirectURL: d.responseHeaders.location ?? '',
        content: {
          size: r.sizeBytes,
          mimeType: d.responseHeaders['content-type'] ?? 'application/octet-stream',
          encoding: image ? 'base64' : undefined,
          text: image ? image.slice(image.indexOf(',') + 1) : d.responsePreview ? undefined : d.responseBody
        }
      },
      cache: {},
      timings: { send: 0, wait: r.durationMs, receive: 0 }
    }
    size += Buffer.byteLength(JSON.stringify(entry))
    if (size > 47 * 1024 * 1024) throw problem('HAR_SIZE', '请减少所选请求再导出。')
    entries.push(entry)
  }
  return {
    data: JSON.stringify({
      log: { version: '1.2', creator: { name: 'WAVELOCK', version: '0.10' }, entries }
    }),
    count: entries.length
  }
}
export { archive, restore }
