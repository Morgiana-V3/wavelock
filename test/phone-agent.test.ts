/** Agent 真机操作的授权、会话核对、点击定位和网址转义。使用模拟的手机会话，不需要连接设备。 */
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { createPhoneAgent, type UsbInspector } from '@/main/module/mobile'
import { quoteShell } from '@/main/module/mobile/shell'
import { createPhoneMocks } from '@/main/module/mobile/mock'
import { hitTest, prepareFill } from '@/main/module/managed/page'
import { tools } from '@/module/mcp'

const setup = () => {
  const state = {
    mode: 'off' as 'off' | 'cdp',
    serial: null as string | null,
    targetId: null as string | null,
    title: '',
    url: ''
  }
  const page = {
    covered: null as string | null,
    isTop: true,
    offset: 0,
    kind: 'input',
    field: { value: '', checked: false, isLocked: false, isToggle: false, isPicker: false, isPassword: false }
  }
  const logs = [
    { seq: 1, at: 0, level: 'log', source: 'console', text: 'mine', serial: 'P1' },
    { seq: 2, at: 0, level: 'error', source: 'console', text: 'broken', serial: 'P1' },
    { seq: 3, at: 0, level: 'log', source: 'console', text: 'other phone', serial: 'P2' }
  ]
  const send = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'Runtime.evaluate') return { result: { objectId: 'node' } }
    if (method === 'Page.getLayoutMetrics')
      return { cssVisualViewport: { clientWidth: 400, clientHeight: 800 } }
    if (method === 'Input.insertText') page.field.value = String(params.text).slice(0, 4)
    if (method === 'DOM.getContentQuads') return { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] }
    if (method === 'Runtime.callFunctionOn') {
      const fn = String(params.functionDeclaration)
      if (fn === hitTest) return { result: { value: page.covered } }
      if (fn === prepareFill) return { result: { value: { kind: page.kind, checked: page.field.checked } } }
      if (fn.includes('isLocked')) return { result: { value: { ...page.field } } }
      if (fn.includes('visualViewport'))
        return { result: { value: { isTop: page.isTop, x: 0, y: page.offset, scale: 1 } } }
      return { result: { value: 'button' } }
    }
    return {}
  })
  const inspector = {
    mocks: createPhoneMocks(),
    send,
    logs,
    get state() {
      return { ...state }
    },
    listTargets: vi.fn(async () => []),
    attachPage: vi.fn(async (input: { serial: string; targetId: string }) => {
      Object.assign(state, { mode: 'cdp', serial: input.serial, targetId: input.targetId })
      return { state: { ...state }, logs: [] }
    }),
    openUrl: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined)
  }
  const ports = {
    share: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    size: 0
  }
  const phone = createPhoneAgent({
    ports,
    getStatus: async () => ({
      adbAvailable: true,
      adbPath: 'adb',
      pcProxy: null,
      devices: [
        { serial: 'P1', state: 'device', model: '甲' },
        { serial: 'P2', state: 'unauthorized', model: '乙' }
      ],
      active: null
    }),
    inspector: inspector as unknown as UsbInspector,
    directory: tmpdir()
  })
  const touches = () => send.mock.calls.filter(([method]) => method === 'Input.dispatchTouchEvent')
  return { phone, ports, inspector, state, page, touches }
}
const ready = async () => {
  const context = setup()
  await context.phone.connect('P1')
  await context.phone.attach({ serial: 'P1', page: 'A' })
  return context
}

