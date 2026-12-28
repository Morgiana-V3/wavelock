/** 供 Agent 使用的 USB 真机操作。每台手机先由用户在桌面确认一次，授权只在本次接入期间有效。 */
import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { problem } from '@/main/lib/result'
import {
  describeElement,
  findByText,
  forceValue,
  hitTest,
  prepareFill,
  queryDeep
} from '@/main/module/managed/page'
import { formatTree, type AxNode } from '@/main/module/managed/snapshot'
import type { MockInput } from '@/main/module/managed/mock'
import type { UsbConsoleEntry, UsbInspector, UsbInspectTarget } from './inspect'
import type { PhonePorts } from './ports'
import type { UsbStatus } from './usb'

type Options = {
  getStatus: () => Promise<UsbStatus>
  inspector: UsbInspector
  ports: PhonePorts
  /** 截图保存目录 */
  directory: string
}
type Point = { x: number; y: number }
type Field = {
  value: string
  checked: boolean
  isLocked: boolean
  isToggle: boolean
  isPicker: boolean
  isPassword: boolean
}
type Element = { ref?: string; selector?: string; text?: string; exact?: boolean }
type Remote = { result: { value?: unknown; objectId?: string }; exceptionDetails?: { text?: string } }
type FrameNode = { frame: { id: string; name?: string; url: string }; childFrames?: FrameNode[] }

const describeField = `function () {
  const type = this.tagName === 'INPUT' ? this.type : ''
  return {
    value: String(this.isContentEditable ? this.textContent : (this.value ?? '')),
    checked: Boolean(this.checked),
    isLocked: this.matches(':disabled') || Boolean(this.readOnly && !['checkbox', 'radio'].includes(type)),
    isToggle: ['checkbox', 'radio'].includes(type),
    isPicker: ['date', 'time', 'month', 'week', 'datetime-local', 'color', 'range'].includes(type),
    isPassword: type === 'password'
  }
}`
const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max) + '…' : value)
const describePage = ({ id, socket, browser, title, url }: UsbInspectTarget) => ({
  id,
  socket,
  browser,
  title: clip(title, 120),
  url: url.split('#')[0].slice(0, 512)
})

