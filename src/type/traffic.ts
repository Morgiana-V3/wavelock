/** 工作台只接收经过筛选的摘要，正文按需获取。 */
export type Source = 'phone' | 'proxy' | 'managed' | 'usb'
export type Resource = 'api' | 'document' | 'script' | 'style' | 'image' | 'ws' | 'other'
export type RuleKind = 'native' | 'mock' | 'forward' | 'host' | 'observe' | 'skip'
export type Fields = Record<string, string>
/** 区分原始文本和采集端的缺失原因，避免对说明文字执行 JSON 解析。 */
export type PreviewReason = 'large' | 'unavailable' | 'binary' | 'encoding' | 'evicted' | 'storage'
export type DetailSide = 'none' | 'request' | 'response' | 'both'
export type BodyPreview = { reason: PreviewReason } | { image: string }
export type PreviewSource = string | BodyPreview

export type Traffic = {
  style?: { color?: string; backgroundColor?: string; fontStyle?: string; fontWeight?: string }
  id: string
  source: Source
  /** USB 手机经过本机代理的请求，来源仍为 proxy */
  isPhone?: boolean
  method: string
  url: string
  resource: Resource
  /** 本地开始时间，Unix 毫秒 */
  startedAt: number
  /** 未完成时为空，网络错误为 0 */
  status: number | null
  requestBodyReady?: boolean
  durationMs: number
  sizeBytes: number
  /** 当前响应中实际替换的字段数 */
  changes?: number
  rule?: RuleKind
  /** 规则仍存在时可从详情直接编辑 */
  ruleIds?: string[]
  ruleId?: string
  error?: string
}

export type TrafficDetail = {
  requestHeaders: Fields
  requestBody: string
  responseHeaders: Fields
  responseTrailers?: Fields
  responseBody: string
  /** 仅选中后读取，图片字节不进入请求列表、导出或 Agent 工具。 */
  requestPreview?: BodyPreview
  responsePreview?: BodyPreview
  destination?: string
  changeNote?: string
}
