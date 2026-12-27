/** 前台授权和工具调度。读权限不能升级自身，写操作要经过同一工作台与前台草稿检查。 */
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { file } from '@/main/lib/file'
import { problem } from '@/main/lib/result'
import type { Workbench } from '@/main/module/workbench'
import {
  tools,
  type AccessMode,
  type AgentAnswer,
  type AgentControl,
  type AgentEvent,
  type AgentState,
  type AgentTask,
  type ToolCall
} from '@/module/mcp'
import type { Snapshot } from '@/module/workbench'
import { openPipe } from './pipe'
import { confirmText } from './prompt'
import { debugInput } from '@/module/debug'
import { prepareCommand } from './command'
import { summary, query } from './query'
import { directDetail, isDirect, runDirect } from './direct'

type Options = {
  workbench: Workbench
  config: AgentState['config']
  path: string
  send: (event: AgentEvent) => void
  sync: (state: Snapshot) => void
}
const errors = {
  denied: '用户拒绝了这次操作。',
  busy: '工作台正在处理其他操作或正在编辑弹窗，请稍后重试。',
  dirty: '前台有未提交的规则，请等用户完成编辑。',
  missing: '目标已不存在或不在筛选结果中。'
}
const createAgent = ({ workbench, path, config, send, sync }: Options) => {
  const state: AgentState = {
    mode: 'off',
    remember: false,
    config,
    counts: {
      total: Object.keys(tools).length,
      read: Object.values(tools).filter((item) => item.access === 'read').length
    }
  }
  const settingsPath = join(dirname(path), 'mcp-access.json')
  let disposed = false
  let switching = false
  let writing = false
  let generation = 0
  let close: (() => void) | undefined
  const pending = new Map<string, (answer?: AgentAnswer) => void>()
  const publish = () => {
    if (!disposed) send({ type: 'state', state })
  }

  /** 客户端取消、用户关停、前台无响应都会终止未决操作。迟到的授权不会生效。 */
  const ask = (task: Omit<AgentTask, 'type' | 'id'>, signal: AbortSignal) =>
    new Promise<AgentAnswer['view']>((resolve, reject) => {
      const id = randomUUID()
      const cancel = () => finish()
      const finish = (answer?: AgentAnswer) => {
        if (!pending.delete(id)) return
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        if (!answer) {
          if (!disposed) send({ type: 'cancel', id })
          return reject(problem('CANCELLED', '操作已取消或等待前台确认超时。'))
        }
        if (answer.result !== 'ok') return reject(problem(answer.result.toUpperCase(), errors[answer.result]))
        resolve(answer.view)
      }
      const timer = setTimeout(cancel, task.action === 'confirm' ? 40_000 : 5000)
      pending.set(id, finish)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted || disposed) return cancel()
      send({ type: 'task', id, ...task })
    })

  const execute = async (call: ToolCall, signal: AbortSignal, active: number) => {
    const { title, access } = tools[call.name]
    const check = () => {
      if (signal.aborted || disposed || state.mode === 'off' || active !== generation)
        throw problem('CANCELLED', '本次授权已结束。')
      if (access !== 'read' && state.mode !== 'write')
        throw problem('READ_ONLY', '当前仅允许读取，请由用户在「Agent 接入」切换到可操作。')
    }
    check()
    if (isDirect(call)) {
      // 同一台手机在本次接入期间只确认一次。
      const isGranted = call.name === 'phone_connect' && workbench.phone.isGranted(call.input.serial)
      if (access === 'confirm' && !isGranted) {
        await ask({ action: 'confirm', title, detail: directDetail(call) }, signal)
        check()
      }
      const data = await runDirect(workbench, call, signal)
      check()
      return data
    }
    if (call.name === 'frames') {
      const { frames = [], flow } = await workbench.debug({ kind: 'frames', id: call.input.id })
      const offset = call.input.offset ?? 0
      return {
        total: frames.length,
        flow,
        items: frames
          .slice(offset, offset + Math.min(16, call.input.limit ?? 10))
          .map((item) => (item.type === 'text' ? item : { ...item, hex: undefined, text: '' }))
      }
    }
    if (call.name === 'debug_status') {
      const { stage, match, pending, lan } = await workbench.debug({ kind: 'state' })
      return {
        stage,
        match,
        pending: pending?.map(({ body, ...rest }) => rest),
        phoneActive: !!lan,
        isPaired: lan?.isPaired,
        addresses: workbench.snapshot().addresses
      }
    }
    if (access === 'read' && call.name !== 'rules_text') {
      const view = call.name === 'status' ? await ask({ action: 'inspect', title }, signal) : undefined
      check()
      const data = await query(workbench, call, view)
      check()
      return call.name === 'status'
        ? { ...data, agent: { mode: state.mode, remember: state.remember } }
        : data
    }
    if (writing) throw problem('BUSY', '上一项操作还未完成。')
    writing = true
    try {
      const before = workbench.snapshot()
      if (call.name === 'navigate') {
        sync(before)
        const view = await ask({ action: 'navigate', title, navigation: call.input }, signal)
        check()
        return { view }
      }
      const kinds: Record<string, string> = {
        frame_flow: 'flow',
        replay: 'replay',
        compose: 'compose',
        breakpoint: 'break',
        resume: 'release',
        phone_proxy: 'lan',
        har_import: 'import',
        har_export: 'archive'
      }
      if (Object.hasOwn(kinds, call.name)) {
        const action = debugInput.parse(
          call.name === 'compose'
            ? { kind: 'compose', input: call.input }
            : { ...call.input, kind: kinds[call.name] }
        )
        const detail =
          call.name === 'compose'
            ? call.input.method + ' ' + call.input.url
            : call.name === 'replay'
              ? before.requests.find((r) => r.id === call.input.id)?.url
              : call.name === 'phone_proxy'
                ? (call.input.address ?? '停止 Wi-Fi 代理')
                : call.name === 'har_import'
                  ? '导入历史记录，可能淘汰较早请求。'
                  : JSON.stringify(call.input).slice(0, 300)
        await ask({ action: 'confirm', title, detail }, signal)
        check()
        const now = workbench.snapshot()
        if (before.activeId !== now.activeId || before.ruleRevision !== now.ruleRevision)
          throw problem('STALE_RULES', '规则已改变。')
        const result = await workbench.debug(action)
        check()
        if (result.data && result.data.length > 180000)
          throw problem('TOO_LARGE', '数据过大，请在工作台查看。')
        return {
          id: result.id,
          status: result.status,
          count: result.count,
          data: result.data,
          stage: result.stage,
          flow: result.flow,
          phoneActive: !!result.lan
        }
      }
      const command = call.name === 'rules_text' ? undefined : await prepareCommand(workbench, before, call)
      const confirm =
        access === 'confirm' ||
        call.name === 'rules_text' ||
        (call.name === 'rules_write' && call.input.mode === 'replaceAll')
      check()
      await ask(
        {
          action: confirm ? 'confirm' : 'guard',
          title,
          detail: confirm ? confirmText(call, before, command) : undefined
        },
        signal
      )
      check()
      const current = workbench.snapshot()
      if (current.activeId !== before.activeId || current.ruleRevision !== before.ruleRevision)
        throw problem('STALE_RULES', '确认期间工作台已切换环境或更新，操作未执行。')
      if (call.name === 'rules_text') return query(workbench, call)
      if (command) await workbench.run(command)
      const after = workbench.snapshot()
      if (!disposed) {
        sync(after)
        if (command && generation === active) {
          const action = call.name
          if (
            action === 'https_set' ||
            action === 'proxy_start' ||
            action === 'proxy_stop' ||
            action === 'certificate'
          )
            send({ type: 'applied', action })
        }
      }
      return { ...summary(after), changed: !!command }
    } finally {
      writing = false
    }
  }

  /** 记住的只有权限等级。每次打开管道都会重新生成地址与短期凭据。 */
  const activate = async (mode: AccessMode, remember = false, restoring = false) => {
    if (disposed || switching) throw problem('BUSY', '正在切换接入权限。')
    const keep = mode !== 'off' && remember
    if (mode === state.mode && keep === state.remember && !state.warning) return
    switching = true
    const changed = mode !== state.mode
    if (changed) {
      generation++
      for (const finish of pending.values()) finish()
      workbench.phone.revoke()
      close?.()
      close = undefined
      state.mode = 'off'
      delete state.last
    }
    const active = generation
    try {
      if (!restoring && (state.remember || state.warning)) {
        // 降级、关闭或取消记忆时先撤销旧的启动授权。
        await file.writeJson(settingsPath, { mode: 'off' })
        state.remember = false
      }
      delete state.warning
      if (mode === 'off' || disposed) return
      if (!changed) {
        if (keep) await file.writeJson(settingsPath, { mode })
        state.remember = keep
        return
      }
      const stop = await openPipe(path, async (call, signal) => {
        let success = false
        try {
          const data = await execute(call, signal, active)
          success = true
          return data
        } finally {
          if (active === generation) {
            state.last = { title: tools[call.name].title, success, at: Date.now() }
            publish()
          }
        }
      })
      if (disposed || active !== generation) return stop()
      try {
        if (keep && !restoring) await file.writeJson(settingsPath, { mode })
        if (disposed || active !== generation) return stop()
        close = stop
        state.mode = mode
        state.remember = keep
      } catch (error) {
        stop()
        throw error
      }
    } catch (error) {
      state.warning = 'MCP 权限未能保存或恢复，请检查配置后重试。'
      throw error
    } finally {
      switching = false
      publish()
    }
  }
  const control = async (input: AgentControl) => {
    if (input.kind === 'mode') await activate(input.mode, input.remember ?? state.remember)
    if (input.kind === 'answer') pending.get(input.id)?.(input)
    return state
  }
  const restore = async () => {
    const previous = generation
    try {
      const data = await file.readJson(settingsPath)
      if (data === undefined || disposed || previous !== generation || switching) return
      const { mode } = z.strictObject({ mode: z.enum(['off', 'read', 'write']) }).parse(data)
      if (mode !== 'off') await activate(mode, true, true)
    } catch {
      state.warning = 'MCP 未自动接入，请检查权限设置。'
      publish()
    }
  }
  const dispose = () => {
    disposed = true
    generation++
    state.mode = 'off'
    for (const finish of pending.values()) finish()
    workbench.phone.revoke()
    close?.()
  }
  return { control, dispose, restore }
}

export type Agent = ReturnType<typeof createAgent>
export { createAgent }
