/** Android USB 真机实时预览（CDP Screencast / 整机视频）与实时控制台打印、JS 执行、触控反控服务。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { problem } from '@/main/lib/result'
import type { Capture } from '@/main/module/capture'
import { createRecorder } from '@/main/module/managed/network'
import type { Paused } from '@/main/module/managed/mock'
import type { TracePort, TraceService } from '@/main/module/trace'
import type { ConsoleValue } from '@/module/debug'
import {
  joinParts,
  needsPreview,
  readGetter,
  readPreview,
  readProps,
  toParts,
  type RemoteObj
} from './console'
import { createPhoneMocks } from './mock'
import { createPhoneScreen, type PhoneScreen } from './screen'
import { createInputQueue, createPhoneShell, quoteShell, type PhoneShell } from './shell'

const execFileAsync = promisify(execFile)

type UsbInspectTarget = {
  id: string
  socket: string
  browser: string
  title: string
  url: string
  wsUrl: string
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
  /** 产生这条日志的手机 */
  serial?: string
}

type UsbInspectState = {
  mode: 'off' | 'cdp' | 'screen'
  serial: string | null
  socket: string | null
  targetId: string | null
  title: string
  url: string
  captureNetwork: boolean
  width: number
  height: number
}

type UsbInspectEvent =
  | { type: 'state'; state: UsbInspectState }
  | { type: 'frame'; mode: 'cdp' | 'screen'; data: string; width: number; height: number }
  /** 整机画面的一帧 H.264 数据，start 表示换了新的视频流 */
  | { type: 'video'; start: boolean; key: boolean; codec?: string; data: Uint8Array }
  | { type: 'console'; entry: UsbConsoleEntry }
  | { type: 'consoleClear' }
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

