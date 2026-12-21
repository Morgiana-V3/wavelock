/** 只连接应用自己创建的隔离窗口。按目标来源监听，请求在未命中规则时交还 Chromium。 */
import type { Debugger } from 'electron'
import { limit } from '@/config/limit'
import { getErrorCode } from '@/main/lib/result'
import { readPreview, previewCapacity, type Capture } from '@/main/module/capture'
import { relay } from '@/main/module/relay'
import { getPatterns, type Rule } from '@/module/rule'
import { demoHost } from '@/module/rule/document'
import type { RuleEngine } from '@/main/module/engine'
import { inspectRequest } from '@/main/module/engine/inspect'
import type { PreviewSource } from '@/type/traffic'
import { pausedSchema, networkSchema, bodySchema, type Paused, type ResponseInfo } from './dto'

type Options = {
  isInspectingPage: () => boolean
  protocol: Debugger
  origin: string
  isDemo: boolean
  capture: Capture
  engine: RuleEngine
  getRules: () => Rule[]
  getDirectory?: () => string | undefined
  onError: (message: string) => void
}

type Pending = { id: string; method: string; response?: ResponseInfo }

/** 注册当前窗口的调试事件，返回统一清理函数。 */
const attachNetwork = async (options: Options) => {
  const { protocol, origin, capture, getRules, onError } = options
  const pending = new Map<string, Pending>()
  const controller = new AbortController()
  const signal = controller.signal

  const send = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (signal.aborted) return
    return protocol.sendCommand(method, params)
  }

  const closeEntry = (networkId: string, error: string) => {
    const entry = pending.get(networkId)
    if (!entry) return
    pending.delete(networkId)
    capture.finish(entry.id, { status: 0, error })
  }

  const proceed = (requestId: string) => send('Fetch.continueRequest', { requestId })

  const handleRequest = async (input: Paused) => {
    const { request, requestId, networkId, resourceType } = input
    const url = URL.parse(request.url)
    if (!url || !['http:', 'https:'].includes(url.protocol)) return proceed(requestId)
    const isDemo = options.isDemo && url.origin === origin
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value])
    )
    const target = isDemo ? new URL(url.pathname + url.search, 'http://' + demoHost) : url
    const directory = options.getDirectory?.()
    const plan = await inspectRequest(
      options.engine,
      getRules(),
      target,
      request.method,
      headers,
      undefined,
      request.postData,
      directory
    )
    const { rule } = plan
    if (signal.aborted) return
    if (!plan.hits.length && url.origin !== origin) return proceed(requestId)
    const shouldRelay = plan.hits.some(
      (hit) => hit.matcher !== 'enable://capture' && hit.matcher !== 'enable://hide'
    )

    // 开发者工具会为源码视图重新读取页面和 CSS。这些请求没有 Network 事件，仍需使用原转发规则。
    const isToolRead = !networkId && request.method === 'GET' && options.isInspectingPage()
    const id =
      isToolRead || plan.hidden
        ? ''
        : capture.start({
            source: 'desktop',
            isDemo,
            url,
            method: request.method,
            headers,
            type: resourceType,
            body: request.hasPostData && !request.postData ? { reason: 'unavailable' } : request.postData
          })
    if (!networkId && id && !shouldRelay) {
      capture.finish(id, { status: 0, error: '浏览器未提供网络标识' })
    }
    if (networkId && id) {
      pending.set(networkId, { id, method: request.method })
    }

    if (rule) capture.mark(id, { kind: rule.action.kind, id: rule.id, ids: plan.ids }, plan.description)
    if (!shouldRelay) return proceed(requestId)
    // CDP 不保证提供上传文件的完整字节，拒绝把不完整的表单静默发给开发端。
    if (
      request.hasPostData &&
      (!request.postData || !/json|x-www-form-urlencoded|^text\//i.test(headers['content-type'] ?? ''))
    ) {
      onError('文件或二进制请求不支持转发，请关闭对应的转发规则。')
      return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    }

    const reply = await relay.respond({
      onStyle: (style) => capture.style(id, style),
      directory,
      engine: options.engine,
      plan,
      isDesktop: true,
      url: isDemo && !plan.mapped ? url : target,
      method: request.method,
      headers,
      body: Buffer.from(request.postData ?? ''),
      signal
    })
    if (signal.aborted) return
    const responseHeaders = Object.entries(reply.headers).map(([name, value]) => ({ name, value }))
    if (networkId) {
      pending.delete(networkId)
    }
    try {
      await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: reply.status,
        responseHeaders,
        body: reply.body.toString('base64')
      })
    } catch (error) {
      capture.finish(id, { status: 0, error: '交付规则响应失败' })
      throw error
    }
    capture.finish(id, {
      status: reply.status,
      headers: reply.headers,
      sizeBytes: reply.body.length,
      body: readPreview(reply.body, reply.headers['content-type'], reply.headers['content-encoding'])
    })
  }

  const finishRequest = async (networkId: string, entry: Pending, sizeBytes: number) => {
    const { id, response } = entry
    if (!response) {
      capture.finish(id, { status: 0, error: '未收到响应头' })
      return
    }

    let body: PreviewSource = ''
    const type =
      Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ||
      response.mimeType
    const max = previewCapacity(type)
    if (![204, 205, 304].includes(response.status) && entry.method !== 'HEAD') {
      if (!max) body = { reason: 'binary' }
      else if (sizeBytes > max + 16 * 1024) body = { reason: 'large' }
      else
        try {
          // Chromium 已解压响应。只有 base64 分支还需要按真实字节解码。
          const result = bodySchema.parse(await send('Network.getResponseBody', { requestId: networkId }))
          body = result.base64Encoded ? readPreview(Buffer.from(result.body, 'base64'), type) : result.body
        } catch {
          if (!signal.aborted) body = { reason: 'unavailable' }
        }
    }
    capture.finish(id, {
      status: response.status,
      headers: response.headers,
      type: response.mimeType,
      sizeBytes,
      body
    })
  }

  const handleMessage = (_event: Electron.Event, method: string, params: unknown) => {
    if (method === 'Fetch.requestPaused') {
      const input = pausedSchema.safeParse(params)
      if (!input.success) {
        // 消息结构变化时释放所有暂停中的请求，避免页面一直等待。
        onError('调试协议格式发生变化，请重新打开调试窗口。')
        dispose()
        return
      }
      const { requestId, networkId } = input.data
      void handleRequest(input.data).catch(async (error) => {
        if (signal.aborted) return
        console.warn('调试请求处理失败', getErrorCode(error))
        if (networkId) {
          closeEntry(networkId, '请求处理失败')
        }
        await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch((failure) => {
          console.warn('结束调试请求失败', getErrorCode(failure))
        })
      })
      return
    }
    if (
      ![
        'Network.requestWillBeSent',
        'Network.responseReceived',
        'Network.loadingFinished',
        'Network.loadingFailed'
      ].includes(method)
    )
      return
    const info = networkSchema.safeParse(params)
    if (!info.success) return
    const { requestId, response, redirectResponse, encodedDataLength, errorText } = info.data
    const entry = pending.get(requestId)
    if (!entry) return

    if (redirectResponse) {
      pending.delete(requestId)
      capture.finish(entry.id, { status: redirectResponse.status, headers: redirectResponse.headers })
      return
    }
    if (response) {
      entry.response = response
    }
    if (method === 'Network.loadingFinished') {
      pending.delete(requestId)
      void finishRequest(requestId, entry, encodedDataLength ?? 0)
    }
    if (method === 'Network.loadingFailed') {
      closeEntry(requestId, errorText?.match(/^net::ERR_[A-Z_]+/)?.[0] ?? '请求未完成')
    }
  }

  const handleDetach = (_event: Electron.Event, reason: string) => {
    if (signal.aborted) return
    dispose()
    // 用户主动关窗时调试协议先于窗口销毁，工作台随后显示重开入口。
    if (reason === 'target closed') return
    onError('调试连接已断开，请关闭目标窗口后重新打开。')
  }

  const dispose = () => {
    if (signal.aborted) return
    controller.abort()
    protocol.off('message', handleMessage)
    protocol.off('detach', handleDetach)
    for (const key of pending.keys()) {
      closeEntry(key, '窗口已关闭')
    }
    if (protocol.isAttached()) {
      protocol.detach()
    }
  }

  /** 只给当前站点及用户已启用的域名注册调试回调。请求到达后仍需逐一核对路径。 */
  const refresh = async () => {
    const patterns = new Set([origin + '/*'])
    for (const rule of getRules()) {
      if (!rule.isEnabled || rule.action.kind === 'skip') continue
      for (const entry of getPatterns(rule)) {
        const schemes = entry.protocol ? [entry.protocol] : ['http', 'https']
        for (const scheme of schemes) {
          const host = scheme + '://' + entry.hostname
          if (!entry.wildcard) {
            patterns.add(host + '/*')
            patterns.add(host + ':*/*')
          }
          if (entry.wildcard || rule.includeChildren) {
            const prefix = scheme + '://*.' + entry.hostname
            patterns.add(prefix + '/*')
            patterns.add(prefix + ':*/*')
          }
        }
      }
    }
    await send('Fetch.enable', {
      patterns: Array.from(patterns, (urlPattern) => ({ urlPattern, requestStage: 'Request' }))
    })
  }

  try {
    protocol.attach('1.3')
    protocol.on('message', handleMessage)
    protocol.on('detach', handleDetach)
    await send('Network.enable', {
      maxPostDataSize: limit.uploadBytes,
      maxResourceBufferSize: limit.previewBytes + 16 * 1024,
      maxTotalBufferSize: limit.previewBytes * 2
    })
    await send('Network.setCacheDisabled', { cacheDisabled: true })
    await refresh()
  } catch (error) {
    dispose()
    throw error
  }
  return { dispose, refresh }
}

export { attachNetwork }
