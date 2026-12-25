/** 不经过规则编辑草稿检查的工具：临时规则、请求等待、托管浏览器、页面操作和模拟响应。 */
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { problem } from '@/main/lib/result'
import type { Workbench } from '@/main/module/workbench'
import type { ToolCall, ToolName } from '@/module/mcp'
import { describe } from './query'

const names = [
  'rules_override',
  'rules_overrides',
  'rules_override_clear',
  'requests_wait',
  'browser_launch',
  'browser_close',
  'browser_status',
  'browser_profiles',
  'browser_profile_clear',
  'page_tabs',
  'page_snapshot',
  'page_click',
  'page_fill',
  'page_press',
  'page_wait',
  'page_navigate',
  'page_screenshot',
  'page_console',
  'page_eval',
  'page_viewport',
  'page_cookies',
  'page_cookies_delete',
  'page_dialog',
  'mock_set',
  'mock_list',
  'mock_clear'
] as const satisfies readonly ToolName[]
type DirectName = (typeof names)[number]
type DirectCall = Extract<ToolCall, { name: DirectName }>
const directNames = new Set<string>(names)
const isDirect = (call: ToolCall): call is DirectCall => directNames.has(call.name)

const describeOverride = (item: ReturnType<Workbench['overrides']['list']>[number]) => ({
  id: item.id,
  label: item.label,
  createdAt: item.createdAt,
  expiresAt: item.expiresAt,
  rules: item.rules.map(describe)
})
const describeMock = (item: ReturnType<Workbench['managed']['mocks']['list']>[number]) => ({
  id: item.id,
  label: item.label,
  url: item.url,
  method: item.method,
  status: item.failure ? undefined : (item.status ?? 200),
  failure: item.failure,
  delayMs: item.delayMs,
  times: item.times,
  hits: item.hits,
  expiresAt: item.expiresAt
})

/** 确认弹窗只展示动作本身，不回显完整脚本以外的私有数据。 */
const directDetail = (call: DirectCall) => {
  if (call.name === 'page_eval') return '在托管浏览器页面执行脚本：\n' + call.input.expression.slice(0, 600)
  if (call.name === 'browser_profile_clear')
    return '删除托管浏览器资料「' + call.input.profile + '」及其登录态。'
  return JSON.stringify(call.input).slice(0, 300)
}

const waitRequest = async (
  workbench: Workbench,
  input: Extract<DirectCall, { name: 'requests_wait' }>['input'],
  signal: AbortSignal
) => {
  const started = Date.now()
  const since = started - (input.lookbackMs ?? 5000)
  const timeout = Math.min(input.timeoutMs ?? 10_000, limit.waitMs)
  const term = input.search.toLowerCase()
  const method = input.method?.toUpperCase()
  const source = input.source ?? 'all'
  const finished = input.finished ?? true
  while (true) {
    const found = workbench
      .snapshot()
      .requests.filter(
        (item) =>
          item.startedAt >= since &&
          item.url.toLowerCase().includes(term) &&
          (!method || item.method === method) &&
          (source === 'all' ||
            (source === 'https'
              ? item.source === 'proxy' && item.url.startsWith('https://')
              : item.source === source)) &&
          (!finished || item.status !== null) &&
          (input.status === undefined || item.status === input.status)
      )
      .at(-1)
    if (found) return { request: found, waitedMs: Date.now() - started }
    if (signal.aborted) throw problem('CANCELLED', '等待已取消。')
    if (Date.now() - started >= timeout)
      throw problem('WAIT_TIMEOUT', '在 ' + timeout + ' ms 内未出现匹配的请求。')
    await delay(150)
  }
}

const runDirect = async (workbench: Workbench, call: DirectCall, signal: AbortSignal) => {
  const browser = workbench.managed
  switch (call.name) {
    case 'rules_override': {
      const item = await workbench.overrides.add({
        text: call.input.text,
        label: call.input.label,
        ttlMs: (call.input.ttlMinutes ?? 30) * 60_000
      })
      return describeOverride(item)
    }
    case 'rules_overrides':
      return { items: workbench.overrides.list().map(describeOverride) }
    case 'rules_override_clear':
      return { removed: await workbench.overrides.remove(call.input.id ? [call.input.id] : undefined) }
    case 'requests_wait':
      return waitRequest(workbench, call.input, signal)
    case 'browser_launch':
      return browser.launch({
        profile: call.input.profile ?? 'default',
        url: call.input.url,
        channel: call.input.channel ?? 'auto',
        useProxy: call.input.useProxy ?? true,
        bypass: call.input.bypass ?? [],
        width: call.input.width ?? 1280,
        height: call.input.height ?? 860
      })
    case 'browser_close':
      return { closed: await browser.close() }
    case 'browser_status':
      return browser.state()
    case 'browser_profiles':
      return browser.profiles()
    case 'browser_profile_clear':
      return browser.clearProfile(call.input.profile)
    case 'page_tabs':
      return browser.tabs(call.input)
    case 'page_snapshot':
      return browser.snapshot(call.input)
    case 'page_click':
      return browser.click(call.input)
    case 'page_fill':
      return browser.fill(call.input)
    case 'page_press':
      return browser.press(call.input)
    case 'page_wait':
      return browser.waitFor(call.input, signal)
    case 'page_navigate':
      return browser.navigate(call.input)
    case 'page_screenshot':
      return browser.screenshot(call.input)
    case 'page_console':
      return browser.readConsole(call.input)
    case 'page_eval':
      return browser.evalScript(call.input)
    case 'page_viewport':
      return browser.viewport(call.input)
    case 'page_cookies':
      return browser.cookies({ ...call.input, action: 'list' })
    case 'page_cookies_delete':
      return browser.cookies({ ...call.input, action: call.input.name ? 'delete' : 'clear' })
    case 'page_dialog':
      return browser.dialog(call.input)
    case 'mock_set':
      return describeMock(browser.mocks.add(call.input))
    case 'mock_list':
      return { items: browser.mocks.list().map(describeMock) }
    case 'mock_clear':
      return { removed: browser.mocks.remove(call.input.id ? [call.input.id] : undefined) }
  }
}

export { isDirect, runDirect, directDetail }
