/** 调试工具 IPC 入参。历史请求、断点和 HAR 均使用脱敏副本。 */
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
  })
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
  limited?: 'redacted' | 'truncated'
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
  log?: string
  weinre?: string
  at: number
  entries: { at: number; level: string; text: string }[]
  nodes: { depth: number; tag: string; box: string; css: string }[]
}
export type TargetStatus = { state: 'ready' | 'failed' | 'unknown'; tip: string }
type DebugResult = {
  targets?: Record<string, TargetStatus>
  pages?: PageState[]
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
export type { DebugCommand, Draft, Frame, Pause, DebugResult, FlowMode, FlowState, PageState, SocketMessage }