describe('Agent USB 真机', () => {
  it('未授权、未就绪或前台切到其他手机时拒绝操作', async () => {
    const { phone, state, inspector } = setup()
    await expect(phone.attach({ serial: 'P1', page: 'A' })).rejects.toMatchObject({
      code: 'PHONE_NOT_CONNECTED'
    })
    await expect(phone.connect('P2')).rejects.toMatchObject({ code: 'DEVICE_UNAVAILABLE' })
    await expect(phone.connect('P9')).rejects.toMatchObject({ code: 'DEVICE_NOT_FOUND' })
    await phone.connect('P1')
    await expect(phone.snapshot({})).rejects.toMatchObject({ code: 'NOT_ATTACHED' })
    await phone.attach({ serial: 'P1', page: 'A' })
    state.serial = 'P2'
    await expect(phone.tap({ text: '提交' })).rejects.toMatchObject({ code: 'PHONE_NOT_CONNECTED' })
    expect((await phone.devices()).attached).toBeNull()
    await phone.disconnect('P1')
    expect(inspector.release).toHaveBeenCalledWith('P1')
    await expect(phone.pages('P1')).rejects.toMatchObject({ code: 'PHONE_NOT_CONNECTED' })
  })

  it('点击元素中心，遮挡时停止，force 或 iframe 内元素不做遮挡检查', async () => {
    const { phone, page, touches } = await ready()
    expect(await phone.tap({ text: '提交' })).toEqual({ tapped: 'button', x: 20, y: 30 })
    expect(touches().map(([, params]) => params)).toEqual([
      { type: 'touchStart', touchPoints: [{ x: 20, y: 30 }] },
      { type: 'touchEnd', touchPoints: [] }
    ])
    page.covered = 'div#mask'
    await expect(phone.tap({ text: '提交' })).rejects.toMatchObject({ code: 'COVERED' })
    expect(touches()).toHaveLength(2)
    await phone.tap({ text: '提交', force: true })
    page.isTop = false
    await phone.tap({ text: '提交' })
    expect(touches()).toHaveLength(6)
  })

  it('键盘弹出使可视区域偏移时，遮挡检查换算坐标而触点保持不变', async () => {
    const { phone, page, inspector, touches } = await ready()
    page.offset = 354
    await phone.tap({ text: '提交' })
    const check = inspector.send.mock.calls.find(([, params]) => params?.functionDeclaration === hitTest)
    expect(check?.[1]?.arguments).toEqual([{ value: 20 }, { value: 384 }])
    expect(touches()[0][1]).toEqual({ type: 'touchStart', touchPoints: [{ x: 20, y: 30 }] })
  })

  it('点击目标必须且只能给出一种', async () => {
    const { phone } = await ready()
    for (const input of [{}, { x: 1 }, { text: 'a', x: 1, y: 1 }, { ref: 'e1', selector: 'a' }])
      await expect(phone.tap(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await phone.tap({ x: 0, y: 5 })).toMatchObject({ x: 0, y: 5 })
  })

  it('填写返回实际值，拒绝只读控件，不回显密码', async () => {
    const { phone, page, inspector } = await ready()
    expect(await phone.fill({ selector: '#a', value: 'abc' })).toMatchObject({ value: 'abc', matches: true })
    expect(await phone.fill({ selector: '#a', value: 'abcdef' })).toMatchObject({
      value: 'abcd',
      matches: false
    })
    page.field.isPassword = true
    expect((await phone.fill({ selector: '#a', value: 'pw' })).value).toBeUndefined()
    page.field.isToggle = true
    await expect(phone.fill({ selector: '#a', value: '选中' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    page.field.isLocked = true
    inspector.send.mockClear()
    await expect(phone.fill({ selector: '#a', value: 'x' })).rejects.toMatchObject({ code: 'NOT_EDITABLE' })
    expect(inspector.send.mock.calls.some(([method]) => method.startsWith('Input.'))).toBe(false)
  })

  it('滑动保持在可视区域内，中断时取消触摸', async () => {
    const { phone, inspector, touches } = await ready()
    expect(await phone.swipe({ dy: -400, durationMs: 50 })).toMatchObject({
      from: { x: 200, y: 600 },
      to: { x: 200, y: 200 }
    })
    expect(touches().at(0)?.[1]).toMatchObject({ type: 'touchStart' })
    expect(touches().at(-2)?.[1]).toEqual({ type: 'touchMove', touchPoints: [{ x: 200, y: 200 }] })
    expect(touches().at(-1)?.[1]).toEqual({ type: 'touchEnd', touchPoints: [] })
    const count = touches().length
    await expect(phone.swipe({ dy: -900 })).rejects.toMatchObject({ code: 'OUT_OF_VIEW' })
    await expect(phone.swipe({ text: '滑块', dx: -100 })).rejects.toMatchObject({ code: 'OUT_OF_VIEW' })
    await expect(phone.swipe({})).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(touches()).toHaveLength(count)
    const send = inspector.send.getMockImplementation()
    inspector.send.mockImplementation(async (method, params) => {
      if (params?.type === 'touchMove') throw new Error('断开')
      return send?.(method, params) ?? {}
    })
    await expect(phone.swipe({ dx: 50 })).rejects.toThrow('断开')
    expect(touches().at(-1)?.[1]).toMatchObject({ type: 'touchCancel' })
  })

  it('控制台只返回已授权手机的日志并支持增量读取', async () => {
    const { phone } = await ready()
    expect(phone.readConsole({})).toMatchObject({ total: 2, lastSeq: 2 })
    expect(phone.readConsole({ afterSeq: 1 }).items.map((item) => item.text)).toEqual(['broken'])
    expect(phone.readConsole({ level: 'error' }).total).toBe(1)
  })

  it('拒绝非网页地址，传给手机 shell 的网址整体加引号', async () => {
    const { phone, inspector } = await ready()
    for (const url of ['javascript:alert(1)', 'intent://x', 'file:///sdcard/a'])
      await expect(phone.navigate({ serial: 'P1', url })).rejects.toMatchObject({ code: 'INVALID_URL' })
    expect(inspector.openUrl).not.toHaveBeenCalled()
    expect(quoteShell('https://a.test/?x=1&y=2;reboot')).toBe("'https://a.test/?x=1&y=2;reboot'")
    expect(quoteShell("https://a.test/'$(id)")).toBe("'https://a.test/'\\''$(id)'")
  })

  it('打开本机网址前映射端口，断开和收回授权时清理', async () => {
    const { phone, ports, inspector } = await ready()
    const open = async (url: string, extra?: number[]) => {
      ports.share.mockClear()
      inspector.send.mockImplementation(async (method) =>
        method === 'Page.navigate' ? ({ errorText: 'stop' } as object) : {}
      )
      await expect(phone.navigate({ serial: 'P1', url, ports: extra })).rejects.toMatchObject({
        code: 'NAVIGATION_FAILED'
      })
      return ports.share.mock.calls
    }
    expect(await open('http://localhost:5173/a', [3000, 5173])).toEqual([
      ['P1', 5173],
      ['P1', 3000]
    ])
    expect(await open('https://a.test/')).toEqual([])
    await expect(phone.navigate({ serial: 'P1', url: 'http://[::1]:5173/' })).rejects.toMatchObject({
      code: 'INVALID_URL'
    })
    await phone.disconnect('P1')
    expect(ports.release).toHaveBeenLastCalledWith('P1')
    phone.revoke()
    expect(ports.release).toHaveBeenLastCalledWith()
  })

  it('接入网页后才能设置模拟，断开和收回授权时清除', async () => {
    const { phone, state } = await ready()
    state.serial = 'P2'
    await expect(phone.addMock({ url: '/api', status: 500 })).rejects.toMatchObject({
      code: 'PHONE_NOT_CONNECTED'
    })
    state.serial = 'P1'
    expect(await phone.addMock({ url: '/api', status: 500 })).toMatchObject({ serial: 'P1', hits: 0 })
    await phone.disconnect('P1')
    expect(phone.listMocks()).toEqual([])
    await phone.connect('P1')
    await phone.addMock({ url: '/api', status: 500 })
    phone.revoke()
    expect(phone.listMocks()).toEqual([])
  })

  it('工具权限和参数边界', () => {
    expect(tools.phone_connect.access).toBe('confirm')
    for (const name of [
      'phone_devices',
      'phone_pages',
      'phone_snapshot',
      'phone_console',
      'phone_screenshot',
      'phone_mock_list'
    ] as const)
      expect(tools[name].access).toBe('read')
    for (const name of [
      'phone_mock_set',
      'phone_mock_clear',
      'phone_attach',
      'phone_navigate',
      'phone_tap',
      'phone_fill',
      'phone_swipe',
      'phone_disconnect'
    ] as const)
      expect(tools[name].access).toBe('write')
    expect(tools.phone_connect.inputSchema.safeParse({ serial: 'a; reboot' }).success).toBe(false)
    expect(tools.requests.inputSchema.safeParse({ source: 'usb' }).success).toBe(true)
  })
})
