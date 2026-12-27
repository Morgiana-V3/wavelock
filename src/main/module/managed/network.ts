/** 从浏览器视角记录托管页面的网络请求。直连（绕过代理）的请求、缓存命中、CORS 失败和模拟响应都会出现。 */
import { readPreview, previewCapacity, type Capture } from '@/main/module/capture'
import { cancelled } from '@/module/trace'
import type { Fields, PreviewSource, Source } from '@/type/traffic'

type Response = { status: number; headers: Fields; mimeType?: string; fromDiskCache?: boolean }
type Entry = { id: string; method: string; response?: Response; note?: string }
type Send = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>

const lower = (headers: unknown): Fields =>
  Object.fromEntries(
    Object.entries((headers ?? {}) as Record<string, unknown>).map(([key, value]) => [
      key.toLowerCase(),
      String(value)
    ])
  )
const internalPage =
  /^(?:chrome|edge|devtools|chrome-search|chrome-untrusted|chrome-extension|extension)[\w-]*:/i
const opcodes: Record<number, string> = { 1: 'text', 2: 'binary', 8: 'close', 9: 'ping', 10: 'pong' }

const createRecorder = (
  capture: Capture,
  send: Send,
  notes: Map<string, string>,
  source: Extract<Source, 'managed' | 'usb'> = 'managed'
) => {
  const entries = new Map<string, Entry>()
  const sockets = new Map<string, string>()
  /** 不受记录暂停影响，供等待网络空闲使用。 */
  const inflight = new Set<string>()
  let lastActivity = Date.now()

  const close = (requestId: string, status: number, extra: Parameters<Capture['finish']>[1] = { status }) => {
    const entry = entries.get(requestId)
    if (!entry) return
    entries.delete(requestId)
    capture.finish(entry.id, { ...extra, status, changeNote: entry.note ?? notes.get(requestId) })
    notes.delete(requestId)
  }

  const finish = async (requestId: string, entry: Entry, sizeBytes: number) => {
    entries.delete(requestId)
    const note = entry.note ?? notes.get(requestId)
    notes.delete(requestId)
    const { response } = entry
    if (!response) return capture.finish(entry.id, { status: 0, error: '未收到响应头', changeNote: note })
    const type = response.headers['content-type'] || response.mimeType || ''
    let body: PreviewSource = ''
    if (![204, 205, 304].includes(response.status) && entry.method !== 'HEAD') {
      const max = previewCapacity(type)
      if (!max) body = { reason: 'binary' }
      else if (sizeBytes > max + 16 * 1024) body = { reason: 'large' }
      else
        try {
          const result = (await send('Network.getResponseBody', { requestId })) as {
            body: string
            base64Encoded: boolean
          }
          body = result.base64Encoded ? readPreview(Buffer.from(result.body, 'base64'), type) : result.body
        } catch {
          body = { reason: 'unavailable' }
        }
    }
    capture.finish(entry.id, {
      status: response.status,
      headers: response.headers,
      type: response.mimeType,
      sizeBytes,
      body,
      changeNote: note ?? (response.fromDiskCache ? '浏览器缓存' : undefined)
    })
  }

  const handle = (method: string, params: Record<string, unknown>) => {
    const requestId = String(params.requestId ?? '')
    if (!requestId) return
    lastActivity = Date.now()
    switch (method) {
      case 'Network.requestWillBeSent': {
        const request = params.request as {
          url: string
          method: string
          headers: unknown
          postData?: string
          hasPostData?: boolean
        }
        const redirect = params.redirectResponse as Response | undefined
        if (redirect)
          close(requestId, redirect.status, { status: redirect.status, headers: lower(redirect.headers) })
        const url = URL.parse(request.url)
        if (!url || !['http:', 'https:'].includes(url.protocol)) return
        // 新标签页、设置页等浏览器自带页面的请求不属于调试目标。
        if (internalPage.test(String(params.documentURL ?? ''))) return
        inflight.add(requestId)
        const wallTime = typeof params.wallTime === 'number' ? Math.round(params.wallTime * 1000) : undefined
        const id = capture.start({
          source,
          url,
          method: request.method,
          headers: lower(request.headers),
          type: String(params.type ?? 'Other'),
          body: request.hasPostData && !request.postData ? { reason: 'unavailable' } : request.postData,
          startedAt: wallTime
        })
        if (id) entries.set(requestId, { id, method: request.method })
        return
      }
      case 'Network.responseReceived': {
        const entry = entries.get(requestId)
        const response = params.response as Response
        if (entry) entry.response = { ...response, headers: lower(response.headers) }
        return
      }
      case 'Network.loadingFinished': {
        inflight.delete(requestId)
        const entry = entries.get(requestId)
        if (entry) void finish(requestId, entry, Number(params.encodedDataLength ?? 0))
        return
      }
      case 'Network.loadingFailed': {
        inflight.delete(requestId)
        const text = String(params.errorText ?? '')
        const reason = params.blockedReason
          ? '已拦截：' + String(params.blockedReason)
          : params.corsErrorStatus
            ? 'CORS：' + String((params.corsErrorStatus as { corsError?: string }).corsError ?? '')
            : params.canceled
              ? cancelled
              : (text.match(/^net::ERR_[A-Z_]+/)?.[0] ?? (text || '请求未完成'))
        close(requestId, 0, { status: 0, error: reason })
        return
      }
      case 'Network.webSocketCreated': {
        const url = URL.parse(String(params.url ?? ''))
        if (!url) return
        const id = capture.start({ source, url, method: 'GET', headers: {}, type: 'websocket' })
        if (id) {
          entries.set(requestId, { id, method: 'GET' })
          sockets.set(requestId, id)
        }
        return
      }
      case 'Network.webSocketHandshakeResponseReceived': {
        const response = params.response as Response
        close(requestId, response.status, {
          status: response.status,
          headers: lower(response.headers),
          type: 'websocket'
        })
        return
      }
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived': {
        const id = sockets.get(requestId)
        const frame = params.response as { opcode: number; payloadData: string } | undefined
        if (!id || !frame) return
        const binary = frame.opcode === 2
        const data = binary ? Buffer.from(frame.payloadData, 'base64') : Buffer.from(frame.payloadData)
        const text = binary ? '' : frame.payloadData
        capture.storeFrame(id, {
          direction: method.endsWith('Sent') ? 'send' : 'receive',
          at: Date.now(),
          type: opcodes[frame.opcode] ?? 'other',
          size: data.length,
          text: text.slice(0, 8192),
          hex: binary ? data.subarray(0, 8192).toString('hex') : undefined,
          limited: data.length > 8192 ? 'truncated' : undefined
        })
        return
      }
      case 'Network.webSocketClosed':
        sockets.delete(requestId)
        close(requestId, 0, { status: 0, error: '连接已关闭' })
        return
    }
  }

  return {
    handle,
    note: (requestId: string, text: string) => {
      const entry = entries.get(requestId)
      if (entry) entry.note = text
      else notes.set(requestId, text)
    },
    get inflight() {
      return inflight.size
    },
    get lastActivity() {
      return lastActivity
    },
    dispose: () => {
      for (const key of [...entries.keys()]) close(key, 0, { status: 0, error: '页面已关闭' })
      sockets.clear()
      inflight.clear()
    }
  }
}

export type Recorder = ReturnType<typeof createRecorder>
export { createRecorder }
