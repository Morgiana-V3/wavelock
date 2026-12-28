/** 手机整机画面与触摸操作，以及同时接入的网页调试：日志、请求、执行 JS 和定位元素。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { problem } from '@/main/lib/result'
import type { Capture } from '@/main/module/capture'
import { createRecorder } from '@/main/module/managed/network'
import type { Paused } from '@/main/module/managed/mock'
import type { TracePort, TraceService } from '@/main/module/trace'
import { pageScript } from '@/config/page'
import type { ConsoleTable, ConsoleValue, PhoneFront, PhoneNode } from '@/module/debug'
import {
  joinParts,
  needsPreview,
  readGetter,
  readPreview,
  readProps,
  toParts,
  type RemoteObj
} from './console'
import { readCopy, readTable, runCode } from './evaluate'
import { createPhoneMocks } from './mock'
import { createPhoneScreen, type PhoneScreen } from './screen'
import { createInputQueue, createPhoneShell, quoteShell, type PhoneShell } from './shell'
import { getSocketPackage, parseFrontApp, pickVisible } from './browsers'
import { completeUrl } from '@/module/address'

const execFileAsync = promisify(execFile)
/** 打开网址后，等浏览器把网页列入调试列表的时间 */
const openWaitMs = 6000

type UsbInspectTarget = {
  id: string
  socket: string
  browser: string
  title: string
  url: string
  wsUrl: string
  view?: {
    visible?: boolean
    empty?: boolean
    screenX?: number
    screenY?: number
    width?: number
    height?: number
  }
}

type UsbConsoleEntry = {
  seq: number
  at: number
  level: 'log' | 'info' | 'warning' | 'error' | 'debug' | 'command' | 'result'
  source: string
  text: string
  /** 含有对象的日志才有，按参数分开保存 */
  parts?: ConsoleValue[]
  url?: string
  /** 所在分组的序号，由外到内 */
  groups?: number[]
  /** 这条日志是一个分组的标题 */
  group?: 'open' | 'collapsed'
  /** console.table 的内容 */
  table?: ConsoleTable
  /** 产生这条日志的手机 */
  serial?: string
}

type UsbInspectState = {
  /** 是否接入了手机网页 */
  mode: 'off' | 'cdp'
  /** 是否正在显示手机画面 */
  isMirroring: boolean
  serial: string | null
  socket: string | null
  targetId: string | null
  title: string
  url: string
  captureNetwork: boolean
  /** 手机屏幕的像素尺寸 */
  width: number
  height: number
}

/** 网页在手机屏幕上的位置，单位是屏幕像素。scale 是一个网页像素对应的屏幕像素。 */
type PageArea = { x: number; y: number; width: number; height: number; scale: number }

type UsbInspectEvent =
  | { type: 'state'; state: UsbInspectState }
  | { type: 'frame'; data: string; width: number; height: number }
  /** 整机画面的一帧 H.264 数据，start 表示换了新的视频流 */
  | { type: 'video'; start: boolean; key: boolean; codec?: string; data: Uint8Array }
  | { type: 'console'; entry: UsbConsoleEntry }
  | { type: 'consoleClear' }
  | { type: 'copy'; text: string }
  | { type: 'picking'; isPicking: boolean }
  | { type: 'error'; message: string }

const mapLevel = (type: string): UsbConsoleEntry['level'] => {
  if (type === 'error' || type === 'assert') return 'error'
  if (type === 'warning' || type === 'warn') return 'warning'
  if (type === 'info') return 'info'
  if (type === 'debug') return 'debug'
  return 'log'
}

/** 双屏手机会在图片前输出一段警告，需要从 PNG 文件头开始截取。 */
const pickPng = (data: Buffer) => {
  const start = data.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (start < 0) throw problem('SCREEN_FAILED', '手机没有返回可用的截图。')
  return start ? data.subarray(start) : data
}

const parseDevToolsSockets = (unixText: string): string[] => {
  const found = new Set<string>()
  for (const line of unixText.split(/\r?\n/)) {
    const match = /@([^\s]*devtools_remote[^\s]*)/i.exec(line)
    if (match?.[1]) found.add(match[1])
  }
  // 优先展示 chrome_devtools_remote，再列 WebView 调试套接字
  return [...found].sort((a, b) => {
    const aChrome = a.startsWith('chrome_devtools_remote') ? 0 : 1
    const bChrome = b.startsWith('chrome_devtools_remote') ? 0 : 1
    return aChrome - bChrome || a.localeCompare(b)
  })
}

/** WebView 会在描述里附上自己的位置和是否可见，浏览器标签页没有。 */
const parseView = (text: unknown): UsbInspectTarget['view'] => {
  if (typeof text !== 'string' || !text.startsWith('{')) return
  try {
    return JSON.parse(text) as UsbInspectTarget['view']
  } catch {
    // 格式不认识时按没有描述处理。
  }
}

/** 主屏状态栏的高度，状态栏隐藏时为 0。width 用来排除手机上的其他屏幕。 */
const parseStatusBar = (text: string, width: number) => {
  for (const line of text.split('\n')) {
    const match = /type=statusBars frame=\[0,0\]\[(\d+),(\d+)\] visible=(true|false)/.exec(line)
    if (match && Number(match[1]) === width) return match[3] === 'true' ? Number(match[2]) : 0
  }
  return 0
}