const createUsbInspector = (options: {
  getAdb: () => Promise<string>
  capture: Capture
  traces: TraceService
  onEvent: (event: UsbInspectEvent) => void
}) => {
  const forwards = new Map<string, { serial: string; socket: string; localPort: number }>()
  let ws: WebSocket | undefined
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
    entry: Pick<UsbConsoleEntry, 'level' | 'source' | 'url'>,
    args: RemoteObj[],
    time?: unknown
  ) => {
    const text = args
      .map((item) => String(item.value ?? item.unserializableValue ?? item.description))
      .join(' ')
    const pushed = pushLog({ ...entry, ...describeArgs(args) }, { time, text })
    if (!args.some(needsPreview)) return
    const from = session
    void Promise.all(args.map((item) => (needsPreview(item) ? readPreview(sendCdp, item) : item))).then(
      (items) => {
        const index = logs.indexOf(pushed)
        if (index < 0 || from !== session) return
        const next = { ...pushed, ...describeArgs(items) }
        const known = origins.get(pushed)
        if (known) origins.set(next, known)
        logs[index] = next
        options.onEvent({ type: 'console', entry: next })
      }
    )
  }

  const describeArgs = (args: RemoteObj[]) => {
    const parts = toParts(args, session)
    return { text: joinParts(parts), ...(parts.some((part) => part.id) && { parts }) }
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

  const useShell = (adb: string, serial: string, role: 'touch' | 'screen') => {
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

  const detach = async () => {
    // 作废还没完成的网页接入，否则它稍后会把画面切回网页。
    attachToken++
    stopMirror()
    stopCdp()
    current = {
      ...current,
      mode: 'off',
      socket: null,
      targetId: null,
      title: '',
      url: ''
    }
    emitState()
  }

  /** 扫描手机上所有已开放 DevTools 的 Chrome / Edge / Debug WebView 标签页。 */
  const listTargets = async (serial: string): Promise<UsbInspectTarget[]> => {
    const adb = await options.getAdb()
    const unix = await runAdbText(adb, ['-s', serial, 'shell', 'cat /proc/net/unix'], 6000).catch(() => '')
    const sockets = parseDevToolsSockets(unix)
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
            wsUrl
          })
        }
      } catch {
        // 忽略单个失效的调试套接字
      }
    }
    return results
  }

  /** 接入手机 Chrome / WebView 页面：同步实时 Screencast 画面、控制台打印与明文网络请求。 */
  const attachPage = async (input: {
    serial: string
    socket: string
    targetId: string
    captureNetwork?: boolean
  }) => {
    const token = ++attachToken
    stopMirror()
    stopCdp()
    const adb = await options.getAdb()
    const targets = await listTargets(input.serial)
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
    session++
    const captureNetwork = input.captureNetwork ?? current.captureNetwork
    current = {
      mode: 'cdp',
      serial: input.serial,
      socket: chosen.socket,
      targetId: chosen.id,
      title: chosen.title,
      url: chosen.url,
      captureNetwork,
      width: 390,
      height: 844
    }

    // 复用托管浏览器的网络记录器，让手机 Chrome 的明文请求直接汇入「网络请求」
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

    const pushSnapshotFrame = async () => {
      if (current.mode !== 'cdp' || ws?.readyState !== WebSocket.OPEN) return
      try {
        const [metrics, shot] = await Promise.all([
          sendCdp<{ cssLayoutViewport?: { clientWidth?: number; clientHeight?: number } }>(
            'Page.getLayoutMetrics',
            {},
            4000
          ).catch(() => undefined),
          sendCdp<{ data?: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, 5000)
        ])
        if (metrics?.cssLayoutViewport?.clientWidth && metrics.cssLayoutViewport.clientHeight) {
          current.width = Math.round(metrics.cssLayoutViewport.clientWidth)
          current.height = Math.round(metrics.cssLayoutViewport.clientHeight)
        }
        if (shot?.data) {
          options.onEvent({
            type: 'frame',
            mode: 'cdp',
            data: 'data:image/jpeg;base64,' + shot.data,
            width: current.width,
            height: current.height
          })
        }
      } catch {
        // 忽略瞬时截帧失败，交由 Screencast 持续推送
      }
    }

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
        const sessionId = Number(params.sessionId)
        const meta = (params.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number }
        if (meta.deviceWidth && meta.deviceHeight) {
          current.width = Math.round(meta.deviceWidth)
          current.height = Math.round(meta.deviceHeight)
        }
        if (Number.isFinite(sessionId)) {
          void sendCdp('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
        }
        if (typeof params.data === 'string') {
          options.onEvent({
            type: 'frame',
            mode: 'cdp',
            data: 'data:image/jpeg;base64,' + params.data,
            width: current.width,
            height: current.height
          })
        }
        return
      }
      if (method === 'Runtime.consoleAPICalled') {
        const args = (params.args as RemoteObj[] | undefined) ?? []
        const frame = (
          params.stackTrace as { callFrames?: { url?: string; lineNumber?: number }[] } | undefined
        )?.callFrames?.[0]
        pushArgs(
          {
            level: mapLevel(String(params.type ?? 'log')),
            source: 'console',
            url: frame?.url ? frame.url.split('?')[0] + ':' + ((frame.lineNumber ?? 0) + 1) : undefined
          },
          args,
          params.timestamp
        )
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
      if (method === 'Page.loadEventFired') {
        void pushSnapshotFrame()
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
      await sendCdp('Page.bringToFront').catch(() => undefined)
      await sendCdp('Page.startScreencast', {
        format: 'jpeg',
        quality: 75,
        maxWidth: 480,
        maxHeight: 960,
        everyNthFrame: 1
      }).catch(() => undefined)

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
      // 静态页面可能不会立刻触发重绘，主动补推首帧画面
      await pushSnapshotFrame()
      void runAdbText(adb, ['-s', input.serial, 'get-state'], 2000).catch(() => undefined)
    } catch {
      if (token !== attachToken) return { state: { ...current }, logs: [...logs] }
    }
    return { state: { ...current }, logs: [...logs] }
  }

  /** 启动整机实时画面（用于手机不在 Chrome 中时预览并反控整个手机屏幕）。 */
  const startScreenMirror = async (serial: string) => {
    if (screen && current.mode === 'screen' && current.serial === serial) {
      screen.restart()
      return { state: { ...current }, logs: [...logs] }
    }
    attachToken++
    stopMirror()
    stopCdp()
    const token = mirrorToken
    const adb = await options.getAdb()
    if (token !== mirrorToken) return { state: { ...current }, logs: [...logs] }
    current = {
      ...current,
      mode: 'screen',
      serial,
      socket: null,
      targetId: null,
      title: '整机画面',
      url: ''
    }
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
          mode: 'screen',
          data: 'data:image/png;base64,' + png.toString('base64'),
          width: current.width,
          height: current.height
        }),
      onError: (message) => {
        stopMirror()
        current = { ...current, mode: 'off' }
        emitState()
        options.onEvent({ type: 'error', message })
      }
    })
    screen = next
    try {
      await next.start()
    } catch (error) {
      if (screen === next) {
        stopMirror()
        current = { ...current, mode: 'off' }
        emitState()
      }
      throw error
    }
    return { state: { ...current }, logs: [...logs] }
  }

  /** 由手机浏览器在新标签页打开网址。adb shell 会在手机端再次解析参数，网址必须整体加引号。 */
  const openUrl = async (serial: string, url: string) => {
    const adb = await options.getAdb()
    const quoted = quoteShell(url)
    const view = ['-a', 'android.intent.action.VIEW', '-d', quoted]
    const start = ['-s', serial, 'shell', 'am', 'start']
    await runAdbText(
      adb,
      [...start, '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', ...view],
      6000
    ).catch(() => runAdbText(adb, [...start, ...view], 6000))
  }

  /** 在手机 Chrome 中打开指定网址（如未连接则自动拉起 Chrome）。 */
  const navigate = async (serial: string, rawUrl: string) => {
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    const targetUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
      ? trimmed
      : (/^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(\/|$)/i.test(trimmed)
          ? 'http://'
          : 'https://') + trimmed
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
    const reply = await sendCdp<{
      result?: RemoteObj
      exceptionDetails?: { text?: string; exception?: RemoteObj }
    }>('Runtime.evaluate', {
      expression: code,
      awaitPromise: true,
      generatePreview: true,
      objectGroup: 'console',
      userGesture: true
    })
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

  /** 把电脑预览区上的手指按下、移动、抬起和滚轮实时转发到手机。 */
  const sendInput = async (input: {
    serial: string
    kind: 'down' | 'move' | 'up' | 'cancel' | 'wheel' | 'back' | 'home'
    x?: number
    y?: number
    deltaX?: number
    deltaY?: number
  }) => {
    const { kind } = input
    const x = Math.round(input.x ?? 0)
    const y = Math.round(input.y ?? 0)
    const merge = kind === 'move'
    if (current.mode === 'cdp' && ws?.readyState === WebSocket.OPEN && kind !== 'home') {
      if (kind === 'back') {
        await sendCdp('Runtime.evaluate', { expression: 'history.back()' }).catch(() => undefined)
        return
      }
      const mouse =
        kind === 'wheel'
          ? {
              type: 'mouseWheel',
              button: 'none',
              deltaX: Math.round(input.deltaX ?? 0),
              deltaY: Math.round(input.deltaY ?? 0)
            }
          : kind === 'move'
            ? { type: 'mouseMoved', button: 'left' }
            : { type: kind === 'down' ? 'mousePressed' : 'mouseReleased', button: 'left', clickCount: 1 }
      await pushInput({
        merge,
        run: () => sendCdp('Input.emulateTouchFromMouseEvent', { ...mouse, x, y })
      })
      return
    }
    if (kind === 'wheel') return
    const command =
      kind === 'back'
        ? 'input keyevent 4'
        : kind === 'home'
          ? 'input keyevent 3'
          : `input motionevent ${kind.toUpperCase()} ${x} ${y}`
    await pushInput({
      merge,
      run: async () => {
        // 查找 adb 要几十毫秒，通道已建立时直接使用，否则拖动会跟不上手。
        const shell =
          shells.get('touch::' + input.serial) ?? useShell(await options.getAdb(), input.serial, 'touch')
        const reply = await shell.run(command)
        if (/SecurityException|INJECT_EVENTS/.test(reply))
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

  /** 断开指定手机的网页调试并移除端口转发，不影响代理和其他手机。 */
  const release = async (serial: string) => {
    if (current.serial === serial && current.mode === 'cdp') await detach()
    await clearForwards(serial)
    if (current.serial !== serial || current.mode === 'off') await closeShells(serial)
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
    listTargets,
    attachPage,
    startScreenMirror,
    detach,
    navigate,
    reload,
    evalCode,
    readProps: (id: string, range?: ConsoleValue['range']) =>
      openObject(id, (objectId) => readProps(sendCdp, session, { objectId, range })),
    readGetter: (id: string, getter: string) =>
      openObject(id, (objectId) => readGetter(sendCdp, session, objectId, getter)),
    sendInput,
    clearConsole,
    setCaptureNetwork,
    dispose,
    get state() {
      return { ...current }
    },
    get logs() {
      return [...logs]
    }
  }
}

export type UsbInspector = ReturnType<typeof createUsbInspector>
export type { UsbInspectTarget, UsbConsoleEntry, UsbInspectState, UsbInspectEvent }
export { createUsbInspector, parseDevToolsSockets, pickPng }
