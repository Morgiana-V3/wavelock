/** 桌面工作台的跨进程契约。由校验规则直接推导预加载脚本和页面可用的命令。 */
import type { AgentControl, AgentState, AgentEvent } from '@/module/mcp'
import type { Inspection, NativeHit } from '@/module/rule/native'
import { z } from 'zod'
import { destinationSchema } from '@/module/export'
import { fieldCommand, type ResponseEdit } from '@/module/response'
import { httpsCommand, type HttpsState } from '@/module/https'
import { limit } from '@/config/limit'
import { browserIds } from '@/module/browser'
import { mutationSchema, type Rule } from '@/module/rule'
import { traceCommand, type Trace, type TraceBody, type TraceState } from '@/module/trace'
import type { Result } from '@/type/result'
import type { Traffic, TrafficDetail, DetailSide } from '@/type/traffic'

const commandSchema = z.union([
  z.object({ kind: z.enum(['export', 'exportProfile']), destination: destinationSchema }),
  z.object({ kind: z.literal('systemProxy'), enabled: z.boolean() }),
  z.object({
    kind: z.literal('startProxy'),
    isAutomatic: z.boolean().optional(),
    resumeHttps: z.boolean().optional()
  }),
  z.object({
    kind: z.enum(['stopProxy', 'openProject', 'openExtension', 'clear', 'pause', 'clearOverrides'])
  }),
  z.object({
    kind: z.literal('managed'),
    action: z.enum([
      'open',
      'show',
      'close',
      'detach',
      'dock',
      'back',
      'forward',
      'reload',
      'devTools',
      'newTab',
      'selectTab',
      'closeTab',
      'navigate',
      'switchEngine',
      'viewport'
    ]),
    url: z.string().max(limit.urlChars).optional(),
    tabId: z.string().max(128).optional(),
    engine: z.enum(['embedded', 'external']).optional(),
    channel: z.enum(['auto', ...browserIds]).optional(),
    profile: z
      .string()
      .regex(/^[\w-]{1,32}$/)
      .optional(),
    surface: z.enum(['embedded', 'detached']).optional(),
    visible: z.boolean().optional(),
    bounds: z
      .object({
        x: z.number().min(0).max(16384),
        y: z.number().min(0).max(16384),
        width: z.number().min(0).max(16384),
        height: z.number().min(0).max(16384)
      })
      .optional()
  }),
  mutationSchema,
  fieldCommand,
  z.object({ kind: z.literal('https'), operation: httpsCommand }),
  z.object({ kind: z.literal('trace'), operation: traceCommand }),
  z.object({ kind: z.literal('window'), action: z.enum(['maximize', 'minimize', 'close']) })
])

export type Command = z.infer<typeof commandSchema>

/** Wi-Fi 代理的配对状态 */
export type Mobile = {
  /** 二维码图片，仅在等待配对时提供 */
  qr: string
  /** 本次监听的局域网来源，不含配对信息 */
  origin: string
  /** 已有一台手机成功配对 */
  isPaired: boolean
  /** 手机上各个 App 的证书检查结果 */
  checks: { app: string; status: 'trusted' | 'untrusted' | 'unknown'; at: number }[]
}

export type Snapshot = {
  /** 暂停新增记录，不影响规则 */
  isPaused: boolean
  /** 桌面主窗口是否最大化 */
  isMaximized: boolean
  /** Wi-Fi 代理可以选用的私网网卡 */
  addresses: { name: string; ip: string }[]
  /** 已连接的 USB 真机调试会话 */
  usb?: {
    serial: string
    model: string
    proxyPort: number
    forwardedPorts: number[]
    upstreamProxy: string | null
  } | null
  profiles: { id: string; name: string; count: number }[]
  activeId: string
  /** 仅包含 HTTPS 调试站点与公开指纹。 */
  https: HttpsState
  /** 本次 HTTPS 调试内暂存的字段改动 */
  responseEdits: ResponseEdit[]
  proxy: {
    pending?: number
    system: 'direct' | 'manual' | null
    isRunning: boolean
    port: number
    isRecordingAll: boolean
    /** 自动抓取命中规则的网页日志 */
    isWatchingPages: boolean
    extension: 'rules' | 'https' | null
  }
  /** 当前环境的所有规则 */
  ruleRevision: number
  ruleText: string | null
  ruleIssues?: Record<number, string>
  rules: Rule[]
  /** 仅在内存生效、到期自动撤销的临时规则段，前置于当前环境 */
  overrides?: { id: string; label: string; expiresAt: number; count: number }[]
  /** 调试浏览器会话（支持内置可嵌入/分离 Chromium 及外置 Chrome/Edge），未启动时为 null */
  managed?: {
    profile: string
    engine: 'embedded' | 'external'
    channel: string
    docked: boolean
    pages: number
    activePage?: string
    tabs: {
      id: string
      url: string
      title: string
      active: boolean
      canGoBack: boolean
      canGoForward: boolean
      isLoading: boolean
      isDevToolsOpen: boolean
    }[]
    proxyPort: number | null
    upstreamProxy: string | null
    mocks: number
  } | null
  /** 操作录制，内容按需读取 */
  trace: TraceState
  /** 由旧到新的会话摘要，不含正文 */
  requests: Traffic[]
  /** 本机服务提示，无消息时为空字符串 */
  notice: string
}

/** 高频网络事件只更新动态状态，规则有变更时才随通知发送。 */
export type Update = Omit<Snapshot, 'rules' | 'ruleText' | 'responseEdits'> & {
  ruleText?: string | null
  rules?: Rule[]
  responseEdits?: ResponseEdit[]
}

export type Still = { image: string; width: number; height: number }
export type Desktop = {
  /** 仅本地工作台可以授权和响应 Agent 操作。 */
  mcp: (input: AgentControl) => Promise<Result<AgentState>>
  onMcp: (handler: (event: AgentEvent) => void) => () => void
  onUsb: (handler: (event: import('@/module/debug').UsbInspectEventInfo) => void) => () => void
  /** 获取初始快照，支持重载桌面界面 */
  snapshot: () => Promise<Result<Snapshot>>
  /** 执行一项已声明的桌面动作 */
  debug: (
    command: import('@/module/debug').DebugCommand
  ) => Promise<Result<import('@/module/debug').DebugResult>>
  run: (command: Command) => Promise<Result<null>>
  /** 预览使用独立的规则快照，不改动生效规则。 */
  preview: (text: string) => Promise<Result<Rule[]>>
  inspect: (input: Inspection) => Promise<Result<NativeHit[]>>
  /** 按请求标识读取详情 */
  detail: (id: string, side?: DetailSide) => Promise<Result<TrafficDetail>>
  /** 读取一份录制的时间线 */
  trace: (id: string) => Promise<Result<Trace & { folder: string }>>
  /** 读取录制中一个事件的正文和截图 */
  traceDetail: (id: string, event: string) => Promise<Result<{ body?: TraceBody; shot?: string }>>
  /** 内置浏览器当前画面。弹窗盖住网页时用它垫底，避免露出空白。 */
  still: (surface: 'embedded' | 'detached') => Promise<Result<Still | null>>
  /** 订阅活动会话，返回解除订阅函数 */
  subscribe: (onChange: (state: Update) => void) => () => void
}

declare global {
  interface Window {
    wavelock: Desktop
  }
}

export { commandSchema }
