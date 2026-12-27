/** 录制的时间线、正文、脱敏和文件管理。网页用假的调试通道代替。 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createTraces } from '@/main/module/trace'
import { cleanBody, createSharer, hideCredentials, hidePasswords } from '@/main/module/trace/redact'
import { isFailed, traceCommand, type TraceEvent } from '@/module/trace'

let directory: string
let traces: ReturnType<typeof createTraces>
let capture: ReturnType<typeof createCapture>
const notices: string[] = []
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'wavelock-trace-'))
  capture = createCapture(() => undefined)
  notices.length = 0
  traces = createTraces({
    directory,
    capture,
    onChange: () => undefined,
    onNotice: (text) => notices.push(text)
  })
})
afterEach(async () => {
  await traces.dispose()
  await rm(directory, { recursive: true, force: true })
})

const openPage = (source: 'browser' | 'phone' = 'browser', url = 'https://shop.test/cart?token=abc') => {
  const calls: string[] = []
  const send = vi.fn(async (method: string) => {
    calls.push(method)
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
    if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 's1' }
    if (method === 'Page.captureScreenshot') return { data: Buffer.from('shot').toString('base64') }
    return {}
  })
  const port = traces.open({
    source,
    send: send as never,
    getInfo: () => ({ url, title: '购物车' }),
    isActive: () => true
  })
  const act = (data: object) =>
    port.handle('Runtime.bindingCalled', { name: '__wavelockTrace', payload: JSON.stringify(data) })
  return { port, act, calls }
}
const target = { role: 'button', name: '下单', selector: '#buy' }
const request = (path: string, body = '', source: 'managed' | 'usb' | 'proxy' = 'managed') =>
  capture.start({
    source,
    url: new URL('https://shop.test' + path),
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'sid=1' },
    type: 'fetch',
    body
  })

it('按时间记录操作、请求和报错，并把请求对应到上一步操作', async () => {
  const { port, act, calls } = openPage()
  const started = await traces.start({ source: 'browser' })
  expect(started.name).toBe('购物车')
  act({ type: 'input', key: 1, target: { role: 'textbox', name: '数量', selector: '#n' }, value: '1' })
  act({ type: 'input', key: 1, target: { role: 'textbox', name: '数量', selector: '#n' }, value: '12' })
  act({ type: 'click', target, x: 10.4, y: 20 })
  const id = request('/api/order', '{"id":12345678901234567890,"password":"p@ss"}')
  request('/other', '', 'proxy')
  port.log({ level: 'error', source: 'exception', text: 'boom' })
  port.log({ level: 'error', source: 'exception', text: 'boom' })
  port.log({ level: 'error', source: 'network', text: 'Failed to load resource' })
  capture.finish(id, {
    status: 500,
    headers: { 'content-type': 'application/json' },
    body: '{"error":"库存不足"}'
  })
  const info = await traces.stop()
  expect(info.counts).toEqual({ steps: 2, requests: 1, errors: 2 })

  const trace = await traces.read(info.id)
  expect(trace.events.map(({ type, after }) => [type, after])).toEqual([
    ['navigate', undefined],
    ['input', undefined],
    ['click', undefined],
    ['request', 'e3'],
    ['console', 'e3']
  ])
  expect(trace.events[1]).toMatchObject({ value: '12' })
  expect(trace.events[2]).toMatchObject({ target, x: 10, y: 20 })
  expect(trace.events[3]).toMatchObject({ status: 500, body: 'bodies/e4.json' })
  expect(trace.events[4]).toMatchObject({ text: 'boom', count: 2 })

  const { body } = await traces.readEvent(info.id, 'e4')
  expect(body?.requestBody).toBe('{"id":12345678901234567890,"password":"（已隐藏）"}')
  expect(body?.responseBody).toBe('{"error":"库存不足"}')
  expect(body?.requestHeaders.cookie).toBe('sid=1')
  expect(calls).toContain('Page.removeScriptToEvaluateOnNewDocument')
  expect(calls).toContain('Runtime.removeBinding')
})

it('清空或淘汰请求记录后，录制里的正文仍在', async () => {
  openPage()
  await traces.start({ source: 'browser' })
  const id = request('/api/a', '{"a":1}')
  capture.finish(id, { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  capture.clear()
  const info = await traces.stop()
  const event = (await traces.read(info.id)).events.find((item) => item.type === 'request')
  expect((await traces.readEvent(info.id, event!.id)).body?.responseBody).toBe('{"ok":true}')
})

it('不接收伪造的事件类型，不记录密码内容', async () => {
  const { act } = openPage()
  await traces.start({ source: 'browser' })
  act({ type: 'request', url: 'https://evil.test' })
  act({ type: 'click', target: { selector: 5 }, x: 'a' })
  act({ type: 'input', key: 1, target, value: 'secret', masked: true })
  const info = await traces.stop()
  const { events } = await traces.read(info.id)
  expect(events.map((item) => item.type)).toEqual(['navigate', 'click', 'input'])
  expect(events[1].target).toBeUndefined()
  expect(events[2]).toMatchObject({ value: null, masked: true })
  expect(await readFile(join(directory, info.id, 'timeline.json'), 'utf8')).not.toContain('secret')
})

it('没有网页或正在录制时不能开始，暂停的请求记录会自动继续', async () => {
  await expect(traces.start({ source: 'phone' })).rejects.toMatchObject({ code: 'TRACE_NO_PAGE' })
  openPage('phone')
  await expect(traces.start({ source: 'browser' })).rejects.toMatchObject({ code: 'TRACE_NO_PAGE' })
  capture.toggle()
  await traces.start({ source: 'phone', name: '真机下单' })
  expect(capture.isPaused).toBe(false)
  await expect(traces.start({ source: 'phone' })).rejects.toMatchObject({ code: 'TRACE_BUSY' })
  request('/web', '', 'managed')
  request('/phone', '', 'usb')
  expect(traces.state.active).toMatchObject({ name: '真机下单', counts: { requests: 1 } })
  await traces.stop()
  await expect(traces.stop()).rejects.toMatchObject({ code: 'TRACE_IDLE' })
})

it('网页断开一段时间后自动保存，重新接入则继续', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = openPage()
    await traces.start({ source: 'browser' })
    first.port.close()
    await vi.advanceTimersByTimeAsync(5000)
    const second = openPage('browser', 'https://shop.test/pay')
    await second.port.ready
    await vi.advanceTimersByTimeAsync(10_000)
    expect(traces.isBusy).toBe(true)
    second.act({ type: 'click', target })
    expect((await traces.read()).events.at(-1)).toMatchObject({ type: 'click', page: 'p2' })
    second.port.close()
    await vi.advanceTimersByTimeAsync(10_000)
  } finally {
    vi.useRealTimers()
  }
  await vi.waitFor(() => expect(traces.isBusy).toBe(false))
  await vi.waitFor(() => expect(notices[0]).toContain('已自动停止并保存'))
})

it('重启后仍能列出，支持改名、导出脱敏和删除', async () => {
  const { act } = openPage()
  await traces.start({ source: 'browser' })
  act({ type: 'click', target })
  const id = request('/api/login?access_token=abc123', '{"token":"t-1","city":"上海"}')
  capture.finish(id, {
    status: 200,
    headers: { 'content-type': 'application/json', 'set-cookie': 'sid=9' },
    body: '{"session_id":"s-1","name":"张三"}'
  })
  const info = await traces.stop()
  await traces.rename(info.id, '登录')
  const next = createTraces({ directory, capture, onChange: () => undefined, onNotice: () => undefined })
  expect((await next.read()).name).toBe('登录')
  expect(next.state.items).toHaveLength(1)

  const output = join(directory, 'shared')
  await next.share(info.id, output, false)
  const shared = await readFile(join(output, 'timeline.json'), 'utf8')
  const [name] = await readdir(join(output, 'bodies'))
  const body = await readFile(join(output, 'bodies', name), 'utf8')
  for (const secret of ['abc', 't-1', 's-1', 'sid=']) expect(shared + body).not.toContain(secret)
  expect(body).toContain('上海')
  expect(body).toContain('张三')
  await expect(next.share(info.id, output, false)).rejects.toMatchObject({ code: 'EXPORT_EXISTS' })
  await next.share(info.id, output + '-raw', true)
  expect(await readFile(join(output + '-raw', 'bodies', name), 'utf8')).toContain('sid=9')

  await next.remove(info.id)
  expect(next.state.items).toEqual([])
  expect(await readdir(directory)).not.toContain(info.id)
  await expect(next.read(info.id)).rejects.toMatchObject({ code: 'TRACE_MISSING' })
  await next.dispose()
})

it('脱敏只替换敏感字段的值', () => {
  expect(hidePasswords('a=1&password=x%20y&b=2')).toBe('a=1&password=（已隐藏）&b=2')
  expect(hidePasswords('https://a.test/?pwd=1#x')).toBe('https://a.test/?pwd=（已隐藏）#x')
  expect(hidePasswords('{"passed":true,"n":1}')).toBe('{"passed":true,"n":1}')
  expect(hidePasswords('{"data":"{\\"password\\":\\"x\\"}"}')).toBe(
    '{"data":"{\\"password\\":\\"（已隐藏）\\"}"}'
  )
  expect(hidePasswords('--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nabc\r\n--b')).toBe(
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\n（已隐藏）\r\n--b'
  )
  expect(hideCredentials('Authorization: Bearer abcdefghijk')).not.toContain('abcdefghijk')
  expect(hideCredentials('eyJhbGciOiJI.eyJzdWIiOiIx.c2ln')).toBe('（已隐藏）')
  const body = {
    requestHeaders: { 'x-csrf-token': 'a' },
    requestBody: '',
    responseHeaders: {},
    responseBody: ''
  }
  expect(createSharer([]).body(body).requestHeaders).toEqual({ 'x-csrf-token': '（已隐藏）' })
  expect(cleanBody(body).requestHeaders).toEqual({ 'x-csrf-token': 'a' })
})

it('导出时隐藏网址里的设备标识和随机串，同一个值在别处也隐藏', () => {
  const id = 'F396121FEFE632A07D0CFC8D3B0647EC'
  const url = (query: string) => 'https://a.test/s?' + query
  const sharer = createSharer([url('cproid=' + id + '%3AFG%3D1')])
  expect(sharer.url(url('cproid=' + id + '%3AFG%3D1&wd=%E4%BD%A0'))).toBe(
    url('cproid=（已隐藏）&wd=%E4%BD%A0')
  )
  expect(sharer.url(url('rsv_t=2677ff5WC54FH%2Bzl9F516vUqzu%2F3w5&page=2&vid=13974725395309957144'))).toBe(
    url('rsv_t=（已隐藏）&page=2&vid=13974725395309957144')
  )
  const nested = sharer.url(
    url('data=' + encodeURIComponent(JSON.stringify({ city: '上海', cuid: 'x1', c: 'BAIDUID%3D' + id })))
  )
  expect(nested).not.toContain(id)
  expect(decodeURIComponent(nested)).toContain('"city":"上海","cuid":"（已隐藏）"')
  expect(sharer.url(url('next=' + encodeURIComponent(url('sid=s-9&q=1'))))).not.toContain('s-9')
  const order = url('order=0b9d5f0e-6c1b-4c0e-9a51-3a6a2f0c1d2e')
  expect(sharer.url(order)).toBe(order)
  const event = sharer.event({ id: 'e1', at: 0, type: 'console', text: '设备 ' + id + ' 已登记' })
  expect(event.text).toBe('设备 （已隐藏） 已登记')
})

it('取消的请求和被拦下的统计打点不算报错', () => {
  const check = (url: string, error?: string, resource: TraceEvent['resource'] = 'image', status = 0) =>
    isFailed({ id: 'e1', at: 0, type: 'request', url, error, resource, status })
  const orb = 'net::ERR_BLOCKED_BY_ORB'
  expect(check('https://log.test/ztbox?a=1', orb)).toBe(false)
  expect(check('https://log.test/v.gif?a=1', orb)).toBe(false)
  expect(check('https://cdn.test/a', '已取消', 'other')).toBe(false)
  expect(check('https://cdn.test/cover.jpg?x=1', orb)).toBe(true)
  expect(check('https://cdn.test/cover.gif', orb)).toBe(true)
  expect(check('https://api.test/data', orb, 'script')).toBe(true)
  expect(check('https://api.test/data', 'CORS：MissingAllowOriginHeader', 'api')).toBe(true)
  expect(check('https://api.test/data', undefined, 'api', 500)).toBe(true)
})

it('默认不截图，开启后才保存', async () => {
  const { calls } = openPage()
  const plain = await traces.start({ source: 'browser' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await traces.stop()
  expect(calls).not.toContain('Page.captureScreenshot')
  expect(await readdir(traces.getFolder(plain.id))).not.toContain('shots')
  await traces.share(plain.id, join(directory, 'plain'), false)
  expect(await readFile(join(directory, 'plain', '说明.md'), 'utf8')).not.toContain('shots/')

  const { id } = await traces.start({ source: 'browser', shots: true })
  await vi.waitFor(async () => expect(await readdir(join(traces.getFolder(id), 'shots'))).toEqual(['e1.jpg']))
  await traces.stop()
  await traces.share(id, join(directory, 'shot'), false)
  expect(await readdir(join(directory, 'shot', 'shots'))).toEqual(['e1.jpg'])
})

it('录制编号不能指向其他目录', () => {
  expect(traceCommand.safeParse({ kind: 'remove', id: '../../x' }).success).toBe(false)
  expect(() => traces.getFolder('..')).toThrow()
})
