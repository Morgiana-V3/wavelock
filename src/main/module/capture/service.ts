/** 会话内存拥有请求列表和详情，清空或暂停后不能由迟到的响应重新创建记录。 */
import { problem } from '@/main/lib/result'
import type { Frame, FlowMode, SocketMessage } from '@/module/debug'
import { observeFrames } from './frames'
import type { Flow } from '../proxy/ws-flow'
import { randomUUID } from 'node:crypto'
import { limit } from '@/config/limit'
import { getResource } from '@/tool/traffic'
import type {
  Traffic,
  TrafficDetail,
  Fields,
  Source,
  RuleKind,
  PreviewSource,
  DetailSide
} from '@/type/traffic'
import { createBodyCache } from './cache'
import { address, describe, getHeaders, sanitize } from './preview'

type Start = {
  style?: Traffic['style']
  url: URL
  source: Source
  type: string
  method: string
  headers: Fields
  body?: PreviewSource
  isPhone?: boolean
  startedAt?: number
}

type Finish = {
  status: number
  headers?: Fields
  trailers?: Fields
  type?: string
  sizeBytes?: number
  body?: PreviewSource
  error?: string
  durationMs?: number
  changes?: number
  changeNote?: string
}

type Side = 'request' | 'response'
/** 录制按记录的先后顺序跟踪请求 */
type Observer = (kind: 'start' | 'finish', summary: Traffic) => void
type Entry = { summary: Traffic; detail: TrafficDetail; stored: Set<Side> }

/** 复制到调用方自己的详情对象，避免大正文被摘要或其他标签持有。 */
const assign = (detail: TrafficDetail, side: Side, body: PreviewSource) => {
  detail[side === 'request' ? 'requestBody' : 'responseBody'] = describe(body)
  detail[side === 'request' ? 'requestPreview' : 'responsePreview'] =
    typeof body === 'string' ? undefined : body
}

