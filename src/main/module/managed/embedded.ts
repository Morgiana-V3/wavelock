/** 基于 Electron WebContentsView 的内置调试浏览器：实现与外置 Chrome 一致的 CDP 接口，并支持零刷新嵌入与分离窗口。 */
import { randomUUID } from 'node:crypto'
import {
  BrowserWindow,
  Menu,
  WebContentsView,
  clipboard,
  session,
  type ContextMenuParams,
  type Input,
  type Session
} from 'electron'
import icon from '@/assets/image/logo--wave.png?asset'
import { runtime } from '@/config/runtime'
import { problem } from '@/main/lib/result'
import { isDevToolsKey } from '@/tool/shortcut'
import type { Cdp } from './cdp'
import { buildPageMenu } from './page-menu'

type Bounds = { x: number; y: number; width: number; height: number }
type Surface = 'embedded' | 'detached'

type EmbeddedTabInfo = {
  id: string
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  isDevToolsOpen: boolean
}

type EmbeddedTab = {
  id: string
  sessionId: string
  view: WebContentsView
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  isDevToolsOpen: boolean
  dispose: () => void
}

type EmbeddedLaunchOptions = {
  profile: string
  proxyPort?: number
  pacUrl?: string
  bypass: string[]
  width: number
  height: number
  startUrl?: string
  getMainWindow: () => BrowserWindow | undefined
  onRegisterWindow: (win: BrowserWindow) => () => void
  onStateChange: () => void
  onRequestMainTab?: () => void
}

