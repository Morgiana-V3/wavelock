/** 不经过规则编辑草稿检查的工具：临时规则、请求等待、调试浏览器、页面操作、模拟响应和 USB 真机。 */
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { problem } from '@/main/lib/result'
import { isDelayOnly } from '@/main/module/managed'
import type { Workbench } from '@/main/module/workbench'
import type { ToolCall, ToolName } from '@/module/mcp'
import { isFailed, isStatic, type TraceEvent } from '@/module/trace'
import { isUsbRequest } from '@/tool/traffic'
import { cutText, describe } from './query'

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
  'page_frames',
  'page_snapshot',
  'page_click',
  'page_fill',
  'page_press',
  'page_hover',
  'page_drag',
  'page_scroll',
  'page_upload',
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
  'mock_clear',
  'site_console',
  'phone_devices',
  'phone_connect',
  'phone_disconnect',
  'phone_pages',
  'phone_attach',
  'phone_navigate',
  'phone_snapshot',
  'phone_tap',
  'phone_fill',
  'phone_swipe',
  'phone_screenshot',
  'phone_console',
  'phone_mock_set',
  'phone_mock_list',
  'phone_mock_clear',
  'trace_list',
  'trace_read',
  'trace_detail',
  'trace_start',
  'trace_stop'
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

/** 手机上只设置延迟时请求仍由真实接口响应，不能显示成返回 200。 */
const describePhoneMock = (item: ReturnType<Workbench['phone']['listMocks']>[number]) => ({
  serial: item.serial,
  ...describeMock(item),
  ...(isDelayOnly(item) && { status: undefined, reply: 'real' })
})

/** 确认弹窗只展示动作本身，不回显完整脚本以外的私有数据。 */
const directDetail = (call: DirectCall) => {
  if (call.name === 'page_eval') return '在调试浏览器页面执行脚本：\n' + call.input.expression.slice(0, 600)
  if (call.name === 'page_upload')
    return '向调试浏览器页面上传以下本机文件：\n' + call.input.files.join('\n').slice(0, 600)
  if (call.name === 'browser_profile_clear')
    return '删除调试浏览器资料「' + call.input.profile + '」及其登录态。'
  if (call.name === 'phone_connect')
    return (
      '允许 Agent 访问手机 ' +
      call.input.serial +
      '。\n它可以查看这台手机浏览器打开的全部标签页，读取网页内容、控制台、网络请求和截图，并在网页中点击、填写、滑动、跳转和模拟接口响应，以及把电脑上的开发端口映射到手机。授权在断开手机、切换权限或退出应用后失效。'
    )
  return JSON.stringify(call.input).slice(0, 300)
}

const readSite = (workbench: Workbench, input: Extract<DirectCall, { name: 'site_console' }>['input']) => {
  const pages = workbench.pages.inspect(input.id).filter((item) => item.log && item.path !== undefined)
  const page = input.id
    ? pages.find((item) => item.id === input.id)
    : (pages.find((item) => item.frame === false) ?? pages[0])
  if (input.id && !page) throw problem('NOT_FOUND', '页面记录已过期，请让用户刷新后重试。')
  // inspect 只带回指定页面的日志，省略 id 时要按选中的页面再读一次。
  const entries = page
    ? (workbench.pages.inspect(page.id).find((item) => item.id === page.id)?.entries ?? [])
    : []
  const term = input.search?.toLowerCase()
  const items = entries.filter(
    (item) =>
      (!input.level || input.level === 'all' || item.level === input.level) &&
      (!term || item.text.toLowerCase().includes(term))
  )
  return {
    pages: pages.map(({ id, origin, path, frame, log, at }) => ({
      id,
      origin,
      path,
      frame,
      label: log,
      updatedAt: at
    })),
    page: page?.id ?? null,
    total: items.length,
    items: items.slice(-(input.limit ?? 50)),
    note: page
      ? undefined
      : '还没有网页上报日志。确认网页经本机代理打开并命中规则，HTTPS 网页在解密范围内，然后刷新网页。'
  }
}