const createPhoneAgent = ({ getStatus, inspector, ports, directory }: Options) => {
  const granted = new Set<string>()

  const requireGrant = (serial: string) => {
    if (!granted.has(serial))
      throw problem('PHONE_NOT_CONNECTED', '尚未获准访问这台手机，请先调用 phone_connect。')
  }
  /** 前台用户也可能切换手机或网页，每次操作都以当前会话重新核对。 */
  const requirePage = () => {
    const state = inspector.state
    if (state.mode !== 'cdp' || !state.serial)
      throw problem('NOT_ATTACHED', '尚未接入手机网页，请先调用 phone_attach 或 phone_navigate。')
    requireGrant(state.serial)
    return { ...state, serial: state.serial }
  }
  const describeState = () => {
    const { serial, targetId, title, url } = inspector.state
    return { serial, page: targetId, title: clip(title, 120), url: url.split('#')[0].slice(0, 512) }
  }

  const devices = async () => {
    const status = await getStatus()
    return {
      adbAvailable: status.adbAvailable,
      devices: status.devices.map((item) => ({ ...item, connected: granted.has(item.serial) })),
      attached: inspector.state.serial && granted.has(inspector.state.serial) ? describeState() : null
    }
  }

  const pages = async (serial: string) => {
    requireGrant(serial)
    const items = await inspector.listTargets(serial)
    return {
      serial,
      items: items.map(describePage),
      note: items.length
        ? undefined
        : '没有可调试的网页。请在手机上打开 Chrome，或用 phone_navigate 打开网址；App 内网页需要开启 WebView 调试。'
    }
  }

  const connect = async (serial: string) => {
    const status = await getStatus()
    if (!status.adbAvailable) throw problem('ADB_MISSING', '未检测到 ADB，请先安装 Android Platform Tools。')
    const device = status.devices.find((item) => item.serial === serial)
    if (!device) throw problem('DEVICE_NOT_FOUND', '未检测到该 USB 设备，请用 phone_devices 查看。')
    if (device.state !== 'device')
      throw problem('DEVICE_UNAVAILABLE', '手机未就绪，请在手机上允许 USB 调试或重新插拔数据线。')
    granted.add(serial)
    return { model: device.model, ...(await pages(serial)) }
  }

  const attach = async (input: { serial: string; page: string; socket?: string }) => {
    requireGrant(input.serial)
    const { state } = await inspector.attachPage({
      serial: input.serial,
      socket: input.socket ?? '',
      targetId: input.page,
      captureNetwork: true
    })
    if (state.mode !== 'cdp' || state.serial !== input.serial || state.targetId !== input.page)
      throw problem('ATTACH_FAILED', '未能接入手机网页，请确认手机已解锁且网页仍打开。')
    return describeState()
  }

  const evaluate = async (expression: string, byValue = true) => {
    const reply = await inspector.send<Remote>('Runtime.evaluate', {
      expression,
      returnByValue: byValue,
      awaitPromise: true
    })
    if (reply.exceptionDetails)
      throw problem('EVAL_ERROR', clip(reply.exceptionDetails.text ?? '页面脚本失败', 300))
    return reply.result
  }
  const callOn = async <T>(objectId: string, fn: string, args: unknown[] = []) => {
    const reply = await inspector.send<Remote>('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true
    })
    if (reply.exceptionDetails)
      throw problem('EVAL_ERROR', clip(reply.exceptionDetails.text ?? '页面脚本失败', 300))
    return reply.result.value as T
  }

  const waitLoaded = async (timeoutMs: number, loaderId?: string) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const { frameTree } = await inspector.send<{ frameTree: { frame: { loaderId?: string } } }>(
          'Page.getFrameTree'
        )
        const { value } = await evaluate('document.readyState')
        if (value === 'complete' && (!loaderId || frameTree.frame.loaderId === loaderId)) return true
      } catch (error) {
        // 跳转途中执行上下文会短暂失效；会话真的断开时直接返回错误。
        if (inspector.state.mode !== 'cdp') throw error
      }
      await delay(150)
    }
    return false
  }

  /** 网址指向本机时先映射端口。手机上的 localhost 是手机自己，没有映射就打不开电脑上的项目。 */
  const sharePorts = async (serial: string, url: URL, extra: number[] = []) => {
    const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.hostname === '[::1]') throw problem('INVALID_URL', '手机请使用 localhost 打开本机项目。')
    const own = isLocal ? [Number(url.port) || (url.protocol === 'https:' ? 443 : 80)] : []
    const list = [...new Set([...own, ...extra])]
    for (const port of list) await ports.share(serial, port)
    return list.length ? { sharedPorts: list } : {}
  }

  const navigate = async (input: {
    serial: string
    url?: string
    ports?: number[]
    newTab?: boolean
    timeoutMs?: number
  }) => {
    requireGrant(input.serial)
    const timeoutMs = input.timeoutMs ?? 15_000
    const url = input.url ? URL.parse(input.url) : undefined
    if (input.url && (!url || !['http:', 'https:'].includes(url.protocol)))
      throw problem('INVALID_URL', '只能打开 HTTP 或 HTTPS 地址。')
    const state = inspector.state
    const isAttached = state.mode === 'cdp' && state.serial === input.serial
    const mapped = url ? await sharePorts(input.serial, url, input.ports) : {}
    if (!url) {
      if (!isAttached) throw problem('NOT_ATTACHED', '没有可刷新的网页，请提供 url。')
      const before = await inspector.send<{ frameTree: { frame: { loaderId?: string } } }>(
        'Page.getFrameTree'
      )
      await inspector.reload()
      const deadline = Date.now() + timeoutMs
      let current = before.frameTree.frame.loaderId
      while (current === before.frameTree.frame.loaderId && Date.now() < deadline) {
        await delay(100)
        current = await inspector
          .send<{ frameTree: { frame: { loaderId?: string } } }>('Page.getFrameTree')
          .then((reply) => reply.frameTree.frame.loaderId)
          .catch(() => current)
      }
      return { loaded: await waitLoaded(Math.max(0, deadline - Date.now()), current), ...describeState() }
    }
    if (isAttached && !input.newTab) {
      const reply = await inspector.send<{ errorText?: string; loaderId?: string }>(
        'Page.navigate',
        { url: url.href },
        timeoutMs
      )
      if (reply.errorText) throw problem('NAVIGATION_FAILED', '手机未能打开网址：' + reply.errorText)
      return { loaded: await waitLoaded(timeoutMs, reply.loaderId), ...describeState(), ...mapped }
    }
    // 新标签页由手机浏览器创建，等它出现在调试列表后再接入，避免误接用户原有的网页。
    const before = new Set((await inspector.listTargets(input.serial)).map((item) => item.id))
    await inspector.openUrl(input.serial, url.href)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await delay(400)
      const added = (await inspector.listTargets(input.serial)).filter((item) => !before.has(item.id))
      const page = added.find((item) => URL.parse(item.url)?.origin === url.origin)
      if (!page) continue
      await attach({ serial: input.serial, page: page.id, socket: page.socket })
      return {
        loaded: await waitLoaded(Math.max(1000, deadline - Date.now())),
        ...describeState(),
        ...mapped
      }
    }
    throw problem('PAGE_NOT_FOUND', '已请求手机打开网址，但没有发现新网页。请解锁手机后用 phone_pages 查看。')
  }

  const snapshot = async (input: { interactiveOnly?: boolean; maxNodes?: number }) => {
    requirePage()
    const maxNodes = Math.min(input.maxNodes ?? 300, limit.snapshotNodes)
    const { frameTree } = await inspector.send<{ frameTree: FrameNode }>('Page.getFrameTree')
    const frames: FrameNode['frame'][] = []
    const walk = (node: FrameNode) => {
      frames.push(node.frame)
      node.childFrames?.forEach(walk)
    }
    walk(frameTree)
    const parts: string[] = []
    let nodes = 0
    let truncated = false
    for (const [index, frame] of frames.entries()) {
      if (nodes >= maxNodes) {
        truncated = true
        break
      }
      const reply = await inspector
        .send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree', { frameId: frame.id })
        .catch((error) => {
          if (!index) throw error
          return undefined
        })
      if (!reply?.nodes.length) continue
      const tree = formatTree(reply.nodes, {
        maxNodes: maxNodes - nodes,
        interactiveOnly: input.interactiveOnly ?? false
      })
      nodes += tree.nodes
      truncated ||= tree.truncated
      if (tree.text)
        parts.push(index ? '[iframe ' + (frame.name || frame.url) + ']\n' + tree.text : tree.text)
    }
    return { ...describeState(), text: parts.join('\n'), nodes, truncated }
  }

  const find = async (input: Element) => {
    if (input.ref) {
      const reply = await inspector
        .send<{ object?: { objectId?: string } }>('DOM.resolveNode', {
          backendNodeId: Number(input.ref.slice(1))
        })
        .catch(() => undefined)
      if (!reply?.object?.objectId)
        throw problem('STALE_REF', '元素已不在页面上，请重新调用 phone_snapshot。')
      return reply.object.objectId
    }
    const expression = input.selector
      ? '(' + queryDeep + ')(' + JSON.stringify(input.selector) + ')'
      : '(' + findByText + ')(' + JSON.stringify(input.text) + ',' + Boolean(input.exact) + ')'
    const { objectId } = await evaluate(expression, false)
    if (!objectId) throw problem('NOT_FOUND', '手机网页上找不到匹配的元素。')
    return objectId
  }

  /** 滚动到元素中心并返回触点，默认检查遮挡。 */
  const locate = async (objectId: string, force = false) => {
    await callOn(
      objectId,
      'function(){this.scrollIntoView({block:"center",inline:"center",behavior:"instant"})}'
    )
    const { quads } = await inspector
      .send<{ quads: number[][] }>('DOM.getContentQuads', { objectId })
      .catch(() => ({ quads: [] as number[][] }))
    const quad = quads.find((item) => Math.abs((item[2] - item[0]) * (item[5] - item[1])) > 1)
    if (!quad) throw problem('NOT_VISIBLE', '元素不可见或尺寸为 0。')
    const point = {
      x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
      y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4
    }
    if (force) return point
    // hitTest 按顶层文档坐标判断，iframe 内的元素坐标系不同，不做遮挡检查。
    // 触点相对可视区域，elementFromPoint 相对布局视口。键盘弹出或双指放大后两者会错开。
    const view = await callOn<Point & { scale: number; isTop: boolean }>(
      objectId,
      'function(){const v=window.top===this.ownerDocument.defaultView?visualViewport:null;return {isTop:!!v,x:v?v.offsetLeft:0,y:v?v.offsetTop:0,scale:v?v.scale:1}}'
    )
    const covered = view.isTop
      ? await callOn<string | null>(objectId, hitTest, [
          point.x / view.scale + view.x,
          point.y / view.scale + view.y
        ])
      : null
    if (covered) throw problem('COVERED', '目标被其他元素遮挡：' + covered + '。确认无误时传 force。')
    return point
  }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', point?: Point) =>
    inspector.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
  const press = async (point: Point) => {
    await touch('touchStart', point)
    await touch('touchEnd')
  }
  /** 元素与坐标只能给出一种，返回是否使用坐标。 */
  const checkTarget = (input: Element & Partial<Point>, isOptional = false) => {
    const hasPoint = input.x !== undefined && input.y !== undefined
    const count = [input.ref, input.selector, input.text].filter(Boolean).length + Number(hasPoint)
    if (count > 1 || (!count && !isOptional) || (input.x === undefined) !== (input.y === undefined))
      throw problem('INVALID_INPUT', '请只提供 ref、selector、text 或一组 x / y 坐标。')
    return { hasPoint, isEmpty: !count }
  }

  const tap = async (input: Element & Partial<Point> & { force?: boolean }) => {
    requirePage()
    let point = { x: input.x ?? 0, y: input.y ?? 0 }
    let tapped: string | undefined
    if (!checkTarget(input).hasPoint) {
      const objectId = await find(input)
      point = await locate(objectId, input.force)
      tapped = await callOn<string>(objectId, describeElement)
    }
    await press(point)
    return { tapped, x: Math.round(point.x), y: Math.round(point.y) }
  }

  /** 只做用户在手机上能做到的输入：不写入只读控件，也不绕过长度限制，返回控件里的实际值。 */
  const fill = async (input: Element & { value: string }) => {
    requirePage()
    checkTarget(input)
    const objectId = await find(input)
    const info = await callOn<Field>(objectId, describeField)
    if (info.isLocked) throw problem('NOT_EDITABLE', '目标处于禁用或只读状态。')
    if (info.isToggle && !['true', 'false'].includes(input.value))
      throw problem('INVALID_INPUT', '复选框和单选框的 value 只能是 true 或 false。')
    const { kind, value, checked } = await callOn<{ kind: string; value?: string; checked?: boolean }>(
      objectId,
      prepareFill,
      [input.value]
    )
    if (kind === 'missing-option') throw problem('NOT_FOUND', '下拉框中没有该选项。')
    if (kind === 'select') return { filled: kind, value }
    if (kind === 'toggle') {
      const want = input.value === 'true'
      if (want !== checked) {
        await press(await locate(objectId))
        const isChanged = async () => (await callOn<Field>(objectId, describeField)).checked === want
        for (let i = 0; i < 10 && !(await isChanged()); i++) await delay(50)
        if (!(await isChanged())) throw problem('FILL_FAILED', '点击后选中状态没有变成预期值。')
      }
      return { filled: kind, checked: want }
    }
    if (kind === 'other') throw problem('NOT_EDITABLE', '目标不是输入框、文本域、下拉框或可编辑区域。')
    if (info.isPicker) {
      // 日期、颜色等控件在手机上由系统选择器赋值，这里等效写入并派发事件。
      if (!(await callOn<boolean>(objectId, forceValue, [input.value])))
        throw problem('FILL_FAILED', '控件未接受该值，请检查格式，例如日期应为 2026-01-31。')
    } else if (input.value) await inspector.send('Input.insertText', { text: input.value })
    else {
      const key = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }
      await inspector.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await inspector.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    }
    const actual = (await callOn<Field>(objectId, describeField)).value
    if (Boolean(actual) !== Boolean(input.value))
      throw problem('FILL_FAILED', '输入框未接受该值，可能有格式限制。')
    return {
      filled: kind,
      value: info.isPassword ? undefined : clip(actual, 2000),
      /** 为 false 时表示页面截断或重新格式化了输入 */
      matches: actual === input.value
    }
  }

  const swipe = async (
    input: Element & Partial<Point> & { dx?: number; dy?: number; durationMs?: number; force?: boolean }
  ) => {
    requirePage()
    const { hasPoint, isEmpty } = checkTarget(input, true)
    const dx = input.dx ?? 0
    const dy = input.dy ?? 0
    if (!dx && !dy) throw problem('INVALID_INPUT', '请提供手指移动距离 dx 或 dy。')
    const { cssVisualViewport: view } = await inspector.send<{
      cssVisualViewport: { clientWidth: number; clientHeight: number }
    }>('Page.getLayoutMetrics')
    const start = hasPoint
      ? { x: input.x ?? 0, y: input.y ?? 0 }
      : isEmpty
        ? { x: (view.clientWidth - dx) / 2, y: (view.clientHeight - dy) / 2 }
        : await locate(await find(input), input.force)
    const end = { x: start.x + dx, y: start.y + dy }
    const isInside = ({ x, y }: Point) => x >= 0 && y >= 0 && x <= view.clientWidth && y <= view.clientHeight
    if (!isInside(start) || !isInside(end))
      throw problem(
        'OUT_OF_VIEW',
        '滑动超出可视区域（' +
          Math.round(view.clientWidth) +
          '×' +
          Math.round(view.clientHeight) +
          '），请缩短距离或分多次滑动。'
      )
    const duration = input.durationMs ?? 300
    const steps = Math.max(5, Math.round(duration / 16))
    const started = Date.now()
    await touch('touchStart', start)
    try {
      for (let i = 1; i <= steps; i++) {
        await delay(Math.max(0, started + (duration * i) / steps - Date.now()))
        await touch('touchMove', { x: start.x + (dx * i) / steps, y: start.y + (dy * i) / steps })
      }
      // 松手前停顿，避免惯性让滚动距离不可预期。
      await delay(80)
      await touch('touchEnd')
    } catch (error) {
      await touch('touchCancel').catch(() => undefined)
      throw error
    }
    await delay(150)
    const { value } = await evaluate('({x:Math.round(scrollX),y:Math.round(scrollY)})')
    const round = ({ x, y }: Point) => ({ x: Math.round(x), y: Math.round(y) })
    return { from: round(start), to: round(end), pageScroll: value as Point }
  }

  const screenshot = async (input: { format?: 'png' | 'jpeg'; inline?: boolean }) => {
    requirePage()
    const format = input.format ?? 'jpeg'
    const { data } = await inspector.send<{ data: string }>(
      'Page.captureScreenshot',
      format === 'jpeg' ? { format, quality: 70 } : { format },
      15_000
    )
    const bytes = Buffer.from(data, 'base64')
    await mkdir(directory, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const path = join(directory, stamp + '-' + randomBytes(3).toString('hex') + '.' + format)
    await writeFile(path, bytes)
    const inline = input.inline && bytes.length <= 1.5 * 1024 * 1024
    return {
      path,
      bytes: bytes.length,
      mimeType: 'image/' + format,
      image: inline ? data : undefined,
      note: input.inline && !inline ? '图片超过 1.5 MB，未内联返回，请读取 path。' : undefined
    }
  }

  const readConsole = (input: {
    level?: UsbConsoleEntry['level'] | 'all'
    afterSeq?: number
    search?: string
    limit?: number
  }) => {
    const { serial } = requirePage()
    const term = input.search?.toLowerCase()
    const logs = inspector.logs.filter((item) => item.serial === serial)
    const items = logs.filter(
      (item) =>
        (!input.level || input.level === 'all' || item.level === input.level) &&
        (!input.afterSeq || item.seq > input.afterSeq) &&
        (!term || item.text.toLowerCase().includes(term))
    )
    return {
      total: items.length,
      lastSeq: logs.at(-1)?.seq ?? 0,
      items: items
        .slice(-(input.limit ?? 50))
        .map(
          ({ serial: _serial, parts: _parts, table: _table, groups: _groups, group: _group, ...item }) => ({
            ...item,
            text: clip(item.text, 2000)
          })
        )
    }
  }

  const addMock = async (input: MockInput) => {
    const { serial } = requirePage()
    return { ...(await inspector.mocks.add(serial, input)), serial }
  }

  const disconnect = async (serial: string) => {
    const wasConnected = granted.delete(serial)
    if (wasConnected) inspector.mocks.remove(undefined, serial)
    if (wasConnected) await Promise.all([inspector.release(serial), ports.release(serial)])
    return { disconnected: wasConnected }
  }

  return {
    devices,
    connect,
    pages,
    attach,
    navigate,
    snapshot,
    tap,
    fill,
    swipe,
    screenshot,
    readConsole,
    addMock,
    listMocks: () => inspector.mocks.list(),
    clearMocks: (id?: string) => inspector.mocks.remove(id),
    disconnect,
    isGranted: (serial: string) => granted.has(serial),
    /** 权限切换或关闭接入时收回全部授权，不打断用户在界面上的真机调试。 */
    revoke: () => {
      granted.clear()
      inspector.mocks.remove()
      void ports.release()
    }
  }
}

export type PhoneAgent = ReturnType<typeof createPhoneAgent>
export { createPhoneAgent }
