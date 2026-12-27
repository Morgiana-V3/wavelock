/** 调试工具 IPC 入参。 */
import { z } from 'zod'
import type { Mobile } from '@/module/workbench'
const id = z.string().uuid()
const flowInput = {
  id,
  direction: z.enum(['send', 'receive']),
  mode: z.enum(['pass', 'pause', 'ignore', 'step'])
}
type FlowMode = z.infer<typeof flowInput.mode>
type FlowState = { send: FlowMode; receive: FlowMode; canIgnore: boolean }
const message = z.object({
  direction: flowInput.direction,
  format: z.enum(['text', 'hex', 'ping']),
  content: z.string().max(768 * 1024)
})
type SocketMessage = z.infer<typeof message>
const text = z.string().max(4 * 1024 * 1024)
const payload = z.object({
  url: z
    .string()
    .max(8192)
    .regex(/^https?:\/\//i),
  method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']),
  headers: z.record(z.string().max(256), z.string().max(16384)),
  body: text
})
const debugInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('targets') }),
  z.object({ kind: z.literal('state') }),
  z.object({
    kind: z.literal('frames'),
    id,
    after: z.int().nonnegative().optional(),
    stateOnly: z.boolean().optional()
  }),
  z.object({ kind: z.literal('sendFrame'), id, message }),
  z.object({ kind: z.literal('clearFrames'), id }),
  z.object({ kind: z.literal('flow'), ...flowInput }),
  z.object({ kind: z.literal('compose'), input: payload }),
  z.object({ kind: z.literal('replay'), id }),
  z.object({
    kind: z.literal('release'),
    id,
    abort: z.boolean(),
    body: text.optional(),
    status: z.int().min(200).max(599).optional()
  }),
  z.object({
    kind: z.literal('break'),
    match: z.string().max(512),
    stage: z.enum(['request', 'response', 'off'])
  }),
  z.object({ kind: z.literal('archive'), ids: z.array(id).max(500).optional() }),
  z.object({ kind: z.literal('import'), data: z.string().max(48 * 1024 * 1024) }),
  z.object({ kind: z.literal('lan'), address: z.ipv4().optional() }),
  z.object({ kind: z.literal('weinre'), id }),
  z.object({ kind: z.literal('plugin'), remove: z.string().max(128).optional() }),
  z.object({
    kind: z.literal('directory'),
    clear: z.boolean().optional(),
    output: z.boolean().optional(),
    original: z.boolean().optional()
  }),
  z.object({
    kind: z.literal('pages'),
    id: id.optional(),
    highlight: z.int().min(-1).max(299).optional(),
    clear: z.boolean().optional()
  }),
  /** 读取控制台，after 之后没有新日志时只返回页面状态。 */
  z.object({ kind: z.literal('console'), after: z.int().nonnegative().optional() }),
  z.object({ kind: z.literal('consoleClear') }),
  z.object({ kind: z.literal('usbStatus') }),
  z.object({ kind: z.literal('usbAdb'), clear: z.boolean().optional() }),
  z.object({
    kind: z.literal('usbConnect'),
    serial: z.string().min(1).max(128),
    extraPorts: z.array(z.int().min(1024).max(65535)).max(8).optional(),
    syncPcProxy: z.boolean().optional(),
    syncSystemProxy: z.boolean().optional()
  }),
  z.object({ kind: z.literal('usbDisconnect') }),
  z.object({ kind: z.literal('usbCert'), serial: z.string().min(1).max(128) }),
  z.object({ kind: z.literal('usbTargets'), serial: z.string().min(1).max(128) }),
  z.object({
    kind: z.literal('usbAttach'),
    serial: z.string().min(1).max(128),
    socket: z.string().min(1).max(256),
    targetId: z.string().min(1).max(256),
    captureNetwork: z.boolean().optional()
  }),
  z.object({ kind: z.literal('usbScreen'), serial: z.string().min(1).max(128) }),
  z.object({ kind: z.literal('usbDetach') }),
  z.object({ kind: z.literal('usbNavigate'), serial: z.string().min(1).max(128), url: z.string().max(4096) }),
  z.object({ kind: z.literal('usbReload') }),
  z.object({
    kind: z.literal('usbProps'),
    id: z.string().min(1).max(256),
    range: z.object({ from: z.int().min(0), to: z.int().min(0), isPart: z.boolean() }).optional(),
    /** 传入时只执行这个取值函数 */
    getter: z.string().max(256).optional()
  }),
  z.object({ kind: z.literal('usbEval'), expression: z.string().max(65536) }),
  z.object({
    kind: z.literal('usbInput'),
    serial: z.string().min(1).max(128),
    inputKind: z.enum(['down', 'move', 'up', 'cancel', 'wheel', 'back', 'home']),
    x: z.number().optional(),
    y: z.number().optional(),
    deltaX: z.number().optional(),
    deltaY: z.number().optional()
  }),
  z.object({ kind: z.literal('usbConsoleClear') }),
  z.object({ kind: z.literal('usbCaptureNet'), enabled: z.boolean() }),
  z.object({ kind: z.literal('usbInspectState') })
])
type DebugCommand = z.infer<typeof debugInput>
type Draft = z.infer<typeof payload>
type Frame = {
  at: number
  seq?: number
  direction: 'send' | 'receive'
  size: number
  type: string
  text: string
  hex?: string
  limited?: 'truncated'
  manual?: boolean
}
type Pause = {
  id: string
  stage: 'request' | 'response'
  url: string
  body?: string
  status?: number
  expires: number
}
type PageState = {
  id: string
  origin: string
  /** 页面上报的路径，不含查询参数。 */
  path?: string
  /** 是否为嵌在其他页面里的框架。 */
  frame?: boolean
  log?: string
  weinre?: string
  at: number
  entries: { at: number; level: string; text: string; source?: string }[]
  nodes: { depth: number; tag: string; box: string; css: string }[]
}
/** 网页日志里的一个值，下一层内容随日志一起保存。 */
type PagePart = {
  kind: 'string' | 'number' | 'empty' | 'function' | 'object'
  text: string
  items?: { name: string; value: PagePart }[]
}
type PageLog = {
  seq: number
  at: number
  /** open 表示打开了一个网页 */
  level: 'log' | 'info' | 'debug' | 'warn' | 'error' | 'open'
  text: string
  /** 含有对象的日志才有，按参数分开保存 */
  parts?: PagePart[]
  /** 打印日志的文件和行列号 */
  source?: string
  /** 一次打开对应一个标识，刷新后会变 */
  page: string
  /** 域名和路径，用来筛选同一个网页 */
  name: string
}
type PageConsole = {
  /** 仍然打开的网页数 */
  live: number
  /** 清空过的日志不再显示 */
  floor: number
  entries: PageLog[]
}
export type TargetStatus = { state: 'ready' | 'failed' | 'unknown'; tip: string }
type UsbDeviceInfo = {
  serial: string
  state: 'device' | 'unauthorized' | 'offline' | 'other'
  model: string
}
type UsbActiveInfo = {
  serial: string
  model: string
  proxyPort: number
  forwardedPorts: number[]
  upstreamProxy: string | null
}
type UsbStatusInfo = {
  adbAvailable: boolean
  adbPath: string | null
  pcProxy: string | null
  devices: UsbDeviceInfo[]
  active: UsbActiveInfo | null
}
type UsbInspectTargetInfo = {
  id: string
  socket: string
  browser: string
  title: string
  url: string
}
/** 控制台里的一个值。带 id 的可以继续展开。 */
type ConsoleValue = {
  kind: 'string' | 'number' | 'empty' | 'function' | 'object'
  text: string
  id?: string
  /** 大数组按段展开，isPart 表示这一项本身就是其中一段 */
  range?: { from: number; to: number; isPart: boolean }
  /** 来自同一个格式化字符串，与相邻内容之间不加空格 */
  isJoined?: boolean
}
type ConsoleProp = {
  name: string
  value: ConsoleValue
  /** 需要点击后才执行的取值函数 */
  getter?: { id: string; getter: string }
  /** 不可枚举或内部属性 */
  isDim?: boolean
}
type UsbConsoleEntryInfo = {
  seq: number
  at: number
  level: 'log' | 'info' | 'warning' | 'error' | 'debug' | 'command' | 'result'
  source: string
  text: string
  /** 含有对象的日志才有，按参数分开保存 */
  parts?: ConsoleValue[]
  url?: string
}
type UsbInspectStateInfo = {
  mode: 'off' | 'cdp' | 'screen'
  serial: string | null
  socket: string | null
  targetId: string | null
  title: string
  url: string
  captureNetwork: boolean
  width: number
  height: number
}
type UsbInspectEventInfo =
  | { type: 'state'; state: UsbInspectStateInfo }
  | { type: 'frame'; mode: 'cdp' | 'screen'; data: string; width: number; height: number }
  | { type: 'video'; start: boolean; key: boolean; codec?: string; data: Uint8Array }
  | { type: 'console'; entry: UsbConsoleEntryInfo }
  | { type: 'consoleClear' }
  | { type: 'error'; message: string }
