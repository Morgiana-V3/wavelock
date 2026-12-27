/** 以浏览器提供的资源类型为准，手机请求通过响应类型补充分类。 */
import type { Resource, Traffic } from '@/type/traffic'

/** 将 Chromium 类型或媒体类型归入工作台筛选组。 */
export const getResource = (hint: string): Resource => {
  const value = hint.toLowerCase()
  if (value === 'websocket' || value === 'ws') return 'ws'
  if (value === 'xhr' || value === 'fetch' || value.includes('json')) return 'api'
  if (value === 'document' || value.includes('text/html')) return 'document'
  if (value === 'script' || value.includes('javascript')) return 'script'
  if (value === 'stylesheet' || value.includes('text/css')) return 'style'
  if (value.startsWith('image')) return 'image'
  return 'other'
}

/** 提取路径作列表标题，保留查询参数供详情面板单独展示。 */
export const getPath = (url: string) => URL.parse(url)?.pathname ?? url

export const filters = ['all', 'api', 'document', 'script', 'style', 'image', 'ws', 'other'] as const
export type Filter = (typeof filters)[number]

export type Conditions = {
  term: string
  category: Filter
  source: 'all' | 'phone' | 'proxy' | 'https' | 'managed' | 'usb'
  hasError: boolean
}

/** 所有筛选项的初始值。 */
export const createConditions = (): Conditions => ({
  term: '',
  category: 'all',
  source: 'all',
  hasError: false
})

/** 外部代理已完成 TLS 握手并解析到真实 HTTP 方法的请求。 */
export const isHttpsRequest = (request?: Traffic) =>
  Boolean(request?.source === 'proxy' && request.method !== 'CONNECT' && request.url.startsWith('https://'))

/** USB 手机的请求，包括从网页直接采集的和经过本机代理的。 */
export const isUsbRequest = (request: Traffic) => request.source === 'usb' || Boolean(request.isPhone)

/** 所有手机的请求，另含通过 Wi-Fi 接入的手机。 */
export const isPhoneRequest = (request: Traffic) => isUsbRequest(request) || request.source === 'phone'

/** 同时支持路径、状态码和请求方法检索。 */
export const selectRequests = (requests: Traffic[], conditions: Conditions, httpsSince?: number | null) => {
  const { source, category, hasError } = conditions
  const text = conditions.term.toLowerCase().trim()
  return requests
    .filter((request) => {
      if (category !== 'all' && category !== request.resource) return false
      if (source === 'https') {
        if (!isHttpsRequest(request) || request.startedAt < (httpsSince ?? 0)) return false
      } else if (source === 'usb') {
        if (!isUsbRequest(request)) return false
      } else if (source !== 'all' && source !== request.source) return false
      if (hasError && !isFailed(request)) return false
      return (
        !text ||
        [request.method, request.url, String(request.status ?? '')].some((value) =>
          value.toLowerCase().includes(text)
        )
      )
    })
    .reverse()
}

export const isFailed = (item: Traffic) => item.status === 0 || (item.status !== null && item.status >= 400)