const START_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>新标签页 · WAVELOCK</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    background: #f8fafc;
    color: #0f172a;
    cursor: default;
    user-select: none;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #111318; color: #e2e8f0; }
    .card { background: #181c24; border-color: #262c38; }
    .sub, .hint { color: #94a3b8; }
    .chip { background: #202632; border-color: #2e3646; color: #cbd5e1; }
  }
  .card {
    width: min(520px, 90vw);
    padding: 32px 28px;
    border-radius: 16px;
    border: 1px solid #e2e8f0;
    background: #ffffff;
    text-align: center;
  }
  h1 { font-size: 18px; font-weight: 650; letter-spacing: 0.2px; }
  .sub { margin-top: 8px; font-size: 13px; line-height: 1.6; color: #64748b; }
  .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 18px; }
  .chip {
    padding: 5px 11px;
    border-radius: 99px;
    border: 1px solid #e2e8f0;
    background: #f8fafc;
    color: #475569;
    font-size: 12px;
  }
  .hint { margin-top: 18px; font-size: 12px; color: #94a3b8; }
</style>
</head>
<body>
  <main class="card">
    <h1>WAVELOCK 调试浏览器</h1>
    <p class="sub">在上方地址栏输入本地地址或测试网址，请求会出现在「网络抓取」里。</p>
    <div class="chips">
      <span class="chip">自动使用当前规则</span>
      <span class="chip">可以分离成单独的窗口</span>
      <span class="chip">可以换成 Chrome / Edge</span>
    </div>
    <p class="hint">Ctrl+L 地址栏 · F5 刷新 · F12 开发者工具</p>
  </main>
</body>
</html>`

const START_PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(START_PAGE_HTML)

const partitionName = (profile: string) => 'persist:wavelock-managed-' + profile

const normalizeBounds = (bounds: Bounds): Bounds => ({
  x: Math.max(0, Math.round(bounds.x)),
  y: Math.max(0, Math.round(bounds.y)),
  width: Math.max(100, Math.round(bounds.width)),
  height: Math.max(100, Math.round(bounds.height))
})

const applySessionProxy = async (
  ses: Session,
  options: { proxyPort?: number; pacUrl?: string; bypass: string[] }
) => {
  if (!options.proxyPort) {
    await ses.setProxy({ mode: 'direct' })
    return
  }
  if (options.pacUrl) {
    await ses.setProxy({ mode: 'pac_script', pacScript: options.pacUrl })
    return
  }
  const bypass = options.bypass.includes('<local>') ? options.bypass : [...options.bypass, '<-loopback>']
  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: 'http=127.0.0.1:' + options.proxyPort + ';https=127.0.0.1:' + options.proxyPort,
    proxyBypassRules: bypass.join(';')
  })
}

const createEmbeddedBrowser = async (options: EmbeddedLaunchOptions) => {
  const ses = session.fromPartition(partitionName(options.profile))
  await applySessionProxy(ses, {
    proxyPort: options.proxyPort,
    pacUrl: options.pacUrl,
    bypass: options.bypass
  })

  const tabs = new Map<string, EmbeddedTab>()
  const bySession = new Map<string, EmbeddedTab>()
  const listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>()
  const closers = new Set<() => void>()

  let closed = false
  let activeId: string | undefined
  let docked = true
  let detachedWindow: BrowserWindow | undefined
  let unregisterDetached: (() => void) | undefined
  let embeddedVisible = false
  let embeddedBounds: Bounds = { x: 0, y: 0, width: options.width || 1280, height: options.height || 860 }
  let detachedVisible = false
  let detachedBounds: Bounds = {
    x: 0,
    y: 76,
    width: options.width || 1280,
    height: (options.height || 860) - 76
  }
  let mountedHost: BrowserWindow | undefined
  let mountedView: WebContentsView | undefined

  const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    if (closed) return
    for (const listener of listeners) {
      try {
        listener(method, params, sessionId)
      } catch (error) {
        console.warn('内置浏览器事件处理失败', error instanceof Error ? error.name : 'UNKNOWN')
      }
    }
  }

  const detachCurrentView = () => {
    if (mountedHost && !mountedHost.isDestroyed() && mountedView) {
      try {
        mountedHost.contentView.removeChildView(mountedView)
      } catch {
        // 宿主窗口可能已关闭
      }
    }
    mountedHost = undefined
    mountedView = undefined
  }

  const syncMount = () => {
    if (closed) return
    const tab = activeId ? tabs.get(activeId) : undefined
    const targetHost = docked ? options.getMainWindow() : detachedWindow
    const shouldShow = docked ? embeddedVisible : detachedVisible
    const targetBounds = docked ? embeddedBounds : detachedBounds

    if (!tab || !targetHost || targetHost.isDestroyed()) {
      detachCurrentView()
      return
    }

    if (mountedHost !== targetHost || mountedView !== tab.view) {
      detachCurrentView()
      targetHost.contentView.addChildView(tab.view)
      mountedHost = targetHost
      mountedView = tab.view
    }
    if (!shouldShow) {
      // 移出主窗口可视区域但不卸载宿主视图，既绝不遮挡弹窗/其他标签页，又保证 Agent 在后台点击与截图 100% 正常。
      tab.view.setBounds({
        x: -10000,
        y: -10000,
        width: targetBounds.width,
        height: targetBounds.height
      })
      tab.view.setVisible(true)
      return
    }
    tab.view.setBounds(targetBounds)
    tab.view.setVisible(true)
  }

  const syncTabMeta = (tab: EmbeddedTab, notifyCdp = true) => {
    if (tab.view.webContents.isDestroyed()) return
    const wc = tab.view.webContents
    const nextUrl = wc.getURL() || tab.url
    const nextTitle = wc.getTitle() || (nextUrl.startsWith('data:text/html') ? '新标签页' : nextUrl)
    const nextBack = wc.navigationHistory.canGoBack()
    const nextForward = wc.navigationHistory.canGoForward()
    const nextLoading = wc.isLoading()
    const nextDevTools = wc.isDevToolsOpened()
    const changed =
      tab.url !== nextUrl ||
      tab.title !== nextTitle ||
      tab.canGoBack !== nextBack ||
      tab.canGoForward !== nextForward ||
      tab.isLoading !== nextLoading ||
      tab.isDevToolsOpen !== nextDevTools
    tab.url = nextUrl
    tab.title = nextTitle
    tab.canGoBack = nextBack
    tab.canGoForward = nextForward
    tab.isLoading = nextLoading
    tab.isDevToolsOpen = nextDevTools
    if (changed) {
      if (notifyCdp) {
        emit('Target.targetInfoChanged', {
          targetInfo: { targetId: tab.id, type: 'page', url: tab.url, title: tab.title }
        })
      }
      options.onStateChange()
    }
  }

  const removeTab = (id: string, destroyView = true) => {
    const tab = tabs.get(id)
    if (!tab) return
    if (mountedView === tab.view) detachCurrentView()
    tabs.delete(id)
    bySession.delete(tab.sessionId)
    tab.dispose()
    if (destroyView && !tab.view.webContents.isDestroyed()) {
      try {
        if (tab.view.webContents.debugger.isAttached()) tab.view.webContents.debugger.detach()
      } catch {
        // ignore
      }
      tab.view.webContents.close({ waitForBeforeUnload: false })
    }
    if (activeId === id) {
      activeId = [...tabs.keys()].at(-1)
    }
    emit('Target.targetDestroyed', { targetId: id })
    syncMount()
    options.onStateChange()
  }

  /** 停靠在网页旁边，窄窗口放在下方。用户可以在开发者工具里换位置或弹出为独立窗口。 */
  const openDevTools = (tab: EmbeddedTab) => {
    const { width } = docked ? embeddedBounds : detachedBounds
    tab.view.webContents.openDevTools({ mode: width < 800 ? 'bottom' : 'right' })
  }

  const toggleDevTools = (tab = activeId ? tabs.get(activeId) : undefined) => {
    if (!tab || tab.view.webContents.isDestroyed()) return
    const wc = tab.view.webContents
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else openDevTools(tab)
    syncTabMeta(tab, false)
  }

  const inspectAt = (tab: EmbeddedTab, x: number, y: number) => {
    const wc = tab.view.webContents
    if (wc.isDevToolsOpened()) return wc.inspectElement(x, y)
    wc.once('devtools-opened', () => wc.inspectElement(x, y))
    openDevTools(tab)
  }

  /** 焦点在网页里时，工作台收不到按键，由这里处理浏览器的常用快捷键。 */
  const handleInput = (tab: EmbeddedTab, event: Electron.Event, input: Input) => {
    if (input.type !== 'keyDown' || input.isComposing || input.alt || input.meta) return
    const key = input.key.toLowerCase()
    const isReload = (key === 'f5' && !input.shift) || (input.control && !input.shift && key === 'r')
    const isAddress = input.control && !input.shift && key === 'l'
    const isTools = isDevToolsKey(input)
    if (!isReload && !isAddress && !isTools) return
    event.preventDefault()
    if (input.isAutoRepeat) return
    if (isTools) return toggleDevTools(tab)
    if (isReload) return tab.view.webContents.reload()
    const host = (docked ? options.getMainWindow() : detachedWindow)?.webContents
    host?.focus()
    host?.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] })
  }

  const showMenu = (tab: EmbeddedTab, params: ContextMenuParams) => {
    const window = docked ? options.getMainWindow() : detachedWindow
    // Agent 在后台操作网页时不弹出菜单。
    if (!window || window.isDestroyed() || mountedView !== tab.view) return
    if (!(docked ? embeddedVisible : detachedVisible)) return
    const wc = tab.view.webContents
    const { navigationHistory } = wc
    const template = buildPageMenu(params, {
      canGoBack: navigationHistory.canGoBack(),
      canGoForward: navigationHistory.canGoForward(),
      back: () => navigationHistory.goBack(),
      forward: () => navigationHistory.goForward(),
      reload: () => wc.reload(),
      openTab: (url) => void createTab(url, true).catch(() => undefined),
      copyText: (text) => clipboard.writeText(text),
      copyImage: () => wc.copyImageAt(params.x, params.y),
      saveImage: (url) => wc.downloadURL(url),
      edit: (action) => wc[action](),
      inspect: () => inspectAt(tab, params.x, params.y)
    })
    Menu.buildFromTemplate(template).popup({ window })
  }

  const createTab = async (initialUrl?: string, activate = true, deferLoad = false): Promise<EmbeddedTab> => {
    if (closed) throw problem('BROWSER_CLOSED', '调试浏览器已关闭。')
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    const bounds = docked ? embeddedBounds : detachedBounds
    view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height })

    const wc = view.webContents
    const dbg = wc.debugger
    dbg.attach('1.3')

    // 先加载空白文档以获取稳定的主框架 ID（与 Chrome 的 targetId == mainFrameId 保持一致）
    await wc.loadURL('about:blank').catch(() => undefined)
    let targetId: string = randomUUID()
    try {
      const tree = (await dbg.sendCommand('Page.getFrameTree')) as { frameTree?: { frame?: { id?: string } } }
      if (tree.frameTree?.frame?.id) targetId = tree.frameTree.frame.id
    } catch {
      // 回退到随机 ID
    }
    const sessionId = 'emb-' + randomUUID()

    const tab: EmbeddedTab = {
      id: targetId,
      sessionId,
      view,
      url: initialUrl ?? START_PAGE_URL,
      title: initialUrl ? initialUrl : '新标签页',
      canGoBack: false,
      canGoForward: false,
      isLoading: false,
      isDevToolsOpen: false,
      dispose: () => undefined
    }

    const onMessage = (_event: Electron.Event, method: string, params: Record<string, unknown>) => {
      emit(method, params ?? {}, sessionId)
    }
    const onUpdate = () => syncTabMeta(tab)
    const onInput = (event: Electron.Event, input: Input) => handleInput(tab, event, input)
    const onMenu = (_event: Electron.Event, params: ContextMenuParams) => showMenu(tab, params)
    // 停靠的开发者工具有独立的输入焦点，且不触发 before-input-event，改从 input-event 识别快捷键。
    const onToolsOpen = () => {
      wc.devToolsWebContents?.on('input-event', (_event, input) => {
        if (input.type !== 'rawKeyDown') return
        const key = input as unknown as Input
        if (key.isAutoRepeat || !isDevToolsKey(key)) return
        // 等按键处理完再关闭，避免在事件中销毁它自己。
        setImmediate(() => {
          if (!wc.isDestroyed() && wc.isDevToolsOpened()) toggleDevTools(tab)
        })
      })
      onUpdate()
    }
    const onDestroyed = () => removeTab(tab.id, false)

    dbg.on('message', onMessage)
    wc.on('did-start-loading', onUpdate)
    wc.on('did-stop-loading', onUpdate)
    wc.on('did-navigate', onUpdate)
    wc.on('did-navigate-in-page', onUpdate)
    wc.on('page-title-updated', onUpdate)
    wc.on('devtools-opened', onToolsOpen)
    wc.on('before-input-event', onInput)
    wc.on('context-menu', onMenu)
    wc.on('devtools-closed', onUpdate)
    wc.once('destroyed', onDestroyed)

    // 允许 OAuth / target="_blank" 弹窗作为同会话新标签页打开
    wc.setWindowOpenHandler((details) => {
      const parsed = URL.parse(details.url)
      if (parsed && ['http:', 'https:'].includes(parsed.protocol)) {
        void createTab(parsed.href, true).catch(() => undefined)
      }
      return { action: 'deny' }
    })

    tab.dispose = () => {
      dbg.off('message', onMessage)
      wc.off('did-start-loading', onUpdate)
      wc.off('did-stop-loading', onUpdate)
      wc.off('did-navigate', onUpdate)
      wc.off('did-navigate-in-page', onUpdate)
      wc.off('page-title-updated', onUpdate)
      wc.off('devtools-opened', onToolsOpen)
      wc.off('before-input-event', onInput)
      wc.off('context-menu', onMenu)
      wc.off('devtools-closed', onUpdate)
      wc.off('destroyed', onDestroyed)
    }

    tabs.set(tab.id, tab)
    bySession.set(tab.sessionId, tab)
    if (activate || !activeId) activeId = tab.id

    emit('Target.attachedToTarget', {
      sessionId: tab.sessionId,
      targetInfo: { targetId: tab.id, type: 'page', url: tab.url, title: tab.title }
    })

    syncMount()
    if (!deferLoad) {
      const targetUrl = initialUrl ?? START_PAGE_URL
      void wc.loadURL(targetUrl).catch(() => undefined)
    }
    options.onStateChange()
    return tab
  }

  const activateTab = (id: string) => {
    const tab = tabs.get(id)
    if (!tab) throw problem('NO_PAGE', '找不到该标签页。')
    activeId = tab.id
    syncMount()
    if (docked) {
      options.getMainWindow()?.show()
    } else if (detachedWindow && !detachedWindow.isDestroyed()) {
      if (detachedWindow.isMinimized()) detachedWindow.restore()
      detachedWindow.show()
      detachedWindow.focus()
    }
    options.onStateChange()
  }

  const destroyDetachedWindow = () => {
    const win = detachedWindow
    detachedWindow = undefined
    detachedVisible = false
    unregisterDetached?.()
    unregisterDetached = undefined
    if (win && !win.isDestroyed()) {
      detachCurrentView()
      win.destroy()
    }
  }

  const dock = () => {
    if (closed || docked) return
    detachCurrentView()
    docked = true
    destroyDetachedWindow()
    options.onRequestMainTab?.()
    syncMount()
    options.onStateChange()
  }

  const detach = async () => {
    if (closed) return
    if (!docked && detachedWindow && !detachedWindow.isDestroyed()) {
      if (detachedWindow.isMinimized()) detachedWindow.restore()
      detachedWindow.show()
      detachedWindow.focus()
      return
    }
    detachCurrentView()
    docked = false
    detachedVisible = false
    const win = new BrowserWindow({
      title: 'WAVELOCK · 调试浏览器',
      icon,
      width: Math.max(820, embeddedBounds.width + 40),
      height: Math.max(600, embeddedBounds.height + 100),
      minWidth: 600,
      minHeight: 420,
      show: false,
      backgroundColor: '#ffffff',
      titleBarStyle: 'hidden',
      webPreferences: {
        preload: runtime.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    detachedWindow = win
    unregisterDetached = options.onRegisterWindow(win)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())

    // 关闭分离窗口时安全收回主窗口，不丢失已打开的标签页与登录态
    win.on('close', (event) => {
      if (closed || docked) return
      event.preventDefault()
      dock()
    })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })
    if (runtime.rendererUrl) {
      const separator = runtime.rendererUrl.includes('?') ? '&' : '?'
      await win.loadURL(runtime.rendererUrl + separator + 'detached-browser=1')
    } else {
      await win.loadFile(runtime.rendererFile, { query: { 'detached-browser': '1' } })
    }
    options.onStateChange()
  }

  const setViewport = (surface: Surface, visible: boolean, bounds?: Bounds) => {
    if (surface === 'embedded') {
      embeddedVisible = visible
      if (bounds) embeddedBounds = normalizeBounds(bounds)
    } else {
      detachedVisible = visible
      if (bounds) detachedBounds = normalizeBounds(bounds)
    }
    syncMount()
  }

  /** 弹窗打开前的网页画面，大小按物理像素返回。 */
  const still = async (surface: Surface) => {
    const tab = activeId ? tabs.get(activeId) : undefined
    const isShown = docked ? embeddedVisible : detachedVisible
    if (!tab || !isShown || docked !== (surface === 'embedded') || mountedView !== tab.view) return null
    const image = await tab.view.webContents.capturePage().catch(() => undefined)
    if (!image || image.isEmpty()) return null
    const { width, height } = image.getSize()
    return { image: 'data:image/jpeg;base64,' + image.toJPEG(82).toString('base64'), width, height }
  }

  const navigateActive = async (rawUrl: string) => {
    let tab = activeId ? tabs.get(activeId) : undefined
    if (!tab) tab = await createTab(undefined, true)
    const trimmed = rawUrl.trim()
    if (!trimmed) return
    let target = trimmed
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
      const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(\/|$)/i.test(target)
      target = (isLocal ? 'http://' : 'https://') + target
    }
    await tab.view.webContents.loadURL(target)
    syncTabMeta(tab)
  }

  const goBack = () => {
    const tab = activeId ? tabs.get(activeId) : undefined
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.navigationHistory.canGoBack()) {
      tab.view.webContents.navigationHistory.goBack()
    }
  }

  const goForward = () => {
    const tab = activeId ? tabs.get(activeId) : undefined
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.navigationHistory.canGoForward()) {
      tab.view.webContents.navigationHistory.goForward()
    }
  }

  const reload = () => {
    const tab = activeId ? tabs.get(activeId) : undefined
    if (tab && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.reload()
    }
  }

  const show = () => {
    if (closed) return
    if (!tabs.size) {
      void createTab(undefined, true)
    }
    if (docked) {
      options.onRequestMainTab?.()
      const main = options.getMainWindow()
      if (main && !main.isDestroyed()) {
        if (main.isMinimized()) main.restore()
        main.show()
        main.focus()
      }
    } else if (detachedWindow && !detachedWindow.isDestroyed()) {
      if (detachedWindow.isMinimized()) detachedWindow.restore()
      detachedWindow.show()
      detachedWindow.focus()
    }
  }

  const close = () => {
    if (closed) return
    closed = true
    detachCurrentView()
    destroyDetachedWindow()
    for (const tab of [...tabs.values()]) {
      tab.dispose()
      if (!tab.view.webContents.isDestroyed()) {
        try {
          if (tab.view.webContents.debugger.isAttached()) tab.view.webContents.debugger.detach()
        } catch {
          // ignore
        }
        tab.view.webContents.close({ waitForBeforeUnload: false })
      }
    }
    tabs.clear()
    bySession.clear()
    activeId = undefined
    for (const handle of closers) handle()
    closers.clear()
    listeners.clear()
  }

  const cdp: Cdp = {
    send: async <T = Record<string, unknown>>(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string
    ): Promise<T> => {
      if (closed) throw problem('BROWSER_CLOSED', '调试浏览器已关闭。')
      if (sessionId) {
        const tab = bySession.get(sessionId)
        if (!tab || tab.view.webContents.isDestroyed()) throw problem('NO_PAGE', '目标标签页已关闭。')
        if (method === 'Runtime.runIfWaitingForDebugger') return {} as T
        try {
          const result = await tab.view.webContents.debugger.sendCommand(method, params)
          return (result ?? {}) as T
        } catch (error) {
          throw problem(
            'CDP_ERROR',
            '浏览器拒绝了操作：' + String(error instanceof Error ? error.message : error).slice(0, 200)
          )
        }
      }
      switch (method) {
        case 'Browser.getVersion':
          return {
            protocolVersion: '1.3',
            product: 'WAVELOCK/Chromium-' + (process.versions.chrome ?? 'embedded')
          } as T
        case 'Browser.close':
          close()
          return {} as T
        case 'Browser.getWindowForTarget':
          return { windowId: 1 } as T
        case 'Browser.getWindowBounds': {
          const b = docked ? embeddedBounds : detachedBounds
          return {
            bounds: { left: b.x, top: b.y, width: b.width, height: b.height, windowState: 'normal' }
          } as T
        }
        case 'Browser.setWindowBounds':
          return {} as T
        case 'Target.setDiscoverTargets':
        case 'Target.detachFromTarget':
          return {} as T
        case 'Target.setAutoAttach':
          // 把已有标签页通过标准 Target.attachedToTarget 事件回放给托管服务
          for (const tab of tabs.values()) {
            emit('Target.attachedToTarget', {
              sessionId: tab.sessionId,
              targetInfo: { targetId: tab.id, type: 'page', url: tab.url, title: tab.title }
            })
          }
          return {} as T
        case 'Target.createTarget': {
          const isBlank = params.url === 'about:blank'
          const url = typeof params.url === 'string' && params.url && !isBlank ? params.url : undefined
          const created = await createTab(url, true, isBlank)
          return { targetId: created.id } as T
        }
        case 'Target.activateTarget':
          if (typeof params.targetId === 'string') activateTab(params.targetId)
          return {} as T
        case 'Target.closeTarget':
          if (typeof params.targetId === 'string') removeTab(params.targetId)
          return { success: true } as T
        case 'Storage.getCookies':
        case 'Network.getAllCookies': {
          const tab = activeId ? tabs.get(activeId) : [...tabs.values()][0]
          if (tab && !tab.view.webContents.isDestroyed()) {
            const result = await tab.view.webContents.debugger.sendCommand(method, params)
            return (result ?? { cookies: [] }) as T
          }
          return { cookies: [] } as T
        }
        case 'Storage.setCookies': {
          const tab = activeId ? tabs.get(activeId) : [...tabs.values()][0]
          if (tab && !tab.view.webContents.isDestroyed()) {
            await tab.view.webContents.debugger.sendCommand('Storage.setCookies', params)
          }
          return {} as T
        }
        default: {
          const tab = activeId ? tabs.get(activeId) : [...tabs.values()][0]
          if (tab && !tab.view.webContents.isDestroyed()) {
            const result = await tab.view.webContents.debugger.sendCommand(method, params)
            return (result ?? {}) as T
          }
          return {} as T
        }
      }
    },
    on: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onClose: (handle) => {
      if (closed) handle()
      else closers.add(handle)
    },
    close,
    get closed() {
      return closed
    }
  }

  // 先创建首个标签页但不提前发导航请求，待托管服务开启 Network/Runtime/Page 监听后再加载初始页面
  const initialTab = await createTab(options.startUrl, true, true)

  return {
    cdp,
    session: ses,
    loadInitial: () => {
      if (closed || initialTab.view.webContents.isDestroyed()) return
      void initialTab.view.webContents.loadURL(options.startUrl ?? START_PAGE_URL).catch(() => undefined)
    },
    get docked() {
      return docked
    },
    get activeId() {
      return activeId ?? null
    },
    listTabs: (): EmbeddedTabInfo[] =>
      [...tabs.values()].map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        canGoBack: tab.canGoBack,
        canGoForward: tab.canGoForward,
        isLoading: tab.isLoading,
        isDevToolsOpen: tab.isDevToolsOpen
      })),
    refreshProxy: async (next: { proxyPort?: number; pacUrl?: string; bypass: string[] }) => {
      if (closed) return
      await applySessionProxy(ses, next)
    },
    createTab,
    activateTab,
    closeTab: (id: string) => removeTab(id),
    navigateActive,
    goBack,
    goForward,
    reload,
    toggleDevTools: () => toggleDevTools(),
    setViewport,
    still,
    detach,
    dock,
    show,
    close
  }
}

const clearEmbeddedProfile = async (profile: string) => {
  const ses = session.fromPartition(partitionName(profile))
  await ses.clearStorageData().catch(() => undefined)
  await ses.clearCache().catch(() => undefined)
}

export type EmbeddedBrowser = Awaited<ReturnType<typeof createEmbeddedBrowser>>
export type { Bounds, Surface, EmbeddedTabInfo }
export { START_PAGE_URL, clearEmbeddedProfile, createEmbeddedBrowser, partitionName }
