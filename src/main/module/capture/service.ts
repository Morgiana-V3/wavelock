/** 会话内存拥有请求列表和详情，清空或暂停后不能由迟到的响应重新创建记录。 */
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
import { privacy } from './privacy'

type Start = {
  url: URL
  source: Source
  type: string
  method: string
  headers: Fields
  body?: PreviewSource
  isDemo?: boolean
}

type Finish = {
  status: number
  headers?: Fields
  type?: string
  sizeBytes?: number
  body?: PreviewSource
  error?: string
  changes?: number
  changeNote?: string
}

type Side = 'request' | 'response'
type Entry = { summary: Traffic; detail: TrafficDetail; stored: Set<Side> }

/** 复制到调用方自己的详情对象，避免大正文被摘要或其他标签持有。 */
const assign = (detail: TrafficDetail, side: Side, body: PreviewSource) => {
  detail[side === 'request' ? 'requestBody' : 'responseBody'] = privacy.describe(body)
  detail[side === 'request' ? 'requestPreview' : 'responsePreview'] =
    typeof body === 'string' ? undefined : body
}

/** 为工作台各接入方式创建共享的滚动记录。 */
const createCapture = (onChange: () => void) => {
  const entries = new Map<string, Entry>()
  let isPaused = false

  const cache = createBodyCache()
  const discard = (id: string) => {
    cache.remove(id + 'request')
    cache.remove(id + 'response')
    entries.delete(id)
  }

  const store = (entry: Entry, side: Side, input: PreviewSource, mime: string) => {
    const { body, isJson } = privacy.sanitize(input, mime)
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
    const requestHeaders = privacy.getHeaders(request.headers)
    const summary: Traffic = {
      id,
      source: request.source,
      isDemo: request.isDemo,
      method: request.method,
      url: privacy.maskAddress(request.url),
      resource: getResource(request.type),
      startedAt: Date.now(),
      status: null,
      durationMs: 0,
      sizeBytes: 0
    }
    const detail: TrafficDetail = {
      requestHeaders,
      requestBody: '',
      requestOmitted: privacy.omittedHeaders(request.headers),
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
    entry.detail.destination = privacy.maskText(destination)
  }

  /** 流式代理只在全部字节到齐后填充已遮盖的请求预览。 */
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
    summary.durationMs = Math.max(0, Date.now() - summary.startedAt)
    summary.sizeBytes = response.sizeBytes ?? 0
    summary.error = response.error
    if (response.changes) summary.changes = response.changes
    if (response.changeNote) detail.changeNote = response.changeNote
    if (summary.resource === 'other' && response.type) {
      summary.resource = getResource(response.type)
    }
    detail.responseHeaders = privacy.getHeaders(response.headers ?? {})
    detail.responseOmitted = privacy.omittedHeaders(response.headers ?? {})
    store(
      entry,
      'response',
      response.body ?? '',
      detail.responseHeaders['content-type'] ?? response.type ?? ''
    )
    onChange()
  }

  /** 暂停时仅停止新记录，已有请求照常完成。 */
  const toggle = () => {
    isPaused = !isPaused
    onChange()
  }

  return {
    start,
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
    clear: (keepProxy = false) => {
      for (const [id, entry] of entries) {
        if (keepProxy && entry.summary.source === 'proxy') continue
        discard(id)
      }
      onChange()
    }
  }
}

export type Capture = ReturnType<typeof createCapture>
export { createCapture }
