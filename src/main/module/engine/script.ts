/** QuickJS 只接收当前阶段的 JSON 副本，不能调用桌面或 Node。 */
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core'
import { privacy } from '@/main/module/capture'
import { compile } from './compile'
import { resolve } from './match'
import { originalRequest } from './plugin'
import type { Plan } from './match'
import { variable } from './parse'

let runtime: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined
const evaluate = async (code: string, maxLength = 65536) => {
  runtime ??= newQuickJSWASMModuleFromVariant(variant)
  const vm = await runtime
  const output: unknown = vm.evalCode(code, {
    memoryLimitBytes: 8 * 1024 * 1024,
    shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 40)
  })
  if (typeof output !== 'string' || output.length > maxLength) throw new Error('脚本结果无效')
  return output
}
/** 仅暴露当前插件自己的变量。脚本不能获取 Node、原始标头或私钥。 */
const pluginContext = (plan: Plan, op: Plan['actions'][number], servername?: string) => {
  const name = op.hook?.name
  const pluginVars = plan.actions
    .filter((a) => a.type === '%' && variable.exec(a.raw)?.[1] === name)
    .map((a) => a.value)
  const originalReq = {
    servername,
    pluginVars,
    globalPluginVars: op.hook?.globals ?? [],
    pipeValue: op.type === 'pipe' ? op.hook?.argument : undefined,
    sniValue: op.type === 'sniCallback' ? op.hook?.argument : undefined,
    pluginValue: op.hook?.argument
  }
  return (
    'const req=' +
    JSON.stringify({ originalReq }) +
    ';const {pluginVars,globalPluginVars,pipeValue,sniValue,pluginValue,servername}=req.originalReq;\n'
  )
}
const invokeHook = async (
  plan: Plan,
  op: Plan['actions'][number],
  context: Record<string, unknown>,
  servername?: string
) => {
  if (!op.hook) throw new Error('插件未配置')
  if (op.hook.native) return op.hook.native.run('sni', originalRequest(plan, op, servername))
  const code =
    pluginContext(plan, op, servername) +
    'const {phase,body,bytes}=' +
    JSON.stringify(context) +
    ';\nJSON.stringify((function(){\n' +
    op.hook.code +
    '\n})() ?? null)'
  return JSON.parse(await evaluate(code, 1024 * 1024)) as unknown
}
const applyScript = async (plan: Plan, side: 'req' | 'res', url: URL, method: string, status?: number) => {
  for (const plugin of plan.actions.slice().reverse()) {
    if (plugin.type !== 'plugin' || !plugin.hook?.native) continue
    const data = await plugin.hook.native.run(side + 'Rules', originalRequest(plan, plugin), plan.response)
    if (data instanceof Uint8Array && data.length) {
      const value = Buffer.from(data).toString().trim()
      const reply: unknown = value.startsWith('{') ? JSON.parse(value) : { rules: value }
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('rules' in reply) ||
        typeof reply.rules !== 'string' ||
        reply.rules.length > 65536
      )
        throw new Error('插件规则格式无效')
      const values = new Map<string, string>()
      if ('values' in reply && reply.values && typeof reply.values === 'object') {
        for (const [key, val] of Object.entries(reply.values))
          values.set(key, typeof val === 'string' ? val : JSON.stringify(val))
      }
      const extra = resolve(compile(reply.rules, values).lines, {
        ...plan.request,
        response: plan.response,
        clientIp: plan.clientIp
      })
      const chosen = extra.actions.filter(
        (op) =>
          (op.type.startsWith(side) && !op.type.endsWith('Script')) ||
          (side === 'res' && op.type === 'replaceStatus')
      )
      plan = { ...plan, actions: [...chosen, ...plan.actions] }
    }
  }
  const script = plan.actions.find(
    (a) => a.type === side + 'Script' || (a.type === 'plugin' && !a.hook?.native)
  )
  if (!script) return plan
  const context = JSON.stringify({ url: privacy.maskAddress(url), method, statusCode: status, phase: side })
  const code =
    pluginContext(plan, script, url.hostname) +
    'const {url,method,statusCode,phase}=' +
    context +
    ';const rules=[];\n' +
    script.value +
    '\n;JSON.stringify(rules)'
  const rules: unknown = JSON.parse(await evaluate(code))
  if (!Array.isArray(rules) || rules.length > 64) throw new Error('脚本规则过多')
  const actions = rules.flatMap((value) => {
    if (typeof value !== 'string' || /[\r\n]/.test(value)) return []
    const ops = compile('* ' + value.replace(/^\*\s+/, '')).lines[0]?.operations ?? []
    return ops
      .filter(
        (op) =>
          (op.type.startsWith(side) && op.type !== side + 'Script') ||
          (side === 'res' && op.type === 'replaceStatus')
      )
      .map((op) => ({ ...script, ...op }))
  })
  return { ...plan, actions: [...actions, ...plan.actions] }
}
export { applyScript, evaluate, invokeHook }
