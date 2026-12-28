/** 查看已启用规则的目标。一次读取系统监听表，不发送探测请求。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parseEndpoint, formatEndpoint } from '@/module/rule/address'
import { isLocalService, primaryOperator } from '@/module/rule/document'
import type { Rule } from '@/module/rule'
import type { TargetStatus } from '@/module/debug'
import type { Traffic } from '@/type/traffic'
import type { Helper } from './guard'

const targetOf = ({ action, row, isEnabled }: Rule) => {
  if (!isEnabled || row?.inactive || row?.unsupported?.length) return
  let value: string
  if (action.kind === 'host') value = action.address
  else if (action.kind === 'forward') value = action.origin
  else if (action.kind === 'native') value = primaryOperator(row?.operators ?? [])
  else return

  const prefix = /^(?:(https?|wss?|x?host|x?(?:https?-)?proxy|x?socks|tunnel):)?\/\//i.exec(value)
  const address = value.slice(prefix?.[0].length ?? 0).split(/[/?#]/, 1)[0]
  const endpoint = parseEndpoint(address)
  if (!endpoint) return
  const protocol = prefix?.[1]?.toLowerCase()
  if (!endpoint.port && protocol && /^(https?|wss?)$/.test(protocol))
    endpoint.port = protocol.endsWith('s') ? 443 : 80
  return { ...endpoint, upstream: /(?:proxy|socks)$/.test(protocol ?? '') }
}

const listeners = async ({ executable, args = [], env }: Helper) => {
  const { stdout } = await promisify(execFile)(executable, [...args, 'listeners'], {
    env: { ...process.env, ...env },
    windowsHide: true,
    timeout: 2500
  })
  return new Set(stdout.trim().split(/\s+/))
}

/** 远端只看最近一分钟内实际发出的请求。401、404 等也说明收到了响应。 */
const lastResult = (name: string, request?: Traffic): TargetStatus => {
  if (!request) return { state: 'unknown', tip: name + '\n最近一分钟没有转发记录' }
  if (request.error || !request.status)
    return { state: 'failed', tip: name + '\n上次转发失败 · ' + (request.error || '未收到响应') }
  return { state: 'ready', tip: name + '\n上次转发收到 HTTP ' + request.status }
}

const checkTargets = async (helper: Helper, rules: Rule[], requests: Traffic[], proxyPort: number) => {
  const latest = new Map<string, Traffic>()
  const since = Date.now() - 60_000
  for (const request of requests) {
    if (request.source !== 'proxy' || request.startedAt < since || request.status === null) continue
    for (const id of request.ruleIds ?? (request.ruleId ? [request.ruleId] : [])) latest.set(id, request)
  }
  const targets: Record<string, TargetStatus> = {}
  let ports: Set<string> | null | undefined
  for (const rule of rules) {
    const target = targetOf(rule)
    if (!target) continue
    const name = formatEndpoint(target)
    if (!isLocalService(name)) {
      targets[rule.id] = lastResult(name, latest.get(rule.id))
      continue
    }
    if (target.port === proxyPort) {
      targets[rule.id] = { state: 'failed', tip: name + '\n目标指向 WAVELOCK 自身，请更换服务端口' }
      continue
    }
    if (ports === undefined) ports = await listeners(helper).catch(() => null)
    if (!ports) {
      targets[rule.id] = { state: 'unknown', tip: name + '\n无法读取本机监听状态' }
      continue
    }
    const v4 = ports.has('4:' + target.port)
    const wildcard = ports.has('dual:' + target.port)
    const v6 = wildcard || ports.has('6:' + target.port)
    const ready = target.hostname === 'localhost' ? v4 || v6 : target.hostname === '[::1]' ? v6 : v4
    if (!ready && !target.upstream && (v4 || v6)) {
      const alternate = (v4 ? '127.0.0.1:' : '[::1]:') + target.port
      targets[rule.id] = { state: 'ready', tip: name + '\n' + alternate + ' 正在监听，直连失败时自动切换' }
      continue
    }
    if (!ready && wildcard) {
      targets[rule.id] = { state: 'unknown', tip: name + '\n端口监听在 [::]，无法确认是否接受 IPv4 连接' }
      continue
    }
    const reason =
      v4 || v6
        ? '端口仅监听 ' + (v4 ? 'IPv4' : 'IPv6') + '，请核对目标地址'
        : '端口未监听，请启动服务或检查端口'
    targets[rule.id] = ready
      ? { state: 'ready', tip: name + '\n本机 TCP 端口正在监听' }
      : { state: 'failed', tip: name + '\n' + reason }
  }
  return targets
}
export { checkTargets }
