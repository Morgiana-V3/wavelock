/** 到期自动放行，用户取消、连接中断或代理停止时清理等待项。 */
import { randomUUID } from 'node:crypto'
import type { Pause, DebugCommand } from '@/module/debug'
import { privacy } from '@/main/module/capture'
import { problem } from '@/main/lib/result'
type Decision = Extract<DebugCommand, { kind: 'release' }>
const createBreaks = (change: () => void = () => {}) => {
  let match = ''
  let stage: 'off' | Pause['stage'] = 'off'
  const pending = new Map<string, { item: Pause; finish: (value?: Decision) => void }>()
  const clear = () => {
    for (const entry of pending.values()) entry.finish()
  }
  const set = (command: Extract<DebugCommand, { kind: 'break' }>) => {
    clear()
    stage = command.stage
    match = command.match
  }
  const release = (command: Decision) => {
    const entry = pending.get(command.id)
    if (!entry) throw problem('EXPIRED', '该断点已结束。')
    entry.finish(command)
  }
  const wait = (url: URL, side: Pause['stage'], signal: AbortSignal, body?: string, status?: number) => {
    if (signal.aborted || pending.size >= 20) return
    const id = randomUUID()
    const item = {
      id,
      url: privacy.maskAddress(url),
      stage: side,
      expires: Date.now() + 60000,
      status,
      body: body === undefined ? undefined : privacy.getPreview(body, 'text/plain')
    }
    return new Promise<Decision | undefined>((resolve) => {
      const cancel = () => finish()
      const timer = setTimeout(cancel, 60000)
      const finish = (value?: Decision) => {
        clearTimeout(timer)
        pending.delete(id)
        change()
        signal.removeEventListener('abort', cancel)
        resolve(value)
      }
      pending.set(id, { item, finish })
      change()
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  return {
    set,
    release,
    clear,
    wait,
    matches: (url: URL, side: Pause['stage']) => side === stage && url.href.includes(match),
    state: () => ({ match, stage, pending: [...pending.values()].map((e) => e.item) })
  }
}
export type Breaks = ReturnType<typeof createBreaks>
export { createBreaks }
