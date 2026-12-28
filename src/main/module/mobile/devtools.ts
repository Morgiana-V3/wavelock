/** 把 Electron 自带的 Chrome 开发者工具接到手机网页，叠放在手机调试页的「控制台」标签上。 */
import { session, WebContentsView, type BrowserWindow, type Session } from 'electron'

type Bounds = { x: number; y: number; width: number; height: number }

/** 自带的代码字体在中文系统上会回退成宋体 */
const fontCss = `:root, body {
  --monospace-font-family: Consolas, 'Microsoft YaHei UI', monospace !important;
  --source-code-font-family: Consolas, 'Microsoft YaHei UI', monospace !important;
}`

/**
 * 从电脑点击手机画面时，手机 Chrome 不会按选择模式处理。
 * 这里记下开发者工具是否处于选择模式，并在选中后代替手机通知它。
 */
const pickScript = `(() => {
  const Native = window.WebSocket
  let socket
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args)
      socket = this
    }
    send(data) {
      if (typeof data === 'string' && data.includes('"Overlay.setInspectMode"')) {
        const { params, sessionId } = JSON.parse(data)
        if (!sessionId) window.wavelockPicking(params.mode === 'none' ? '' : 'on')
      }
      super.send(data)
    }
  }
  window.wavelockPick = (backendNodeId) =>
    socket?.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ method: 'Overlay.inspectNodeRequested', params: { backendNodeId } })
    }))
})()`

/** 「自动抓取」的脚本包了一层 console，忽略它才能显示真正打印日志的位置。 */
const skipKey = JSON.stringify('skip-stack-frames-pattern')
const skipValue = JSON.stringify(
  JSON.stringify([{ pattern: '/node_modules/|^node:' }, { pattern: 'wavelock-page\\.js$' }])
)

/** 开发者工具单独用一个会话，只能连接电脑本机的调试端口，不访问外部网络。 */
const openSession = async (): Promise<Session> => {
  const own = session.fromPartition('persist:phone-devtools')
  await own.setProxy({ mode: 'direct' })
  const isCopy = (permission: string) => permission === 'clipboard-sanitized-write'
  own.setPermissionRequestHandler((_wc, permission, reply) => reply(isCopy(permission)))
  own.setPermissionCheckHandler((_wc, permission) => isCopy(permission))
  own.webRequest.onBeforeRequest(({ url }, reply) =>
    reply({ cancel: /^(?:https?|wss?):/.test(url) && !url.startsWith('ws://127.0.0.1:') })
  )
  // 手机 Chrome 会拒绝带来源的调试连接。
  own.webRequest.onBeforeSendHeaders(({ requestHeaders }, reply) => {
    const { Origin: _origin, ...headers } = requestHeaders
    reply({ requestHeaders: headers })
  })
  return own
}

const createPhoneDevTools = (options: {
  getMainWindow: () => BrowserWindow | undefined
  /** 开始或结束等待用户点选元素 */
  onPicking: (isPicking: boolean) => void
}) => {
  let own: Promise<Session> | undefined
  let view: WebContentsView | undefined
  let opened = ''
  let isShown = false
  let isPicking = false

  const setPicking = (value: boolean) => {
    if (value === isPicking) return
    isPicking = value
    options.onPicking(value)
  }

  const close = () => {
    const old = view
    view = undefined
    opened = ''
    isShown = false
    setPicking(false)
    if (!old) return
    const host = options.getMainWindow()
    host?.contentView.removeChildView(old)
    if (!old.webContents.isDestroyed()) old.webContents.close({ waitForBeforeUnload: false })
  }

  const hide = () => {
    isShown = false
    view?.setVisible(false)
  }

  const load = async (target: WebContentsView, wsUrl: string, isDark: boolean) => {
    const page = target.webContents
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    page.on('will-navigate', (event) => event.preventDefault())
    page.on('dom-ready', () => void page.insertCSS(fontCss).catch(() => undefined))
    // 还没有页面时，调试命令会一直等待。
    await page.loadURL('about:blank')
    page.debugger.attach('1.3')
    page.debugger.on('message', (_event, method, params) => {
      if (method === 'Runtime.bindingCalled' && params.name === 'wavelockPicking' && target === view)
        setPicking(Boolean(params.payload))
    })
    await page.debugger.sendCommand('Runtime.enable')
    await page.debugger.sendCommand('Page.enable')
    await page.debugger.sendCommand('Runtime.addBinding', { name: 'wavelockPicking' })
    await page.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: pickScript })
    const url = 'devtools://devtools/bundled/devtools_app.html?ws=' + wsUrl.replace(/^ws:\/\//, '')
    await page.loadURL(url)
    const wanted = {
      language: JSON.stringify('zh'),
      'ui-theme': JSON.stringify(isDark ? 'dark' : 'default'),
      uiTheme: JSON.stringify(isDark ? 'dark' : 'default')
    }
    // 界面语言和主题在启动时读取，写入后要重新加载一次。以后打开时已经保存，不用再加载。
    const isChanged = await page.executeJavaScript(
      `Object.entries(${JSON.stringify(wanted)}).filter(([key, value]) =>
        localStorage.getItem(key) !== value && (localStorage.setItem(key, value), true)).length > 0 |
        (localStorage.getItem(${skipKey}) === null && (localStorage.setItem(${skipKey}, ${skipValue}), true))`
    )
    if (isChanged && !page.isDestroyed()) page.reload()
  }

  const show = async (input: { wsUrl: string; isDark: boolean; bounds: Bounds }) => {
    const { wsUrl, isDark, bounds } = input
    const host = options.getMainWindow()
    if (!host) return
    const key = wsUrl + '\n' + isDark
    if (opened !== key || view?.webContents.isDestroyed()) {
      close()
      opened = key
      const ready = await (own ??= openSession())
      // 等待期间可能已经断开，或换了网页。
      if (opened !== key || view || host.isDestroyed()) return
      const next = new WebContentsView({
        webPreferences: { session: ready, nodeIntegration: false, contextIsolation: true, sandbox: true }
      })
      next.setBackgroundColor(isDark ? '#1f1f1f' : '#ffffff')
      view = next
      host.contentView.addChildView(next)
      void load(next, wsUrl, isDark).catch(() => undefined)
    }
    isShown = true
    view?.setBounds(bounds)
    view?.setVisible(true)
  }

  /** 弹窗打开前的画面，弹窗显示期间代替开发者工具。 */
  const still = async () => {
    const image = isShown ? await view?.webContents.capturePage().catch(() => undefined) : undefined
    return image && !image.isEmpty() ? image.toDataURL() : undefined
  }

  /** 选中手机网页里的节点，并让开发者工具退出选择模式。 */
  const pick = async (node: number) => {
    await view?.webContents.executeJavaScript(`void window.wavelockPick?.(${Math.trunc(node)})`)
  }

  return { show, hide, close, still, pick }
}

export { createPhoneDevTools }
