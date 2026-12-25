/** 桌面工作台的跨进程契约。由校验规则直接推导预加载脚本和页面可用的命令。 */
import type { AgentControl, AgentState, AgentEvent } from '@/module/mcp'
import type { Inspection, NativeHit } from '@/module/rule/native'
import { z } from 'zod'
import { destinationSchema } from '@/module/export'
import { fieldCommand, type ResponseEdit } from '@/module/response'
import { httpsCommand, type HttpsState } from '@/module/https'
import { limit } from '@/config/limit'
import { mutationSchema, type Rule } from '@/module/rule'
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
  z.object({ kind: z.literal('start'), url: z.string().max(limit.urlChars) }),
  z.object({
    kind: z.enum([
      'stopProxy',
      'openProject',
      'openExtension',
      'demo',
      'stop',
      'show',
      'devTools',
      'reload',
      'clear',
      'pause',
      'forget',
      'disconnect',
      'interfaces',
      'clearOverrides'
    ])
  }),
  z.object({ kind: z.literal('managed'), action: z.enum(['open', 'show', 'close']) }),
  z.object({ kind: z.literal('connect'), address: z.ipv4() }),
  mutationSchema,
  fieldCommand,
  z.object({ kind: z.literal('https'), operation: httpsCommand }),
  z.object({ kind: z.literal('window'), action: z.enum(['maximize', 'minimize', 'close']) })
])

export type Command = z.infer<typeof commandSchema>

type Target = {
  /** 当前调试目标的完整网址 */
  url: string
  /** 内置示例有独立的规则空间 */
  isDemo: boolean
  /** 仅回环地址支持手机共享 */
  isLocal: boolean
  /** 关闭目标窗口后仍可检查之前的请求 */
  hasWindow: boolean
  /** 仅反映当前调试目标的开发者工具状态 */
  isDevToolsOpen: boolean
}

export type Mobile = {
  /** 二维码图片，仅在等待配对时提供 */
  qr: string
  /** 本次共享的局域网来源，不含配对信息 */
  origin: string
  /** 本次共享已有一台浏览器成功配对 */
  isPaired: boolean
}

export type Snapshot = {
  /** 可选的独立调试窗口 */
  target: Target | null
  /** 暂停新增记录，不影响规则 */
  isPaused: boolean
  /** 桌面主窗口是否最大化 */
  isMaximized: boolean
  /** 按使用时间倒序排列的站点来源 */
  recent: string[]
  /** 可由用户选定的私网网卡 */
  addresses: { name: string; ip: string }[]
  /** 未开启共享时为 null */
  mobile: Mobile | null
  /** 环境与本机代理不依赖独立窗口。 */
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
    extension: 'rules' | 'https' | null
  }
  /** 当前环境的所有规则 */
  ruleRevision: number
  ruleText: string | null
  ruleIssues?: Record<number, string>
  rules: Rule[]
  /** 仅在内存生效、到期自动撤销的临时规则段，前置于当前环境 */
  overrides?: { id: string; label: string; expiresAt: number; count: number }[]
  /** 本机 Chrome/Edge 托管会话，未启动时为 null */
  managed?: { profile: string; pages: number; proxyPort: number | null; mocks: number } | null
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

export type Desktop = {
  /** 仅本地工作台可以授权和响应 Agent 操作。 */
  mcp: (input: AgentControl) => Promise<Result<AgentState>>
  onMcp: (handler: (event: AgentEvent) => void) => () => void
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
  /** 订阅活动会话，返回解除订阅函数 */
  subscribe: (onChange: (state: Update) => void) => () => void
}

declare global {
  interface Window {
    wavelock: Desktop
  }
}

export { commandSchema }