/** 为工作台各接入方式创建共享的滚动记录。 */
const createCapture = (onChange: () => void) => {
  const frames = new Map<string, Frame[]>()
  let sequence = 0
  const flows = new Map<string, Flow>()
  const entries = new Map<string, Entry>()
  let isPaused = false
  const observers = new Set<Observer>()
  const storeFrame = (id: string, item: Frame) => {
    if (!entries.has(id) || isPaused) return
    const list = frames.get(id) ?? []
    list.push({ ...item, seq: ++sequence })
    if (list.length > 200) list.shift()
    frames.set(id, list)
    if (frames.size > 16) frames.delete(frames.keys().next().value!)
  }

  const cache = createBodyCache()
  const discard = (id: string) => {
    cache.remove(id + 'request')
    cache.remove(id + 'response')
    entries.delete(id)
    frames.delete(id)
    flows.get(id)?.release()
    flows.delete(id)
  }

  const store = (entry: Entry, side: Side, input: PreviewSource, mime: string) => {
    const { body, isJson } = sanitize(input, mime)
    if (side === 'response' && entry.summary.resource === 'other') {
      if (isJson) entry.summary.resource = 'api'
      else if (typeof body !== 'string' && 'image' in body) entry.summary.resource = 'image'
    }
    const stored = cache.store(entry.summary.id + side, body)
    if (stored) entry.stored.add(side)
    else entry.stored.delete(side)
    assign(entry.detail, side, stored ? '' : body)
  }

  const loadDetail = async (id: string, side: DetailSide = 'both') => {
    const entry = entries.get(id)
    if (!entry) return
    const detail = { ...entry.detail }
    for (const name of ['request', 'response'] as const) {
      if (side !== name && side !== 'both') assign(detail, name, '')
      else if (entry.stored.has(name)) assign(detail, name, await cache.load(id + name))
    }
    if (entries.get(id) === entry) return detail
  }

  /** 登记请求，不记录时返回空字符串，后续动作会自然忽略。 */
  const start = (request: Start) => {
    if (isPaused) return ''
    const id = randomUUID()
    const requestHeaders = getHeaders(request.headers)
    const summary: Traffic = {
      id,
      source: request.source,
      style: request.style,
      ...(request.isPhone && { isPhone: true }),
      method: request.method,
      url: address(request.url),
      resource: getResource(request.type),
      startedAt: request.startedAt ?? Date.now(),
      status: null,
      durationMs: 0,
      sizeBytes: 0
    }
    const detail: TrafficDetail = {
      requestHeaders,
      requestBody: '',
      responseHeaders: {},
      responseBody: ''
    }
    if (entries.size >= limit.requests) {
      const oldest = entries.keys().next().value
      if (oldest) {
        discard(oldest)
      }
    }
    const entry: Entry = { summary, detail, stored: new Set() }
    entries.set(id, entry)
    if (request.body) store(entry, 'request', request.body, requestHeaders['content-type'] ?? '')
    for (const observer of observers) observer('start', summary)
    onChange()
    return id
  }

  /** 标记命中的规则及其实际去向。 */
  const mark = (id: string, rule: { kind: RuleKind; id: string; ids?: string[] }, destination: string) => {
    const entry = entries.get(id)
    if (!entry) return
    entry.summary.rule = rule.kind
    entry.summary.ruleId = rule.id
    if (rule.ids && rule.ids.length > 1) entry.summary.ruleIds = rule.ids
    entry.detail.destination = destination
  }

  /** 流式代理只在全部字节到齐后填充请求预览。 */
  const setRequestBody = (id: string, body: PreviewSource) => {
    const entry = entries.get(id)
    if (!entry) return
    if (!body) return
    store(entry, 'request', body, entry.detail.requestHeaders['content-type'] ?? '')
    entry.summary.requestBodyReady = true
    onChange()
  }

  /** 补齐本次请求的结果。 */
  const finish = (id: string, response: Finish) => {
    const entry = entries.get(id)
    if (!entry || entry.summary.status !== null) return

    const { summary, detail } = entry
    summary.status = response.status
    if (response.status === 101) summary.resource = 'ws'
    summary.durationMs = response.durationMs ?? Math.max(0, Date.now() - summary.startedAt)
    summary.sizeBytes = response.sizeBytes ?? 0
    summary.error = response.error
    if (response.changes) summary.changes = response.changes
    if (response.changeNote) detail.changeNote = response.changeNote
    if (summary.resource === 'other' && response.type) {
      summary.resource = getResource(response.type)
    }
    detail.responseHeaders = getHeaders(response.headers ?? {})
    if (response.trailers) {
      detail.responseTrailers = getHeaders(response.trailers)
    }
    store(
      entry,
      'response',
      response.body ?? '',
      detail.responseHeaders['content-type'] ?? response.type ?? ''
    )
    for (const observer of observers) observer('finish', summary)
    onChange()
  }

  /** 暂停时仅停止新记录，已有请求照常完成。 */
  const toggle = () => {
    isPaused = !isPaused
    onChange()
  }

  return {
    start,
    observe: (observer: Observer) => {
      observers.add(observer)
      return () => observers.delete(observer)
    },
    style: (id: string, style: Traffic['style']) => {
      const entry = entries.get(id)
      if (entry && style) entry.summary.style = style
    },
    storeFrame,
    clearFrames: (id: string) => frames.delete(id),
    sendFrame: (id: string, message: SocketMessage) => {
      const flow = flows.get(id)
      if (!flow) throw problem('WS_MESSAGE', 'WebSocket 连接已关闭')
      const frame = flow.inject(message)
      observeFrames(message.direction, (item) => storeFrame(id, { ...item, manual: true }))(frame)
    },
    getFrames: (id: string) => frames.get(id) ?? [],
    bindFlow: (id: string, flow: Flow) => {
      if (entries.has(id)) flows.set(id, flow)
      else flow.release()
      return () => flows.delete(id)
    },
    getFlow: (id: string) => flows.get(id)?.state(),
    controlFlow: (id: string, side: Frame['direction'], mode: FlowMode) => {
      const flow = flows.get(id)
      if (!flow) throw problem('WS_MESSAGE', 'WebSocket 连接已关闭')
      return flow.set(side, mode)
    },
    mark,
    setRequestBody,
    finish,
    toggle,
    get isPaused() {
      return isPaused
    },
    getRequests: () => Array.from(entries.values(), (entry) => entry.summary),
    loadDetail,
    /** 仅用于同步字段编辑，超出可编辑阈值的正文由 loadDetail 按需读取。 */
    getDetail: (id: string) => entries.get(id)?.detail,
    clear: () => {
      for (const id of entries.keys()) discard(id)
      onChange()
    }
  }
}

export type Capture = ReturnType<typeof createCapture>
export { createCapture }