/** 时间线一次会返回很多条，过长的内容留给 trace_detail。 */
const describeEvent = (event: TraceEvent) => {
  const clip = (value: string | null | undefined, max: number) =>
    value && value.length > max ? value.slice(0, max) + '…' : value
  return {
    ...event,
    ...(event.url && { url: clip(event.url, 512) }),
    ...(event.text && { text: clip(event.text, 500) }),
    ...(event.value && { value: clip(event.value, 500) })
  }
}
const listTraces = (workbench: Workbench, input: Extract<DirectCall, { name: 'trace_list' }>['input']) => {
  const { active, items } = workbench.traces.state
  const { offset = 0, limit: size = 30 } = input
  return { active, total: items.length, offset, items: items.slice(offset, offset + size) }
}
const readTrace = async (
  workbench: Workbench,
  input: Extract<DirectCall, { name: 'trace_read' }>['input']
) => {
  const { events, pages, version: _version, ...info } = await workbench.traces.read(input.id)
  const { offset = 0, limit: size = 100 } = input
  const term = input.search?.toLowerCase()
  const matches = events.filter(
    (item) =>
      (!input.types || input.types.includes(item.type)) &&
      (!input.errorsOnly || isFailed(item)) &&
      (!term || JSON.stringify(item).toLowerCase().includes(term))
  )
  const visible = input.includeStatic ? matches : matches.filter((item) => !isStatic(item))
  const end = offset + size
  return {
    ...info,
    folder: workbench.traces.getFolder(info.id),
    pages,
    total: visible.length,
    skippedStatic: matches.length - visible.length || undefined,
    offset,
    nextOffset: end < visible.length ? end : undefined,
    items: visible.slice(offset, end).map(describeEvent)
  }
}
const readTraceEvent = async (
  workbench: Workbench,
  input: Extract<DirectCall, { name: 'trace_detail' }>['input']
) => {
  const id = input.id ?? (await workbench.traces.read()).id
  const { event, body, shot } = await workbench.traces.readEvent(id, input.event)
  const { offset, maxChars, side = 'both' } = input
  const cut = (text: string) => cutText(text, offset, maxChars)
  return {
    id,
    event,
    ...(body &&
      side !== 'response' && { requestHeaders: body.requestHeaders, requestBody: cut(body.requestBody) }),
    ...(body &&
      side !== 'request' && { responseHeaders: body.responseHeaders, responseBody: cut(body.responseBody) }),
    messages: body?.messages && cut(JSON.stringify(body.messages)),
    shotPath: event.shot && join(workbench.traces.getFolder(id), event.shot),
    ...(input.inline && shot && { image: shot.slice(shot.indexOf(',') + 1), mimeType: 'image/jpeg' })
  }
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
              : source === 'usb'
                ? isUsbRequest(item)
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
  const phone = workbench.phone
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
    case 'page_frames':
      return browser.frames(call.input)
    case 'page_snapshot':
      return browser.snapshot(call.input)
    case 'page_click':
      return browser.click(call.input)
    case 'page_fill':
      return browser.fill(call.input)
    case 'page_press':
      return browser.press(call.input)
    case 'page_hover':
      return browser.hover(call.input)
    case 'page_drag':
      return browser.drag(call.input)
    case 'page_scroll':
      return browser.scroll(call.input)
    case 'page_upload':
      return browser.upload(call.input)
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
    case 'site_console':
      return readSite(workbench, call.input)
    case 'phone_devices':
      return phone.devices()
    case 'phone_connect':
      return phone.connect(call.input.serial)
    case 'phone_disconnect':
      return phone.disconnect(call.input.serial)
    case 'phone_pages':
      return phone.pages(call.input.serial)
    case 'phone_attach':
      return phone.attach(call.input)
    case 'phone_navigate':
      return phone.navigate(call.input)
    case 'phone_snapshot':
      return phone.snapshot(call.input)
    case 'phone_tap':
      return phone.tap(call.input)
    case 'phone_fill':
      return phone.fill(call.input)
    case 'phone_swipe':
      return phone.swipe(call.input)
    case 'phone_screenshot':
      return phone.screenshot(call.input)
    case 'phone_console':
      return phone.readConsole(call.input)
    case 'phone_mock_set':
      return describePhoneMock(await phone.addMock(call.input))
    case 'phone_mock_list':
      return { items: phone.listMocks().map(describePhoneMock) }
    case 'phone_mock_clear':
      return { removed: phone.clearMocks(call.input.id) }
    case 'trace_list':
      return listTraces(workbench, call.input)
    case 'trace_read':
      return readTrace(workbench, call.input)
    case 'trace_detail':
      return readTraceEvent(workbench, call.input)
    case 'trace_start':
      // 手机网页要先由用户允许访问，录制不能绕过这一步。
      if (call.input.source === 'phone' && !(await phone.devices()).attached)
        throw problem('PHONE_NOT_CONNECTED', '尚未获准访问这台手机，请先调用 phone_connect 并接入网页。')
      return workbench.runTrace({ kind: 'start', ...call.input })
    case 'trace_stop':
      return workbench.runTrace({ kind: 'stop' })
  }
}

export { isDirect, runDirect, directDetail }
