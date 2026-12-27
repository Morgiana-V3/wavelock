/** 操作录制的共享格式。时间线只放摘要，请求正文和截图按事件编号单独保存。 */
import { z } from 'zod'
import { destinationSchema } from '@/module/export'
import type { Fields, Resource } from '@/type/traffic'

const traceId = z.string().regex(/^\d{8}-\d{6}-[0-9a-f]{6}$/)
const traceEventId = z.string().regex(/^e\d{1,6}$/)
const traceName = z.string().trim().min(1).max(60)
const traceSource = z.enum(['browser', 'phone'])
const traceCommand = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('start'),
    source: traceSource,
    name: traceName.optional(),
    /** 操作后截图，默认不截 */ shots: z.boolean().optional()
  }),
  z.object({ kind: z.literal('stop') }),
  z.object({ kind: z.literal('rename'), id: traceId, name: traceName }),
  z.object({ kind: z.literal('remove'), id: traceId }),
  z.object({ kind: z.literal('reveal'), id: traceId }),
  z.object({
    kind: z.literal('export'),
    id: traceId,
    destination: destinationSchema,
    /** 保留 Cookie 和登录凭据 */
    keepSecrets: z.boolean()
  })
])

type TraceSource = z.infer<typeof traceSource>
type TraceCommand = z.infer<typeof traceCommand>
type TraceElement = {
  role: string
  name?: string
  /** 只有占位文字、没有名称的输入框。占位文字可能随时变化，不能当作名称 */
  placeholder?: string
  /** 元素没有文字时，用类名或图标名帮助辨认 */
  hint?: string
  /** 元素没有文字时，它附近的文字 */
  near?: string
  selector: string
}
type TraceKind =
  'click' | 'input' | 'key' | 'scroll' | 'swipe' | 'drag' | 'navigate' | 'dialog' | 'request' | 'console'
type TraceEvent = {
  id: string
  /** 从录制开始算起的毫秒数 */
  at: number
  type: TraceKind
  /** 3 秒内的上一步操作。只按时间推断，不代表一定由它引起 */
  after?: string
  /** 所在标签页，对应 pages 里的编号。只有一个标签页时省略 */
  page?: string
  /** 操作发生在 iframe 里时的地址 */
  frame?: string
  target?: TraceElement
  /** 拖放的终点 */
  to?: TraceElement
  x?: number
  y?: number
  dx?: number
  dy?: number
  button?: 'right' | 'middle'
  /** 点击后复选框、单选框的选中状态 */
  checked?: boolean
  key?: string
  /** 输入后的内容，密码等敏感输入为 null */
  value?: string | null
  masked?: true
  method?: string
  url?: string
  resource?: Resource
  /** 录制结束时仍未完成为 null，网络错误为 0 */
  status?: number | null
  durationMs?: number
  sizeBytes?: number
  error?: string
  level?: string
  text?: string
  /** 同一条日志连续出现的次数 */
  count?: number
  /** 用户对对话框的选择 */
  accepted?: boolean
  /** 相对录制文件夹的路径 */
  body?: string
  shot?: string
}
type TracePage = { id: string; url: string; title: string }
type TraceCounts = { steps: number; requests: number; errors: number }
type TraceInfo = {
  id: string
  name: string
  source: TraceSource
  /** Unix 毫秒 */
  startedAt: number
  durationMs: number
  url: string
  counts: TraceCounts
}
type Trace = TraceInfo & { version: 1; pages: TracePage[]; events: TraceEvent[] }
type TraceState = {
  active: Omit<TraceInfo, 'durationMs'> | null
  /** 由新到旧，不含正在录制的一份 */
  items: TraceInfo[]
}
type TraceMessage = { direction: 'send' | 'receive'; at: number; type: string; size: number; text: string }
type TraceBody = {
  requestHeaders: Fields
  requestBody: string
  responseHeaders: Fields
  responseBody: string
  /** WebSocket 消息，时间同样从录制开始算起 */
  messages?: TraceMessage[]
}

const operations: readonly TraceKind[] = ['click', 'input', 'key', 'scroll', 'swipe', 'drag']
const isOperation = ({ type }: Pick<TraceEvent, 'type'>) => operations.includes(type)
/** 网页自己取消的请求，例如跳转时中断的加载 */
const cancelled = '已取消'
/**
 * 统计打点常借用图片请求，返回的不是图片就会被浏览器拦下，网页本身不受影响。
 * 地址是图片文件的仍算失败，那是真的没显示出来。
 */
const isBeacon = ({ resource, error, url }: TraceEvent) => {
  if (resource !== 'image' || !error?.includes('ERR_BLOCKED_BY_ORB')) return false
  const { pathname = '', search = '' } = URL.parse(url ?? '') ?? {}
  return !/\.(?:png|jpe?g|webp|avif|svg|ico|bmp)$/i.test(pathname) && !(/\.gif$/i.test(pathname) && !search)
}
const isFailed = (event: TraceEvent) => {
  if (event.type === 'console') return event.level === 'error'
  if (event.type !== 'request' || event.status == null) return false
  return event.status === 0 ? event.error !== cancelled && !isBeacon(event) : event.status >= 400
}
/** 脚本、样式和图片平时只会干扰阅读，出错时才需要看。 */
const isStatic = (event: TraceEvent) =>
  event.type === 'request' && ['script', 'style', 'image'].includes(event.resource ?? '') && !isFailed(event)

export type {
  Trace,
  TraceBody,
  TraceCommand,
  TraceCounts,
  TraceElement,
  TraceEvent,
  TraceInfo,
  TraceKind,
  TraceMessage,
  TracePage,
  TraceSource,
  TraceState
}
export {
  cancelled,
  isBeacon,
  isFailed,
  isOperation,
  isStatic,
  traceCommand,
  traceEventId,
  traceId,
  traceName,
  traceSource
}