type DebugResult = {
  targets?: Record<string, TargetStatus>
  pages?: PageState[]
  console?: PageConsole
  usb?: UsbStatusInfo
  usbMessage?: string
  usbTargets?: UsbInspectTargetInfo[]
  usbInspect?: UsbInspectStateInfo
  usbLogs?: UsbConsoleEntryInfo[]
  usbProps?: ConsoleProp[]
  usbValue?: ConsoleValue
  usbEvalValue?: string
  usbEvalError?: string
  output?: string
  original?: boolean
  plugins?: string[]
  writeFailures?: number
  data?: string
  id?: string
  status?: number
  frames?: Frame[]
  appendFrames?: boolean
  flow?: FlowState
  pending?: Pause[]
  directory?: string
  lan?: Mobile | null
  match?: string
  stage?: 'request' | 'response' | 'off'
  count?: number
  headers?: Record<string, string>
}
export { debugInput, payload, flowInput }
export type {
  DebugCommand,
  Draft,
  Frame,
  PageConsole,
  PageLog,
  PagePart,
  Pause,
  DebugResult,
  FlowMode,
  FlowState,
  PageState,
  SocketMessage,
  UsbDeviceInfo,
  UsbActiveInfo,
  UsbStatusInfo,
  UsbInspectTargetInfo,
  ConsoleProp,
  ConsoleValue,
  UsbConsoleEntryInfo,
  UsbInspectStateInfo,
  UsbInspectEventInfo
}
