/** 前台接入只向用户展示权限、客户端配置与最近一次操作，不传递管道密钥。 */
import { z } from 'zod'
import type { Navigation } from './catalog'

const mode = z.enum(['off', 'read', 'write'])
const answer = z.strictObject({
  kind: z.literal('answer'),
  id: z.string().uuid(),
  result: z.enum(['ok', 'denied', 'busy', 'dirty', 'missing']),
  view: z
    .strictObject({
      panel: z.string().max(40),
      hasDraft: z.boolean(),
      requestId: z.string().max(96).optional(),
      detailTab: z.enum(['overview', 'request', 'response']).optional(),
      expanded: z.boolean().optional(),
      view: z.enum(['split', 'text', 'list']).optional()
    })
    .optional()
})
const control = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('state') }),
  z.strictObject({ kind: z.literal('mode'), mode, remember: z.boolean().optional() }),
  answer
])
type AccessMode = z.infer<typeof mode>
type AgentControl = z.infer<typeof control>
type AgentAnswer = z.infer<typeof answer>
type AgentState = {
  mode: AccessMode
  remember: boolean
  warning?: string
  config: { command: string; args: string[]; env?: Record<string, string> }
  counts: { read: number; total: number }
  last?: { title: string; success: boolean; at: number }
}
type AgentTask = {
  type: 'task'
  id: string
  action: 'inspect' | 'guard' | 'confirm' | 'navigate'
  title: string
  allowMobile?: boolean
  detail?: string
  navigation?: Navigation
}
type AppliedAction =
  'browser_open' | 'mobile_start' | 'mobile_stop' | 'https_set' | 'proxy_start' | 'proxy_stop' | 'certificate'
type AgentEvent =
  | AgentTask
  | { type: 'applied'; action: AppliedAction }
  | { type: 'state'; state: AgentState }
  | { type: 'cancel'; id: string }
export type { AccessMode, AgentControl, AgentAnswer, AgentState, AgentEvent, AgentTask }
export { control }
