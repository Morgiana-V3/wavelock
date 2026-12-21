/** 隔离目标浏览环境。禁止远程页面访问主窗口桥接、下载、权限与弹出窗口。 */
import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import icon from '@/assets/image/logo--wave.png?asset'
import { getErrorCode } from '@/main/lib/result'
import type { Capture } from '@/main/module/capture'
import type { RuleEngine } from '@/main/module/engine'
import type { Rule } from '@/module/rule'
import { bindDevTools } from './devtools'
import { attachNetwork } from './network'

type Options = {
  url: URL
  isDemo: boolean
  capture: Capture
  engine: RuleEngine
  getRules: () => Rule[]
  getDirectory?: () => string | undefined
  onError: (message: string) => void
  onToolsChange: () => void
  onClose: () => void
}

/** 创建一个无持久化分区，先绑定目标再打开页面。 */
const openBrowser = async ({
  url,
  isDemo,
  capture,
  engine,
  getRules,
  getDirectory,
  onError,
  onClose,
  onToolsChange
}: Options) => {
  const partition = session.fromPartition('wavelock-' + randomUUID(), { cache: false })
  await partition.setProxy({ mode: 'direct' })
  partition.setPermissionCheckHandler(() => false)
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setDevicePermissionHandler(() => false)
  partition.on('will-download', (event) => event.preventDefault())

  const view = new BrowserWindow({
    show: false,
    width: 900,
    height: 740,
    minWidth: 360,
    minHeight: 380,
    title: 'WAVELOCK · ' + url.host,
    icon,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: true,
      allowRunningInsecureContent: false
    }
  })
  const contents = view.webContents
  const devTools = bindDevTools(view, onToolsChange)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.on('page-title-updated', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
  const checkDestination = (event: Electron.Event, destination: string) => {
    if (URL.parse(destination)?.origin === url.origin) return
    event.preventDefault()
    onError('页面尝试跳到其他站点。请将新站点作为单独的目标打开。')
  }
  contents.on('will-navigate', (event) => checkDestination(event, event.url))
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame) {
      checkDestination(event, event.url)
    }
  })
  contents.on('did-fail-load', (_event, code, _reason, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    onError('目标加载失败，请检查网址和服务状态后刷新。')
  })
  contents.on('render-process-gone', () => onError('目标页面进程已结束，请关闭并重开窗口。'))

  let network: Awaited<ReturnType<typeof attachNetwork>> | undefined
  view.once('closed', () => {
    network?.dispose()
    partition.removeAllListeners('will-download')
    partition.setPermissionCheckHandler(null)
    partition.setPermissionRequestHandler(null)
    partition.setDevicePermissionHandler(null)
    void partition.clearStorageData().catch((error) => console.warn('释放调试分区失败', getErrorCode(error)))
    onClose()
  })
  try {
    // 先提交空白文档，避免首个渲染进程替换时断开调试连接。
    await view.loadURL('about:blank')
    network = await attachNetwork({
      isDemo,
      isInspectingPage: devTools.isOpen,
      protocol: contents.debugger,
      origin: url.origin,
      capture,
      engine,
      getRules,
      getDirectory,
      onError
    })
  } catch (error) {
    if (!view.isDestroyed()) {
      view.destroy()
    }
    throw error
  }

  const reload = () => {
    void view.loadURL(url.href).catch((error) => {
      if (!view.isDestroyed() && getErrorCode(error) !== 'ERR_ABORTED') {
        console.warn('加载目标页面失败', getErrorCode(error))
      }
    })
  }

  const show = () => {
    if (view.isMinimized()) {
      view.restore()
    }
    view.show()
    view.focus()
  }

  const close = () => {
    network?.dispose()
    if (!view.isDestroyed()) {
      view.destroy()
    }
  }

  show()
  reload()
  return { show, close, reload, devTools, refresh: network.refresh }
}

export { openBrowser }