/** 浏览器不报告哪个标签页正在显示，只能问网页自己。后台标签页可能被冻结，超时按不可见处理。 */
const isPageVisible = (wsUrl: string) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(wsUrl)
    const finish = (value: boolean) => {
      clearTimeout(timer)
      socket.close()
      resolve(value)
    }
    const timer = setTimeout(() => finish(false), 1000)
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression: "document.visibilityState === 'visible'" }
        })
      )
    socket.onmessage = ({ data }) => finish(String(data).includes('"value":true'))
    socket.onerror = () => finish(false)
  })

const createUsbInspector = (options: {
  getAdb: () => Promise<string>
  capture: Capture
  traces: TraceService
  onEvent: (event: UsbInspectEvent) => void
}) => {
  const forwards = new Map<string, { serial: string; socket: string; localPort: number }>()
  let ws: WebSocket | undefined
  /** 当前网页的调试地址，开发者工具用它另开一个连接 */
  let pageUrl = ''
  let recorder: ReturnType<typeof createRecorder> | undefined
  let trace: TracePort | undefined
  /** 接入时手机会先补发旧日志，补发结束后才算新产生的 */
  let isLive = false
  let screen: PhoneScreen | undefined
  let mirrorToken = 0
  /** 触摸单独占用一个通道，不受屏幕尺寸查询影响。 */
  const shells = new Map<string, PhoneShell>()
  const pushInput = createInputQueue()
  let attachToken = 0
  let seq = 0
  let consoleSeq = 0
  const logs: UsbConsoleEntry[] = []
  /** 每次接入加一，旧接入里的对象编号随之作废 */
  let session = 0
  /** 重新接入时手机会重发旧日志，用来源和时间认出同一条 */
  const origins = new WeakMap<UsbConsoleEntry, { key: string; session: number }>()
  /** 当前打开着的 console.group */
  let groups: number[] = []
  /** 接入前由日志脚本转发的日志，浏览器没有保存真实位置，需要向网页读取 */
  let lost: { seq: number; time: number; context: number }[] = []
  const notes = new Map<string, string>()
  const mocks = createPhoneMocks()
  const pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void
      reject: (error: Error) => void
      timer: NodeJS.Timeout
    }
  >()

  let current: UsbInspectState = {
    mode: 'off',
    isMirroring: false,
    serial: null,
    socket: null,
    targetId: null,
    title: '',
    url: '',
    captureNetwork: true,
    width: 390,
    height: 844
  }

  const runAdbText = async (adb: string, args: string[], timeout = 10_000) => {
    const { stdout } = await execFileAsync(adb, args, { timeout, windowsHide: true })
    return stdout.trim()
  }

  const runAdbBuffer = async (adb: string, args: string[], timeout = 10_000) => {
    const { stdout } = await execFileAsync(adb, args, {
      timeout,
      windowsHide: true,
      encoding: 'buffer',
      maxBuffer: 16 * 1024 * 1024
    })
    return stdout
  }

  const emitState = () => options.onEvent({ type: 'state', state: { ...current } })

  /** origin.time 是手机记录的时间。同一条日志重发时更新原来那条，既不重复，对象也能重新展开。 */
  const pushLog = (entry: Omit<UsbConsoleEntry, 'seq' | 'at'>, origin?: { time?: unknown; text: string }) => {
    const serial = current.serial ?? undefined
    const time = typeof origin?.time === 'number' ? origin.time : undefined
    const key =
      time === undefined
        ? ''
        : [serial, current.targetId, time, entry.level, entry.source, origin?.text].join('\n')
    const index = key
      ? logs.findIndex((item) => {
          const known = origins.get(item)
          return known?.key === key && known.session !== session
        })
      : -1
    const old = logs[index]
    const full: UsbConsoleEntry = {
      ...entry,
      serial,
      seq: old?.seq ?? ++consoleSeq,
      at: old?.at ?? Math.round(time ?? Date.now())
    }
    if (key) origins.set(full, { key, session })
    if (old) logs[index] = full
    else logs.push(full)
    if (logs.length > 500) logs.shift()
    options.onEvent({ type: 'console', entry: full })
    if (isLive && !old) trace?.log({ ...full, url: full.url })
    return full
  }

  /** 手机重发的旧日志不带对象摘要，需要补读一次再更新。 */
  const pushArgs = (
    entry: Pick<UsbConsoleEntry, 'level' | 'source' | 'url' | 'groups' | 'group'>,
    args: RemoteObj[],
    time?: unknown
  ) => {
    const text = args
      .map((item) => String(item.value ?? item.unserializableValue ?? item.description))
      .join(' ')
    const pushed = pushLog({ ...entry, ...describeArgs(args) }, { time, text })
    if (args.some(needsPreview)) {
      const from = session
      void Promise.all(args.map((item) => (needsPreview(item) ? readPreview(sendCdp, item) : item))).then(
        (items) => {
          if (from === session) patchLog(pushed.seq, describeArgs(items))
        }
      )
    }
    return pushed
  }

  /** 日志显示后才读到的内容，补进原来那条。 */
  const patchLog = (seq: number, change: Partial<UsbConsoleEntry>) => {
    const index = logs.findIndex((item) => item.seq === seq)
    const old = logs[index]
    if (!old) return
    const next = { ...old, ...change }
    const known = origins.get(old)
    if (known) origins.set(next, known)
    logs[index] = next
    options.onEvent({ type: 'console', entry: next })
  }

  const toPlace = (url: string, line: number) => url.split('?')[0] + ':' + line

  /** 日志脚本和浏览器各记了一份，按时间先后一一对应。 */
  const findPlaces = async () => {
    const items = lost
    lost = []
    const from = session
    for (const context of new Set(items.map((item) => item.context))) {
      const reply = await sendCdp<{ result?: { value?: unknown } }>('Runtime.evaluate', {
        expression: "globalThis[Symbol.for('wavelock.page')]?.places",
        contextId: context,
        returnByValue: true,
        silent: true
      }).catch(() => undefined)
      if (from !== session) return
      const places = Array.isArray(reply?.result?.value) ? (reply.result.value as [number, string][]) : []
      let index = 0
      for (const item of items) {
        if (item.context !== context) continue
        while ((places[index]?.[0] ?? Infinity) < item.time - 5) index++
        const place = places[index]
        if (!place || place[0] > item.time + 5) continue
        index++
        const match = /^(.+):(\d+):\d+$/.exec(place[1])
        if (match?.[1]) patchLog(item.seq, { url: toPlace(match[1], Number(match[2])) })
      }
    }
  }

  const handleConsole = (params: Record<string, unknown>) => {
    const type = String(params.type ?? 'log')
    if (type === 'endGroup') return void groups.pop()
    if (type === 'clear') {
      groups = []
      pushLog(
        { level: 'info', source: 'console', text: '网页执行了 console.clear()，这里已显示的日志仍然保留' },
        { time: params.timestamp, text: type }
      )
      return
    }
    const args = (params.args as RemoteObj[] | undefined) ?? []
    const frames =
      (params.stackTrace as { callFrames?: { url: string; lineNumber: number }[] } | undefined)?.callFrames ??
      []
    // 「自动抓取」包了一层 console，跳过它才是真正打印日志的位置。
    const frame = frames.find((item) => item.url !== pageScript)
    const isGroup = type === 'startGroup' || type === 'startGroupCollapsed'
    const pushed = pushArgs(
      {
        level: mapLevel(type),
        source: 'console',
        url: frame?.url ? toPlace(frame.url, frame.lineNumber + 1) : undefined,
        ...(groups.length && { groups: [...groups] }),
        ...(isGroup && { group: type === 'startGroup' ? 'open' : 'collapsed' })
      },
      args,
      params.timestamp
    )
    if (isGroup) groups.push(pushed.seq)
    if (frames.length && !frame)
      lost.push({
        seq: pushed.seq,
        time: Number(params.timestamp),
        context: Number(params.executionContextId)
      })
    if (type !== 'table') return
    const from = session
    void readTable(sendCdp, args).then((table) => {
      if (table && from === session) patchLog(pushed.seq, { table })
    })
  }

  const describeArgs = (args: RemoteObj[]) => {
    const parts = toParts(args, session)
    return { text: joinParts(parts), ...(parts.some((part) => part.id || part.style) && { parts }) }
  }

  const ensureForward = async (adb: string, serial: string, socket: string) => {
    const key = serial + '::' + socket
    const existing = forwards.get(key)
    if (existing) {
      // 验证映射是否仍存活
      const ok = await fetch(`http://127.0.0.1:${existing.localPort}/json/version`, {
        signal: AbortSignal.timeout(1200)
      })
        .then((r) => r.ok)
        .catch(() => false)
      if (ok) return existing.localPort
      forwards.delete(key)
    }
    const portText = await runAdbText(
      adb,
      ['-s', serial, 'forward', 'tcp:0', 'localabstract:' + socket],
      6000
    )
    const localPort = Number(portText)
    if (!Number.isInteger(localPort) || localPort < 1024) {
      throw problem('ADB_FAILED', '无法建立手机 DevTools 转发端口。')
    }
    forwards.set(key, { serial, socket, localPort })
    return localPort
  }

  const clearForwards = async (serial?: string) => {
    const adb = await options.getAdb().catch(() => null)
    for (const [key, item] of [...forwards.entries()]) {
      if (serial && item.serial !== serial) continue
      forwards.delete(key)
      if (adb) {
        await runAdbText(
          adb,
          ['-s', item.serial, 'forward', '--remove', 'tcp:' + item.localPort],
          3000
        ).catch(() => undefined)
      }
    }
  }

  const sendCdp = <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeout = 10_000
  ) =>
    new Promise<T>((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return reject(problem('NOT_ATTACHED', '尚未连接到手机网页调试会话。'))
      }
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(problem('CDP_TIMEOUT', '手机调试响应超时：' + method))
      }, timeout)
      pending.set(id, { resolve: resolve as (v: Record<string, unknown>) => void, reject, timer })
      ws.send(JSON.stringify({ id, method, params }))
    })

  const useShell = (adb: string, serial: string, role: 'touch' | 'screen' | 'front') => {
    const key = role + '::' + serial
    const shell = shells.get(key) ?? createPhoneShell({ adb, serial })
    shells.set(key, shell)
    return shell
  }

  const closeShells = async (serial?: string) => {
    const closing: Promise<void>[] = []
    for (const [key, shell] of [...shells]) {
      if (serial && !key.endsWith('::' + serial)) continue
      shells.delete(key)
      closing.push(shell.close())
    }
    await Promise.all(closing)
  }

  const stopMirror = () => {
    mirrorToken++
    screen?.close()
    screen = undefined
  }

  const stopCdp = () => {
    mocks.close()
    recorder?.dispose()
    recorder = undefined
    trace?.close()
    trace = undefined
    isLive = false
    groups = []
    lost = []
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(problem('CLOSED', '手机调试会话已断开。'))
    }
    pending.clear()
    if (ws) {
      try {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id: ++seq, method: 'Page.stopScreencast', params: {} }))
        }
        ws.close()
      } catch {
        // ignore
      }
      ws = undefined
    }
  }

  /** 只断开网页，手机画面继续显示。 */
  const detachPage = () => {
    // 作废还没完成的网页接入，否则它稍后会重新接上。
    attachToken++
    stopCdp()
    current = { ...current, mode: 'off', socket: null, targetId: null, title: '', url: '' }
    emitState()
  }

  /** 只停止手机画面，已接入的网页不受影响。 */
  const stopScreen = () => {
    stopMirror()
    current = { ...current, isMirroring: false }
    emitState()
  }

  const detach = async () => {
    stopScreen()
    detachPage()
  }

  /**
   * 扫描手机上所有已开放 DevTools 的 Chrome / Edge / Debug WebView 标签页。
   * isWanted 用来跳过无关的浏览器，后台浏览器可能不响应，逐个等待会很慢。
   */
  const listTargets = async (
    serial: string,
    isWanted?: (socket: string) => Promise<boolean>
  ): Promise<UsbInspectTarget[]> => {
    const adb = await options.getAdb()
    const unix = await runAdbText(adb, ['-s', serial, 'shell', 'cat /proc/net/unix'], 6000).catch(() => '')
    const sockets: string[] = []
    for (const socket of parseDevToolsSockets(unix))
      if (!isWanted || (await isWanted(socket))) sockets.push(socket)
    return readTargets(adb, serial, sockets)
  }

  const readTargets = async (adb: string, serial: string, sockets: string[]) => {
    const results: UsbInspectTarget[] = []
    for (const socket of sockets) {
      try {
        const port = await ensureForward(adb, serial, socket)
        const [versionRes, listRes] = await Promise.all([
          fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2500) })
            .then((r) => (r.ok ? r.json() : {}))
            .catch(() => ({})),
          fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) })
            .then((r) => (r.ok ? r.json() : []))
            .catch(() => [])
        ])
        const browser =
          typeof (versionRes as { Browser?: string }).Browser === 'string'
            ? (versionRes as { Browser: string }).Browser
            : socket.startsWith('chrome')
              ? 'Chrome'
              : 'WebView'
        const items = Array.isArray(listRes) ? listRes : []
        for (const item of items) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          if (rec.type !== 'page' || typeof rec.webSocketDebuggerUrl !== 'string') continue
          let wsUrl = rec.webSocketDebuggerUrl
          try {
            const parsed = new URL(wsUrl)
            parsed.hostname = '127.0.0.1'
            parsed.port = String(port)
            wsUrl = parsed.href
          } catch {
            // 保留原始地址
          }
          results.push({
            id: String(rec.id ?? ''),
            socket,
            browser,
            title: String(rec.title ?? '') || String(rec.url ?? '未命名页面'),
            url: String(rec.url ?? ''),
            wsUrl,
            view: parseView(rec.description)
          })
        }
      } catch {
        // 忽略单个失效的调试套接字
      }
    }
    return results
  }

  /** 调试通道所属的 App。通道名里带进程号，查过一次就不会变。 */
  const socketApps = new Map<string, string>()

  /** 手机前台的 App 和它正在显示的网页，在桌面时返回空。 */
  const readFront = async (serial: string): Promise<PhoneFront | undefined> => {
    const adb = await options.getAdb()
    const text = await useShell(adb, serial, 'front').run(
      "dumpsys activity activities | grep -E 'ResumedActivity'; grep -a devtools_remote /proc/net/unix"
    )
    const app = parseFrontApp(text)
    if (!app) return

    const sockets: string[] = []
    for (const socket of parseDevToolsSockets(text)) {
      const key = serial + '::' + socket
      const owner =
        socketApps.get(key) ?? (await getSocketPackage((args) => runAdbText(adb, args, 3000), serial, socket))
      if (owner) socketApps.set(key, owner)
      if (owner === app.id) sockets.push(socket)
    }

    const pages = await readTargets(adb, serial, sockets)
    // 已接入的网页还在显示时，不用再逐个询问其他标签页。
    const attached = pages.find((item) => item.socket === current.socket && item.id === current.targetId)
    const isSame = attached && (attached.view?.visible ?? (await isPageVisible(attached.wsUrl)))
    if (!isSame)
      await Promise.all(
        pages.map(async (item) => {
          item.view ??= { visible: await isPageVisible(item.wsUrl) }
        })
      )
    const page = isSame ? attached : pickVisible(pages)
    return {
      app: app.id,
      name: app.name,
      canDebug: sockets.length > 0,
      socket: page?.socket,
      targetId: page?.id
    }
  }

  /** 接入手机 Chrome / WebView 页面：同步控制台打印与明文网络请求，不影响手机画面。 */
  const attachPage = async (input: {
    serial: string
    socket: string
    targetId: string
    captureNetwork?: boolean
  }) => {
    const token = ++attachToken
    stopCdp()
    if (current.isMirroring && current.serial !== input.serial) stopScreen()
    const adb = await options.getAdb()
    const targets = await listTargets(
      input.serial,
      input.socket ? async (socket) => socket === input.socket : undefined
    )
    if (token !== attachToken) return { state: { ...current }, logs: [...logs] }
    const chosen =
      targets.find((item) => item.socket === input.socket && item.id === input.targetId) ??
      targets.find((item) => item.id === input.targetId)
    if (!chosen) {
      throw problem('NO_TARGET', '找不到对应的手机网页标签页，请点击刷新标签列表重试。')
    }
    const socket = new WebSocket(chosen.wsUrl)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          socket.close()
        } catch {
          // ignore
        }
        reject(problem('CDP_TIMEOUT', '连接手机网页调试通道超时。'))
      }, 8000)
      socket.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(problem('CDP_ERROR', '无法连接手机网页调试通道。'))
      }
    })
    socket.onerror = () => undefined
    if (token !== attachToken) {
      socket.close()
      return { state: { ...current }, logs: [...logs] }
    }
    ws = socket
    pageUrl = chosen.wsUrl
    session++
    const captureNetwork = input.captureNetwork ?? current.captureNetwork
    area = undefined
    current = {
      ...current,
      mode: 'cdp',
      serial: input.serial,
      socket: chosen.socket,
      targetId: chosen.id,
      title: chosen.title,
      url: chosen.url,
      captureNetwork
    }

    // 复用托管浏览器的网络记录器，让手机 Chrome 的明文请求直接汇入「网络抓取」
    const sendRecorder = (method: string, params?: Record<string, unknown>) => sendCdp(method, params)
    recorder = createRecorder(options.capture, sendRecorder, notes, 'usb')
    trace = options.traces.open({
      source: 'phone',
      send: (method, params) =>
        ws === socket
          ? sendCdp(method, params, 8000)
          : Promise.reject(problem('CLOSED', '手机调试会话已断开。')),
      getInfo: () => ({ url: current.url, title: current.title }),
      isActive: () => true
    })
    const port = trace
    const interceptor = mocks.open({
      serial: input.serial,
      send: (method, params) =>
        ws === socket ? sendCdp(method, params) : Promise.reject(problem('CLOSED', '手机调试会话已断开。')),
      note: (networkId, text) => recorder?.note(networkId, text)
    })

    socket.onmessage = (event) => {
      let msg: {
        id?: number
        method?: string
        params?: Record<string, unknown>
        result?: Record<string, unknown>
        error?: { message?: string }
      }
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (typeof msg.id === 'number') {
        const waiter = pending.get(msg.id)
        if (!waiter) return
        pending.delete(msg.id)
        clearTimeout(waiter.timer)
        if (msg.error) waiter.reject(problem('CDP_ERROR', String(msg.error.message ?? 'CDP 错误')))
        else waiter.resolve(msg.result ?? {})
        return
      }
      const method = msg.method
      const params = msg.params ?? {}
      if (!method) return
      port.handle(method, params)
      if (method === 'Page.screencastFrame') {
        const { offsetTop, deviceWidth, deviceHeight } = (params.metadata ?? {}) as Partial<FrameMeta>
        onFrame?.({
          offsetTop: offsetTop ?? 0,
          deviceWidth: deviceWidth ?? 0,
          deviceHeight: deviceHeight ?? 0
        })
        return
      }
      if (method === 'Runtime.consoleAPICalled') {
        handleConsole(params)
        return
      }
      if (method === 'Runtime.executionContextsCleared') {
        groups = []
        return
      }
      if (method === 'Runtime.inspectRequested') {
        const { hints, object } = params as { hints?: { copyToClipboard?: boolean }; object?: RemoteObj }
        if (hints?.copyToClipboard && object)
          void readCopy(sendCdp, object)
            .then((text) => options.onEvent({ type: 'copy', text }))
            .catch(() => undefined)
        return
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = (params.exceptionDetails ?? {}) as {
          text?: string
          url?: string
          lineNumber?: number
          exception?: RemoteObj
        }
        const entry = {
          level: 'error' as const,
          source: 'exception',
          url: details.url ? details.url.split('?')[0] + ':' + ((details.lineNumber ?? 0) + 1) : undefined
        }
        if (details.exception) pushArgs(entry, [details.exception], params.timestamp)
        else {
          const text = details.text ?? '未捕获异常'
          pushLog({ ...entry, text }, { time: params.timestamp, text })
        }
        return
      }
      if (method === 'Log.entryAdded') {
        const entry = (params.entry ?? {}) as {
          level?: string
          text?: string
          source?: string
          url?: string
          timestamp?: number
        }
        pushLog(
          {
            level: mapLevel(String(entry.level ?? 'info')),
            source: String(entry.source ?? 'browser'),
            text: String(entry.text ?? ''),
            url: entry.url ? entry.url.split('?')[0] : undefined
          },
          { time: entry.timestamp, text: String(entry.text ?? '') }
        )
        return
      }
      if (method === 'Page.frameNavigated') {
        const frame = (params.frame ?? {}) as { parentId?: string; url?: string }
        if (!frame.parentId && frame.url) {
          current.url = frame.url
          emitState()
        }
        return
      }
      if (method === 'Fetch.requestPaused') {
        void interceptor.handle(params as unknown as Paused)
        return
      }
      if (method.startsWith('Network.') && current.captureNetwork) {
        recorder?.handle(method, params)
      }
    }

    socket.onclose = () => {
      if (ws === socket) {
        stopCdp()
        if (current.mode === 'cdp') {
          current = { ...current, mode: 'off', socket: null, targetId: null }
          emitState()
        }
      }
    }

    try {
      await Promise.all([
        sendCdp('Runtime.enable'),
        sendCdp('Log.enable').catch(() => undefined),
        sendCdp('Page.enable'),
        port.ready,
        captureNetwork ? sendCdp('Network.enable').catch(() => undefined) : Promise.resolve(),
        interceptor.start().catch(() => undefined)
      ])
      if (token !== attachToken) return { state: { ...current }, logs: [...logs] }
      isLive = true
      if (lost.length) void findPlaces()
      await sendCdp('Page.bringToFront').catch(() => undefined)

      // 读取一次最新标题与网址
      const info = await sendCdp<{ result?: { value?: { title?: string; url?: string } } }>(
        'Runtime.evaluate',
        {
          expression: '({ title: document.title, url: location.href })',
          returnByValue: true
        }
      ).catch(() => undefined)
      if (token !== attachToken) return { state: { ...current }, logs: [...logs] }
      if (info?.result?.value) {
        current.title = info.result.value.title || current.title
        current.url = info.result.value.url || current.url
      }
      await port.join()
      emitState()
      void runAdbText(adb, ['-s', input.serial, 'get-state'], 2000).catch(() => undefined)
    } catch {
      if (token !== attachToken) return { state: { ...current }, logs: [...logs] }
    }
    return { state: { ...current }, logs: [...logs] }
  }

  /** 开始显示手机画面。已接入同一台手机的网页时继续保持。 */
  const startScreenMirror = async (serial: string) => {
    if (screen && current.isMirroring && current.serial === serial) {
      screen.restart()
      return { state: { ...current }, logs: [...logs] }
    }
    stopMirror()
    if (current.mode === 'cdp' && current.serial !== serial) detachPage()
    const token = mirrorToken
    const adb = await options.getAdb()
    if (token !== mirrorToken) return { state: { ...current }, logs: [...logs] }
    current = { ...current, isMirroring: true, serial }
    const next = createPhoneScreen({
      adb,
      serial,
      shell: useShell(adb, serial, 'screen'),
      capture: async () =>
        pickPng(await runAdbBuffer(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], 8000)),
      onSize: (size) => {
        current = { ...current, ...size }
        emitState()
      },
      onVideo: (frame) => options.onEvent({ type: 'video', ...frame }),
      onImage: (png) =>
        options.onEvent({
          type: 'frame',
          data: 'data:image/png;base64,' + png.toString('base64'),
          width: current.width,
          height: current.height
        }),
      onError: (message) => {
        stopScreen()
        options.onEvent({ type: 'error', message })
      }
    })
    screen = next
    try {
      await next.start()
    } catch (error) {
      if (screen === next) stopScreen()
      throw error
    }
    return { state: { ...current }, logs: [...logs] }
  }

  /** 由手机浏览器在新标签页打开网址。adb shell 会在手机端再次解析参数，网址必须整体加引号。 */
  const openUrl = async (serial: string, url: string, browser?: string) => {
    const adb = await options.getAdb()
    const quoted = quoteShell(url)
    const view = ['-a', 'android.intent.action.VIEW', '-d', quoted]
    const start = ['-s', serial, 'shell', 'am', 'start']
    if (browser) {
      await runAdbText(adb, [...start, ...view, '-p', browser], 6000)
      return
    }
    await runAdbText(
      adb,
      [...start, '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', ...view],
      6000
    ).catch(() => runAdbText(adb, [...start, ...view], 6000))
  }

  /**
   * 用指定的浏览器打开网址并接入调试。已经在调试这个浏览器时直接在当前网页跳转。
   * 有些浏览器不开放网页调试，页面照常打开，返回 false。
   */
  const openIn = async (serial: string, rawUrl: string, browser: string) => {
    const url = completeUrl(rawUrl.trim())
    const adb = await options.getAdb()
    const packages = new Map<string, Promise<string>>()
    const getPackage = (socket: string) => {
      const known =
        packages.get(socket) ?? getSocketPackage((args) => runAdbText(adb, args, 3000), serial, socket)
      packages.set(socket, known)
      return known
    }
    const isOwn = async (socket: string) => (await getPackage(socket)) === browser
    const listOwn = () => listTargets(serial, isOwn)
    if (current.mode === 'cdp' && current.socket && (await isOwn(current.socket))) {
      await navigate(serial, url)
      return true
    }
    const before = new Map((await listOwn()).map((item) => [item.id, item.url]))
    await openUrl(serial, url, browser)
    const host = URL.parse(url)?.host
    const deadline = Date.now() + openWaitMs
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      // 浏览器可能新开标签页，也可能在原来的标签页里跳转。
      const found = (await listOwn()).find(
        (item) => before.get(item.id) !== item.url && URL.parse(item.url)?.host === host
      )
      if (!found) continue
      await attachPage({
        serial,
        socket: found.socket,
        targetId: found.id,
        captureNetwork: current.captureNetwork
      })
      return true
    }
    return false
  }

  /** 在当前网页跳转，未接入网页时打开手机 Chrome。 */
  const navigate = async (serial: string, rawUrl: string) => {
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    const targetUrl = completeUrl(trimmed)
    if (current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN) {
      await sendCdp('Page.navigate', { url: targetUrl })
      current.url = targetUrl
      emitState()
      return
    }
    await openUrl(serial, targetUrl)
  }

  const reload = async () => {
    if (current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN) {
      await sendCdp('Page.reload')
    }
  }

  /** 在手机当前已接入的网页中执行 JS 表达式并把结果写入控制台日志。 */
  const evalCode = async (expression: string) => {
    const code = expression.trim()
    if (!code) return
    if (current.mode !== 'cdp' || ws?.readyState !== WebSocket.OPEN) {
      throw problem('NOT_ATTACHED', '请先选中一个手机 Chrome / WebView 网页标签页再执行 JS。')
    }
    pushLog({ level: 'command', source: 'eval', text: code })
    const reply = await runCode(sendCdp, code)
    if (reply.exceptionDetails) {
      const error = reply.exceptionDetails.exception
        ? describeArgs([reply.exceptionDetails.exception])
        : { text: reply.exceptionDetails.text ?? '执行出错' }
      pushLog({ level: 'error', source: 'eval', ...error })
      return { error: error.text }
    }
    const result = reply.result ? describeArgs([reply.result]) : { text: 'undefined' }
    pushLog({ level: 'result', source: 'eval', ...result })
    return { value: result.text }
  }

  type View = { pageX: number; pageY: number; offsetX: number; offsetY: number; scale: number }

  type FrameMeta = { offsetTop: number; deviceWidth: number; deviceHeight: number }
  let onFrame: ((meta: FrameMeta) => void) | undefined
  let area: { at: number; value: Promise<PageArea> } | undefined

  /** 浏览器会在录屏的首帧里报告顶部工具栏占了多高，滚动后工具栏收起时会变成 0。 */
  const readFrameMeta = async () => {
    try {
      return await new Promise<FrameMeta>((resolve, reject) => {
        const timer = setTimeout(() => reject(problem('CDP_TIMEOUT', '没有读到网页的位置。')), 1500)
        onFrame = (meta) => {
          clearTimeout(timer)
          resolve(meta)
        }
        sendCdp('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 64, maxHeight: 64 }).catch(
          reject
        )
      })
    } finally {
      onFrame = undefined
      void sendCdp('Page.stopScreencast').catch(() => undefined)
    }
  }

  /** App 会报告网页的准确位置。浏览器不报告，用状态栏和工具栏的高度推算。 */
  const loadArea = async (): Promise<PageArea> => {
    const { serial, socket, targetId, width } = current
    if (!serial || !socket) throw problem('NOT_ATTACHED', '尚未接入手机网页。')
    const adb = await options.getAdb()
    const [targets, ratio] = await Promise.all([
      readTargets(adb, serial, [socket]),
      sendCdp<{ result: { value: number } }>('Runtime.evaluate', { expression: 'devicePixelRatio' })
    ])
    const scale = ratio.result.value
    const view = targets.find((item) => item.id === targetId)?.view
    if (view?.width && view.height)
      return { x: view.screenX ?? 0, y: view.screenY ?? 0, width: view.width, height: view.height, scale }
    const [meta, text] = await Promise.all([
      readFrameMeta(),
      useShell(adb, serial, 'front').run('dumpsys window displays | grep type=statusBars')
    ])
    return {
      x: 0,
      y: parseStatusBar(text, width) + meta.offsetTop * scale,
      width: meta.deviceWidth * scale,
      height: meta.deviceHeight * scale,
      scale
    }
  }

  /** 工具栏收起、键盘弹出都会改变网页的位置，只短暂缓存。 */
  const readArea = () => {
    if (!area || Date.now() - area.at > 1000) area = { at: Date.now(), value: loadArea() }
    return area.value
  }

  /** 屏幕坐标换算成网页坐标，不在网页范围内时返回空。 */
  const toPage = async (x: number, y: number) => {
    const place = await readArea()
    const isInside = x >= place.x && x < place.x + place.width && y >= place.y && y < place.y + place.height
    return isInside ? { x: (x - place.x) / place.scale, y: (y - place.y) / place.scale, place } : undefined
  }

  /** 手机画面某个位置上的节点。网页坐标不含页面滚动和双指缩放，要再换算一次。 */
  const findNode = async (screenX: number, screenY: number) => {
    const point = await toPage(screenX, screenY)
    if (!point) throw problem('OUTSIDE_PAGE', '这里不是网页内容，请在网页范围内选择。')
    const { cssVisualViewport: view } = await sendCdp<{ cssVisualViewport: View }>('Page.getLayoutMetrics')
    const { backendNodeId: id } = await sendCdp<{ backendNodeId: number }>('DOM.getNodeForLocation', {
      x: Math.floor(view.pageX + point.x / view.scale),
      y: Math.floor(view.pageY + point.y / view.scale)
    })
    return { id, view, place: point.place }
  }

  /** 节点的名称和在画面上的位置，没有显示区域的节点返回空。 */
  const describeNode = async (x: number, y: number): Promise<PhoneNode | undefined> => {
    if (!isAttached()) return
    const { id: backendNodeId, view, place: page } = await findNode(x, y)
    const [box, info] = await Promise.all([
      sendCdp<{
        model: Record<'margin' | 'border' | 'padding' | 'content', number[]> & {
          width: number
          height: number
        }
      }>('DOM.getBoxModel', { backendNodeId }),
      sendCdp<{ node: { localName: string; nodeName: string; attributes?: string[] } }>('DOM.describeNode', {
        backendNodeId
      })
    ])
    const { model } = box
    const { localName, nodeName, attributes = [] } = info.node
    const read = (key: string) => {
      const index = attributes.findIndex((item, at) => at % 2 === 0 && item === key)
      return index < 0 ? '' : attributes[index + 1].trim()
    }
    const id = read('id')
    const classes = read('class').split(/\s+/).filter(Boolean)
    const place = (quad: number[]) =>
      quad.map((value, index) =>
        index % 2
          ? page.y + (value - view.offsetY) * view.scale * page.scale
          : page.x + (value - view.offsetX) * view.scale * page.scale
      )
    return {
      name: (localName || nodeName) + (id && '#' + id) + classes.map((item) => '.' + item).join(''),
      width: model.width,
      height: model.height,
      margin: place(model.margin),
      border: place(model.border),
      padding: place(model.padding),
      content: place(model.content)
    }
  }

  const isAttached = () => current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN

  /** 只接受本次接入产生的对象编号。 */
  const openObject = async <T>(id: string, read: (objectId: string) => Promise<T>) => {
    const split = id.indexOf(':')
    const isLive = Number(id.slice(0, split)) === session && ws?.readyState === WebSocket.OPEN
    const gone = problem('OBJECT_GONE', '网页已刷新或断开，这个对象不能再展开。')
    if (!isLive) throw gone
    return read(id.slice(split + 1)).catch((error: unknown) => {
      if (error instanceof Error && /context|object with given id|navigated|closed/i.test(error.message))
        throw gone
      throw error
    })
  }

  /** 不允许电脑操作屏幕的手机 */
  const deniedInputs = new Set<string>()

  /** 手机不允许操作屏幕时，改由网页调试通道操作，只对网页有效。 */
  const touchPage = async (
    kind: 'down' | 'move' | 'up' | 'cancel' | 'back' | 'home',
    x: number,
    y: number
  ) => {
    if (!isAttached() || kind === 'home') return false
    if (kind === 'back') {
      await sendCdp('Runtime.evaluate', { expression: 'history.back()' }).catch(() => undefined)
      return true
    }
    const point = await toPage(x, y).catch(() => undefined)
    if (!point && kind === 'down') return false
    const types = { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased', cancel: 'mouseReleased' }
    if (point)
      await sendCdp('Input.emulateTouchFromMouseEvent', {
        type: types[kind],
        button: 'left',
        ...(kind !== 'move' && { clickCount: 1 }),
        x: Math.round(point.x),
        y: Math.round(point.y)
      })
    return true
  }

  /** 把电脑预览区上的手指按下、移动、抬起和按键实时转发到手机，坐标是屏幕像素。 */
  const sendInput = async (input: {
    serial: string
    kind: 'down' | 'move' | 'up' | 'cancel' | 'back' | 'home'
    x?: number
    y?: number
  }) => {
    const { serial, kind } = input
    const x = Math.round(input.x ?? 0)
    const y = Math.round(input.y ?? 0)
    const command =
      kind === 'back'
        ? 'input keyevent 4'
        : kind === 'home'
          ? 'input keyevent 3'
          : `input motionevent ${kind.toUpperCase()} ${x} ${y}`
    await pushInput({
      merge: kind === 'move',
      run: async () => {
        if (deniedInputs.has(serial) && (await touchPage(kind, x, y))) return
        // 查找 adb 要几十毫秒，通道已建立时直接使用，否则拖动会跟不上手。
        const shell = shells.get('touch::' + serial) ?? useShell(await options.getAdb(), serial, 'touch')
        const reply = await shell.run(command)
        if (!/SecurityException|INJECT_EVENTS/.test(reply)) {
          deniedInputs.delete(serial)
          return
        }
        deniedInputs.add(serial)
        if (await touchPage(kind, x, y)) return
        throw problem(
          'INPUT_DENIED',
          '手机不允许电脑操作屏幕。请在开发者选项中打开「USB 调试（安全设置）」，再重新连接。'
        )
      }
    })
  }

  const clearConsole = () => {
    logs.length = 0
    // 同时清掉手机上保存的日志，否则重新接入后会再次出现。
    if (current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN) {
      void sendCdp('Runtime.discardConsoleEntries').catch(() => undefined)
      void sendCdp('Log.clear').catch(() => undefined)
    }
    options.onEvent({ type: 'consoleClear' })
  }

  const setCaptureNetwork = async (enabled: boolean) => {
    current.captureNetwork = enabled
    if (current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN) {
      await sendCdp(enabled ? 'Network.enable' : 'Network.disable').catch(() => undefined)
    }
    emitState()
  }

  const dispose = async () => {
    await detach()
    mocks.dispose()
    await Promise.all([clearForwards(), closeShells()])
  }

  /** 断开指定手机的网页调试并移除端口转发，不影响画面、代理和其他手机。 */
  const release = async (serial: string) => {
    if (current.serial === serial && current.mode === 'cdp') detachPage()
    await clearForwards(serial)
    if (current.serial !== serial || !current.isMirroring) await closeShells(serial)
  }

  return {
    send: sendCdp,
    mocks,
    openUrl,
    release,
    clearForwards,
    /** 是否还有退出前必须清理的端口映射或手机命令通道 */
    get isActive() {
      return forwards.size > 0 || shells.size > 0
    },
    listTargets: (serial: string) => listTargets(serial),
    readFront,
    attachPage,
    startScreenMirror,
    stopScreen,
    detach,
    navigate,
    openIn,
    reload,
    evalCode,
    readProps: (id: string, range?: ConsoleValue['range']) =>
      openObject(id, (objectId) => readProps(sendCdp, session, { objectId, range })),
    readGetter: (id: string, getter: string) =>
      openObject(id, (objectId) => readGetter(sendCdp, session, objectId, getter)),
    sendInput,
    findNode,
    describeNode,
    clearConsole,
    setCaptureNetwork,
    dispose,
    get state() {
      return { ...current }
    },
    get pageUrl() {
      return isAttached() ? pageUrl : ''
    },
    get logs() {
      return [...logs]
    }
  }
}

export type UsbInspector = ReturnType<typeof createUsbInspector>
export type { UsbInspectTarget, UsbConsoleEntry, UsbInspectState, UsbInspectEvent }
export { createUsbInspector, parseDevToolsSockets, parseStatusBar, pickPng }
