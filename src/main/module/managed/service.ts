/**
 * 托管调试浏览器：默认使用 Electron 原生 WebContentsView 内置 Chromium（零外部依赖，支持嵌入主窗口与零刷新分离独立窗口），
 * 也支持一键切换到本机外部 Chrome/Edge，并在切换时自动同步全部 Cookie 与当前页 Storage。
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve as resolvePath } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChildProcess } from 'node:child_process'
import type { BrowserWindow } from 'electron'
import { limit } from '@/config/limit'
import { getErrorCode, problem } from '@/main/lib/result'
import { type Capture } from '@/main/module/capture'
import type { TracePort, TraceService } from '@/main/module/trace'
import { createCdp, type Cdp } from './cdp'
import { findBrowser, getCustomPath, launchBrowser, listBrowsers, type Channel } from './chrome'
import {
  clearEmbeddedProfile,
  createEmbeddedBrowser,
  type Bounds,
  type EmbeddedBrowser,
  type Surface
} from './embedded'
import { parseKey } from './keys'
import { createMocks, type MockInput, type Paused } from './mock'
import { createRecorder, type Recorder } from './network'
import {
  describeElement,
  findByText,
  forceValue,
  hitTest,
  prepareFill,
  queryDeep,
  resolveFileInput,
  scrollElement
} from './page'
import { formatTree, type AxNode } from './snapshot'
import {
  applyOriginStorage,
  captureOriginStorage,
  fromElectronCookies,
  readCookiesFromCdp,
  toElectronCookieDetails,
  writeCookiesToCdp,
  type SyncCookie
} from './sync'

type Options = {
  capture: Capture
  traces: TraceService
  directory: string
  onChange: () => void
  getMainWindow?: () => BrowserWindow | undefined
  onRegisterWindow?: (win: BrowserWindow) => () => void
  onRequestMainTab?: () => void
  /** 电脑默认浏览器的路径，读取不到时为空 */
  getDefaultBrowser?: () => Promise<string>
  getPacInfo?: (proxyPort: number) => Promise<{ pacUrl?: string; upstreamProxy: string | null }>
}
type Page = {
  targetId: string
  sessionId: string
  url: string
  title: string
  recorder: Recorder
  trace: TracePort
  dialog?: { type: string; message: string }
  /** 各 frame 的默认执行上下文 ID，用于定位 iframe 内元素。 */
  contexts: Map<string, number>
  /** 主文档 load 与同文档跳转的累计次数，导航按它判断完成。 */
  loads: number
  /** 主框架当前文档的加载标识及其 load 事件是否已到达 */
  loaderId?: string
  loaded: boolean
  ready?: Promise<void>
}
type Session = {
  cdp: Cdp
  engine: 'embedded' | 'external'
  embedded?: EmbeddedBrowser
  child?: ChildProcess
  profile: string
  channel: string
  /** 本机浏览器的名称 */
  name?: string
  proxyPort?: number
  upstreamProxy: string | null
  bypass: string[]
  startedAt: number
  pages: Map<string, Page>
  activeId?: string
}
type Target = { ref?: string; selector?: string; text?: string; exact?: boolean }
type Level = 'log' | 'info' | 'warning' | 'error' | 'debug'
type ConsoleEntry = {
  seq: number
  at: number
  pageId: string
  level: Level
  source: string
  text: string
  url?: string
}
type LaunchChannel = 'embedded' | Channel
type LaunchInput = {
  profile: string
  url?: string
  channel: LaunchChannel
  proxyPort?: number
  bypass: string[]
  width: number
  height: number
}

const profileName = /^[\w-]{1,32}$/
const clip = (value: string, max = 2000) => (value.length > max ? value.slice(0, max) + '…' : value)
const remoteText = (item: {
  value?: unknown
  description?: string
  unserializableValue?: string
  type?: string
}) =>
  item.value !== undefined
    ? typeof item.value === 'string'
      ? item.value
      : JSON.stringify(item.value)
    : (item.unserializableValue ?? item.description ?? item.type ?? '')
const levelOf = (type: string): Level =>
  type === 'error' || type === 'assert'
    ? 'error'
    : type === 'warning' || type === 'warn'
      ? 'warning'
      : type === 'debug' || type === 'verbose'
        ? 'debug'
        : type === 'info'
          ? 'info'
          : 'log'

const createManagedBrowser = (options: Options) => {
  const getDefaultPath = async () => (await options.getDefaultBrowser?.().catch(() => '')) ?? ''
  const browsers = async () => {
    const list = listBrowsers(await getDefaultPath()).map(({ id, name, isDefault }) => ({
      id,
      name,
      isDefault
    }))
    if (!getCustomPath()) return list
    const { id, name } = findBrowser('external')
    return [{ id, name, isDefault: false }, ...list]
  }
  const profilesDir = join(options.directory, 'profiles')
  /** Chrome 和 Edge 沿用原来的目录。其他浏览器各用一份，避免互相改坏资料。 */
  const getProfileDir = (profile: string, browser: string) =>
    join(profilesDir, ['chrome', 'edge', 'custom'].includes(browser) ? profile : profile + '.' + browser)
  const shotsDir = join(options.directory, 'screenshots')
  let session: Session | undefined
  let starting = false
  let consoleSeq = 0
  const logs: ConsoleEntry[] = []
  const notes = new Map<string, string>()

  /** Fetch.disable 会放行仍在暂停中的请求，等延迟交付的模拟完成后再关闭拦截。 */
  let handling = 0
  let deferred = false
  const syncFetch = async (target: Session, page: Page) => {
    const patterns = mocks.patterns()
    if (!patterns.length && handling) {
      deferred = true
      return
    }
    await target.cdp
      .send(
        patterns.length ? 'Fetch.enable' : 'Fetch.disable',
        patterns.length ? { patterns } : {},
        page.sessionId
      )
      .catch(() => undefined)
  }
  const mocks = createMocks(() => {
    if (session) for (const page of session.pages.values()) void syncFetch(session, page)
    options.onChange()
  })

  const pushLog = (entry: Omit<ConsoleEntry, 'seq' | 'at'>) => {
    logs.push({ ...entry, text: clip(entry.text), seq: ++consoleSeq, at: Date.now() })
    if (logs.length > limit.consoleEntries) logs.shift()
    session?.pages.get(entry.pageId)?.trace.log(entry)
  }

  const requireSession = () => {
    if (!session) throw problem('NO_BROWSER_SESSION', '调试浏览器未启动，请先调用 browser_launch。')
    return session
  }
  /** 用户可能在浏览器里自己切换标签页，未指定页面时以前台可见的标签页为准。 */
  const followVisible = async (current: Session) => {
    if (current.embedded) {
      if (current.embedded.activeId && current.pages.has(current.embedded.activeId)) {
        current.activeId = current.embedded.activeId
      }
      return
    }
    const pages = [...current.pages.values()]
    if (pages.length < 2) return
    const visible = await Promise.all(
      pages.map((page) =>
        current.cdp
          .send<{ result?: { value?: unknown } }>(
            'Runtime.evaluate',
            { expression: 'document.visibilityState', returnByValue: true },
            page.sessionId,
            1500
          )
          .then((reply) => reply.result?.value === 'visible')
          .catch(() => false)
      )
    )
    const shown = pages.filter((_, index) => visible[index])
    const chosen = shown.find((page) => page.targetId === current.activeId) ?? shown.at(-1)
    if (chosen) current.activeId = chosen.targetId
  }
  const requirePage = async (id?: string) => {
    const current = requireSession()
    if (!id) await followVisible(current)
    const key = id
      ? [...current.pages.keys()].find((item) => item === id || item.startsWith(id))
      : (current.activeId ?? [...current.pages.keys()].at(-1))
    const page = key ? current.pages.get(key) : undefined
    if (!page)
      throw problem('NO_PAGE', id ? '找不到该标签页，请用 page_tabs 查看。' : '调试浏览器没有打开的页面。')
    return { session: current, page }
  }
  const sendTo =
    (target: Session, page: Page) =>
    (method: string, params: Record<string, unknown> = {}) =>
      target.cdp.send(method, params, page.sessionId)

  const removePage = (target: Session, targetId: string) => {
    const page = target.pages.get(targetId)
    if (!page) return
    page.recorder.dispose()
    page.trace.close()
    target.pages.delete(targetId)
    if (target.activeId === targetId) target.activeId = [...target.pages.keys()].at(-1)
    options.onChange()
  }

  const attachPage = async (
    target: Session,
    sessionId: string,
    info: { targetId: string; url: string; title: string }
  ) => {
    const send = (method: string, params: Record<string, unknown> = {}) =>
      target.cdp.send(method, params, sessionId)
    const page: Page = {
      targetId: info.targetId,
      sessionId,
      url: info.url,
      title: info.title,
      recorder: createRecorder(options.capture, send, notes),
      trace: options.traces.open({
        source: 'browser',
        send: <T>(method: string, params: Record<string, unknown> = {}) =>
          target.cdp.send<T>(method, params, sessionId, 8000),
        getInfo: () => ({ url: page.url, title: page.title }),
        isActive: () => (target.embedded?.activeId ?? target.activeId) === info.targetId
      }),
      contexts: new Map(),
      loads: 0,
      loaded: false
    }
    target.pages.set(info.targetId, page)
    target.activeId = info.targetId
    const init = (async () => {
      try {
        await Promise.all([
          send('Network.enable', {
            maxPostDataSize: limit.uploadBytes,
            maxResourceBufferSize: limit.previewBytes + 16 * 1024,
            maxTotalBufferSize: limit.previewBytes * 2
          }),
          send('Page.enable'),
          send('Runtime.enable'),
          send('Log.enable'),
          page.trace.ready,
          // 调试浏览器有自己的控制台，规则的自动抓取不再重复处理。
          send('Page.addScriptToEvaluateOnNewDocument', {
            source: "Object.defineProperty(window,Symbol.for('wavelock.managed'),{value:true})"
          }),
          syncFetch(target, page)
        ])
      } catch (error) {
        console.warn('调试页面初始化失败', getErrorCode(error))
      }
      void page.trace.join()
      await send('Runtime.runIfWaitingForDebugger').catch(() => undefined)
      // 启动时已打开的页面可能在接管前就完成了加载，不会再收到 load 事件。
      try {
        const tree = (await send('Page.getFrameTree')) as { frameTree: { frame: { loaderId: string } } }
        const ready = (await send('Runtime.evaluate', {
          expression: 'document.readyState',
          returnByValue: true
        })) as { result?: { value?: string } }
        if (page.loaderId === undefined) {
          page.loaderId = tree.frameTree.frame.loaderId
          page.loaded = ready.result?.value === 'complete'
        }
      } catch {
        // 页面在初始化期间关闭或跳转，交给后续事件处理。
      }
      options.onChange()
    })()
    page.ready = init
    await init
  }

  const handleEvent =
    (target: Session) => (method: string, params: Record<string, unknown>, sessionId?: string) => {
      if (method === 'Target.attachedToTarget') {
        const child = String(params.sessionId)
        const info = params.targetInfo as { targetId: string; type: string; url: string; title: string }
        if (info.type === 'page') return void attachPage(target, child, info)
        // 其他目标（Service Worker 等）只放行，不保留连接。
        void target.cdp
          .send('Runtime.runIfWaitingForDebugger', {}, child)
          .then(() => target.cdp.send('Target.detachFromTarget', { sessionId: child }))
          .catch(() => undefined)
        return
      }
      if (method === 'Target.targetInfoChanged') {
        const info = params.targetInfo as { targetId: string; url: string; title: string }
        const page = target.pages.get(info.targetId)
        if (page) {
          page.url = info.url
          page.title = info.title
          options.onChange()
        }
        return
      }
      if (method === 'Target.targetDestroyed' || method === 'Target.detachedFromTarget') {
        const id = String(params.targetId ?? '')
        const page = id
          ? target.pages.get(id)
          : [...target.pages.values()].find((item) => item.sessionId === params.sessionId)
        if (page) removePage(target, page.targetId)
        return
      }
      if (!sessionId) return
      const page = [...target.pages.values()].find((item) => item.sessionId === sessionId)
      if (!page) return
      if (method.startsWith('Network.')) return page.recorder.handle(method, params)
      page.trace.handle(method, params)
      if (method === 'Fetch.requestPaused') {
        const paused = params as unknown as Paused
        handling++
        void mocks
          .handle(sendTo(target, page), paused, (networkId, mock) =>
            page.recorder.note(
              networkId,
              '调试浏览器模拟' + (mock.label ? '：' + mock.label : '') + '（' + mock.id.slice(0, 8) + '）'
            )
          )
          .catch(() =>
            target.cdp
              .send('Fetch.continueRequest', { requestId: paused.requestId }, sessionId)
              .catch(() => undefined)
          )
          .finally(() => {
            handling--
            if (handling || !deferred || session !== target) return
            deferred = false
            for (const item of target.pages.values()) void syncFetch(target, item)
          })
        return
      }
      if (method === 'Runtime.executionContextCreated') {
        const ctx = params.context as {
          id: number
          auxData?: { frameId?: string; isDefault?: boolean }
        }
        if (ctx.auxData?.frameId && ctx.auxData.isDefault) {
          page.contexts.set(ctx.auxData.frameId, ctx.id)
        }
        return
      }
      if (method === 'Runtime.executionContextDestroyed') {
        const destroyedId = Number(params.executionContextId)
        for (const [frameId, contextId] of page.contexts.entries()) {
          if (contextId === destroyedId) page.contexts.delete(frameId)
        }
        return
      }
      if (method === 'Runtime.executionContextsCleared') {
        page.contexts.clear()
        return
      }
      if (method === 'Runtime.consoleAPICalled') {
        const args = (params.args as Parameters<typeof remoteText>[0][] | undefined) ?? []
        const frame = (
          params.stackTrace as { callFrames?: { url?: string; lineNumber?: number }[] } | undefined
        )?.callFrames?.[0]
        pushLog({
          pageId: page.targetId,
          level: levelOf(String(params.type)),
          source: 'console',
          text: args.map(remoteText).join(' '),
          url: frame?.url ? frame.url.split('?')[0] + ':' + ((frame.lineNumber ?? 0) + 1) : undefined
        })
        return
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as {
          text?: string
          url?: string
          lineNumber?: number
          exception?: { description?: string }
        }
        pushLog({
          pageId: page.targetId,
          level: 'error',
          source: 'exception',
          text: details.exception?.description ?? details.text ?? '未捕获异常',
          url: details.url ? details.url.split('?')[0] + ':' + ((details.lineNumber ?? 0) + 1) : undefined
        })
        return
      }
      if (method === 'Log.entryAdded') {
        const entry = params.entry as { level: string; text: string; source: string; url?: string }
        pushLog({
          pageId: page.targetId,
          level: levelOf(entry.level),
          source: entry.source,
          text: entry.text,
          url: entry.url ? entry.url.split('?')[0] : undefined
        })
        return
      }
      if (method === 'Page.frameNavigated') {
        const frame = params.frame as { parentId?: string; loaderId?: string }
        if (!frame.parentId) {
          page.loaderId = frame.loaderId
          page.loaded = false
        }
        return
      }
      if (method === 'Page.loadEventFired') {
        page.loaded = true
        page.loads++
        return
      }
      if (method === 'Page.navigatedWithinDocument' && params.frameId === page.targetId) {
        page.loads++
        return
      }
      if (method === 'Page.javascriptDialogOpening') {
        page.dialog = {
          type: String(params.type),
          message: clip(String(params.message ?? ''), 500)
        }
        pushLog({
          pageId: page.targetId,
          level: 'warning',
          source: 'dialog',
          text: page.dialog.type + ': ' + page.dialog.message
        })
        options.onChange()
        return
      }
      if (method === 'Page.javascriptDialogClosed') {
        delete page.dialog
        options.onChange()
      }
    }

  const cleanup = (target: Session) => {
    if (session !== target) return
    session = undefined
    for (const page of target.pages.values()) {
      page.recorder.dispose()
      page.trace.close()
    }
    target.pages.clear()
    target.cdp.close()
    options.onChange()
  }

  const launch = async (input: LaunchInput) => {
    if (!profileName.test(input.profile))
      throw problem('INVALID_PROFILE', '资料名只能包含字母、数字、下划线和短横线。')
    if (session || starting) throw problem('ALREADY_RUNNING', '调试浏览器已在运行，请先 browser_close。')
    const startUrl = input.url ? URL.parse(input.url) : undefined
    if (input.url && (!startUrl || !['http:', 'https:'].includes(startUrl.protocol)))
      throw problem('INVALID_URL', '只能打开 HTTP 或 HTTPS 地址。')
    starting = true
    try {
      const pacInfo =
        input.proxyPort && options.getPacInfo ? await options.getPacInfo(input.proxyPort) : undefined
      const useEmbedded =
        input.channel === 'embedded' || (input.channel === 'auto' && Boolean(options.getMainWindow))

      let target: Session
      if (useEmbedded) {
        if (!options.getMainWindow || !options.onRegisterWindow) {
          throw problem('NO_BROWSER', '这里不能使用内置浏览器，请改用本机浏览器。')
        }
        const embedded = await createEmbeddedBrowser({
          profile: input.profile,
          proxyPort: input.proxyPort,
          pacUrl: pacInfo?.pacUrl,
          bypass: input.bypass,
          width: input.width,
          height: input.height,
          startUrl: startUrl?.href,
          getMainWindow: options.getMainWindow,
          onRegisterWindow: options.onRegisterWindow,
          onStateChange: options.onChange,
          onRequestMainTab: options.onRequestMainTab
        })
        target = {
          cdp: embedded.cdp,
          engine: 'embedded',
          embedded,
          profile: input.profile,
          channel: 'embedded',
          proxyPort: input.proxyPort,
          upstreamProxy: pacInfo?.upstreamProxy ?? null,
          bypass: input.bypass,
          startedAt: Date.now(),
          pages: new Map()
        }
        embedded.cdp.onClose(() => cleanup(target))
      } else {
        const found = findBrowser(
          input.channel === 'embedded' ? 'auto' : input.channel,
          await getDefaultPath()
        )
        const profileDir = getProfileDir(input.profile, found.id)
        await mkdir(profileDir, { recursive: true })
        const {
          child,
          input: writer,
          output
        } = launchBrowser({
          path: found.path,
          profileDir,
          proxyPort: input.proxyPort,
          pacUrl: pacInfo?.pacUrl,
          bypass: input.bypass,
          width: input.width,
          height: input.height,
          startUrl: startUrl?.href
        })
        const cdp = createCdp(writer, output)
        target = {
          cdp,
          engine: 'external',
          child,
          profile: input.profile,
          channel: found.id,
          name: found.name,
          proxyPort: input.proxyPort,
          upstreamProxy: pacInfo?.upstreamProxy ?? null,
          bypass: input.bypass,
          startedAt: Date.now(),
          pages: new Map()
        }
        let exited = false
        child.once('exit', () => {
          exited = true
          cleanup(target)
        })
        child.once('error', () => {
          exited = true
          cdp.close()
        })
        cdp.onClose(() => {
          if (!child.killed && child.exitCode === null) child.kill()
        })
        try {
          await cdp.send('Browser.getVersion', {}, undefined, 15_000)
        } catch {
          if (!child.killed) child.kill()
          throw problem(
            'LAUNCH_FAILED',
            exited
              ? '浏览器启动后立即退出。该资料目录可能已被另一个浏览器窗口占用，请关闭后重试。'
              : found.name + ' 没有响应，可能不支持调试，请换用其他浏览器。'
          )
        }
      }

      session = target
      target.cdp.on(handleEvent(target))
      await target.cdp.send('Target.setDiscoverTargets', { discover: true })
      await target.cdp.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true
      })
      for (let i = 0; i < 50 && !target.pages.size; i++) await delay(100)
      await Promise.all([...target.pages.values()].map((item) => item.ready).filter(Boolean))
      if (target.embedded) {
        target.embedded.loadInitial()
      }
      if (startUrl) {
        // 起始页加载完成后再返回，确保快照、点击和控制台监听就绪。
        for (let i = 0; i < 150; i++) {
          const page = [...target.pages.values()][0]
          if (page && page.loaded && page.url.startsWith(startUrl.origin)) {
            const isLoaded = await target.cdp
              .send<{ result?: { value?: unknown } }>(
                'Runtime.evaluate',
                {
                  expression:
                    'location.href.startsWith(' +
                    JSON.stringify(startUrl.origin) +
                    ') && document.readyState === "complete"',
                  returnByValue: true
                },
                page.sessionId,
                1500
              )
              .then((reply) => reply.result?.value === true)
              .catch(() => false)
            if (isLoaded) break
          }
          await delay(100)
        }
      }
      return state()
    } finally {
      starting = false
      options.onChange()
    }
  }

  /** 把浏览器窗口带到前台；所有标签页都关了但进程还在时补开一个新标签页。 */
  const show = async () => {
    const target = requireSession()
    if (target.embedded) {
      target.embedded.show()
      return
    }
    if (!target.pages.size) {
      await target.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true })
      return
    }
    const { page } = await requirePage()
    const { windowId } = await target.cdp.send<{ windowId: number }>('Browser.getWindowForTarget', {
      targetId: page.targetId
    })
    const { bounds } = await target.cdp.send<{ bounds: { windowState?: string } }>(
      'Browser.getWindowBounds',
      { windowId }
    )
    if (bounds.windowState === 'minimized')
      await target.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
    await target.cdp.send('Target.activateTarget', { targetId: page.targetId })
  }

  const close = async () => {
    const target = session
    if (!target) return false
    if (target.embedded) {
      target.embedded.close()
      cleanup(target)
      return true
    }
    await target.cdp.send('Browser.close', {}, undefined, 3000).catch(() => undefined)
    const child = target.child
    if (child) {
      for (let i = 0; i < 30 && child.exitCode === null; i++) await delay(100)
      if (child.exitCode === null) child.kill()
    }
    cleanup(target)
    return true
  }

  const state = () => {
    if (!session) return { running: false as const, mocks: mocks.list().length }
    const embeddedTabs = session.embedded ? new Map(session.embedded.listTabs().map((t) => [t.id, t])) : null
    return {
      running: true as const,
      engine: session.engine,
      docked: session.embedded ? session.embedded.docked : false,
      profile: session.profile,
      channel: session.channel,
      proxyPort: session.proxyPort ?? null,
      upstreamProxy: session.upstreamProxy,
      bypass: session.bypass,
      startedAt: session.startedAt,
      activePage: session.embedded ? (session.embedded.activeId ?? session.activeId) : session.activeId,
      pages: [...session.pages.values()].map((page) => {
        const meta = embeddedTabs?.get(page.targetId)
        return {
          id: page.targetId,
          url: (meta?.url ?? page.url).split('#')[0].slice(0, 512),
          title: clip(meta?.title ?? page.title, 120),
          active: page.targetId === (session?.embedded?.activeId ?? session?.activeId),
          canGoBack: meta?.canGoBack ?? false,
          canGoForward: meta?.canGoForward ?? false,
          isLoading: meta?.isLoading ?? false,
          isDevToolsOpen: meta?.isDevToolsOpen ?? false,
          dialog: page.dialog
        }
      }),
      mocks: mocks.list().length
    }
  }

  // ---- 页面基础能力 ----

  type FrameNode = {
    frame: { id: string; parentId?: string; name?: string; url: string }
    childFrames?: FrameNode[]
  }
  const listFrames = async (target: Session, page: Page) => {
    const { frameTree } = (await target.cdp.send('Page.getFrameTree', {}, page.sessionId)) as {
      frameTree: FrameNode
    }
    const items: { id: string; parentId?: string; name: string; url: string; isMain: boolean }[] = []
    const walk = (node: FrameNode, isMain: boolean) => {
      items.push({
        id: node.frame.id,
        parentId: node.frame.parentId,
        name: node.frame.name ?? '',
        url: node.frame.url.split('#')[0].slice(0, 512),
        isMain
      })
      for (const child of node.childFrames ?? []) walk(child, false)
    }
    walk(frameTree, true)
    return items
  }

  const resolveFrame = async (target: Session, page: Page, spec?: string) => {
    if (!spec) return undefined
    const items = await listFrames(target, page)
    const term = spec.toLowerCase()
    const matched =
      items.find((item) => item.id === spec || item.id.startsWith(spec)) ??
      items.find((item) => item.name.toLowerCase() === term) ??
      items.find((item) => item.url.toLowerCase().includes(term))
    if (!matched) throw problem('FRAME_NOT_FOUND', '找不到匹配的 iframe，请用 page_frames 查看。')
    let contextId = page.contexts.get(matched.id)
    if (!contextId) {
      const world = (await target.cdp
        .send<{ executionContextId?: number }>(
          'Page.createIsolatedWorld',
          { frameId: matched.id, worldName: 'wavelock' },
          page.sessionId
        )
        .catch(() => undefined)) as { executionContextId?: number } | undefined
      contextId = world?.executionContextId
    }
    return { frameId: matched.id, contextId }
  }

  const evaluate = async <T = unknown>(
    pageId: string | undefined,
    expression: string,
    byValue = true,
    frame?: string
  ) => {
    const { session: target, page } = await requirePage(pageId)
    const resolvedFrame = await resolveFrame(target, page, frame)
    const params: Record<string, unknown> = {
      expression,
      returnByValue: byValue,
      awaitPromise: true,
      userGesture: true
    }
    if (resolvedFrame?.contextId) params.contextId = resolvedFrame.contextId
    const result = (await target.cdp.send('Runtime.evaluate', params, page.sessionId)) as {
      result: { value?: T; objectId?: string; subtype?: string; type?: string; description?: string }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }
    if (result.exceptionDetails)
      throw problem(
        'EVAL_ERROR',
        clip(
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '脚本执行失败',
          600
        )
      )
    return result.result
  }
  const callOn = async <T = unknown>(
    target: Session,
    page: Page,
    objectId: string,
    fn: string,
    args: unknown[] = [],
    byValue = true
  ) => {
    const result = (await target.cdp.send(
      'Runtime.callFunctionOn',
      {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((value) => ({ value })),
        returnByValue: byValue,
        awaitPromise: true,
        userGesture: true
      },
      page.sessionId
    )) as {
      result: { value?: T; objectId?: string }
      exceptionDetails?: { text?: string }
    }
    if (result.exceptionDetails)
      throw problem('EVAL_ERROR', clip(result.exceptionDetails.text ?? '页面脚本失败', 300))
    return (byValue ? result.result.value : result.result.objectId) as T
  }

  const resolve = async (pageId: string | undefined, spec: Target & { frame?: string }) => {
    const { session: target, page } = await requirePage(pageId)
    let objectId: string | undefined
    if (spec.ref) {
      const match = /^e(\d+)$/.exec(spec.ref)
      if (!match) throw problem('INVALID_REF', 'ref 应来自 page_snapshot，例如 e123。')
      const node = (await target.cdp
        .send('DOM.resolveNode', { backendNodeId: Number(match[1]) }, page.sessionId)
        .catch(() => undefined)) as { object?: { objectId?: string } } | undefined
      objectId = node?.object?.objectId
      if (!objectId) throw problem('STALE_REF', '元素已不在页面上，请重新调用 page_snapshot。')
    } else if (spec.selector) {
      const result = await evaluate(
        page.targetId,
        '(' + queryDeep + ')(' + JSON.stringify(spec.selector) + ')',
        false,
        spec.frame
      )
      objectId = result.objectId
    } else if (spec.text) {
      const result = await evaluate(
        page.targetId,
        '(' + findByText + ')(' + JSON.stringify(spec.text) + ',' + Boolean(spec.exact) + ')',
        false,
        spec.frame
      )
      objectId = result.objectId
    } else throw problem('INVALID_INPUT', '请提供 ref、selector 或 text 之一。')
    if (!objectId) throw problem('NOT_FOUND', '页面上找不到匹配的元素。')
    return { target, page, objectId }
  }

  const center = async (target: Session, page: Page, objectId: string) => {
    await callOn(target, page, objectId, 'function(){this.scrollIntoView({block:"center",inline:"center"})}')
    const { quads } = (await target.cdp
      .send('DOM.getContentQuads', { objectId }, page.sessionId)
      .catch(() => ({ quads: [] }))) as { quads: number[][] }
    const quad = quads.find((item) => Math.abs((item[2] - item[0]) * (item[5] - item[1])) > 1)
    if (!quad) throw problem('NOT_VISIBLE', '元素不可见或尺寸为 0。')
    return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }
  }

  const click = async (
    input: Target & {
      page?: string
      frame?: string
      force?: boolean
      button?: 'left' | 'right' | 'middle'
      clickCount?: number
    }
  ) => {
    const { target, page, objectId } = await resolve(input.page, input)
    const point = await center(target, page, objectId)
    if (!input.force) {
      const covered = await callOn<string | null>(target, page, objectId, hitTest, [point.x, point.y])
      if (covered)
        throw problem(
          'COVERED',
          '目标被其他元素遮挡：' + covered + '。可先关闭弹窗或遮罩，确认无误时传 force。'
        )
    }
    const send = sendTo(target, page)
    const button = input.button ?? 'left'
    const clickCount = input.clickCount ?? 1
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
    for (let i = 1; i <= clickCount; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: point.x,
        y: point.y,
        button,
        buttons: 1,
        clickCount: i
      })
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: point.x,
        y: point.y,
        button,
        buttons: 0,
        clickCount: i
      })
    }
    const element = await callOn<string>(target, page, objectId, describeElement).catch(() => '')
    return { clicked: element, x: Math.round(point.x), y: Math.round(point.y) }
  }

  const fill = async (input: Target & { page?: string; frame?: string; value: string }) => {
    const { target, page, objectId } = await resolve(input.page, input)
    const send = sendTo(target, page)
    const prepared = await callOn<{ kind: string; checked?: boolean; value?: string }>(
      target,
      page,
      objectId,
      prepareFill,
      [input.value]
    )
    if (prepared.kind === 'missing-option') throw problem('NOT_FOUND', '下拉框中没有该选项。')
    if (prepared.kind === 'select') return { filled: 'select', value: prepared.value }
    if (prepared.kind === 'toggle') {
      const want = !['false', '0', 'off', ''].includes(input.value.toLowerCase())
      if (want !== prepared.checked) await click({ ...input, force: true })
      return { filled: 'toggle', checked: want }
    }
    if (prepared.kind === 'other')
      throw problem('NOT_EDITABLE', '目标不是输入框、文本域、下拉框或可编辑区域。')
    if (input.value) await send('Input.insertText', { text: input.value })
    else {
      await send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Delete',
        code: 'Delete',
        windowsVirtualKeyCode: 46
      })
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Delete',
        code: 'Delete',
        windowsVirtualKeyCode: 46
      })
    }
    if (prepared.kind === 'input') {
      const ok = await callOn<boolean>(target, page, objectId, forceValue, [input.value])
      if (!ok) throw problem('FILL_FAILED', '输入框未接受该值，可能有格式限制。')
    }
    return { filled: prepared.kind }
  }

  const press = async (input: Partial<Target> & { page?: string; frame?: string; key: string }) => {
    let target: Session
    let page: Page
    if (input.ref || input.selector || input.text) {
      const found = await resolve(input.page, input)
      ;({ target, page } = found)
      await callOn(target, page, found.objectId, 'function(){this.focus()}')
    } else ({ session: target, page } = await requirePage(input.page))
    const send = sendTo(target, page)
    for (const combo of input.key.split(/\s+/).filter(Boolean).slice(0, 20)) {
      const key = parseKey(combo)
      await send('Input.dispatchKeyEvent', { ...key, type: key.text ? 'keyDown' : 'rawKeyDown' })
      await send('Input.dispatchKeyEvent', { ...key, type: 'keyUp', text: undefined })
    }
    return { pressed: input.key }
  }

  const hover = async (input: Target & { page?: string; frame?: string }) => {
    const { target, page, objectId } = await resolve(input.page, input)
    const point = await center(target, page, objectId)
    await sendTo(target, page)('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
    const element = await callOn<string>(target, page, objectId, describeElement).catch(() => '')
    return { hovered: element, x: Math.round(point.x), y: Math.round(point.y) }
  }

  const drag = async (input: {
    page?: string
    frame?: string
    from: Target
    to?: Target
    dx?: number
    dy?: number
    steps?: number
  }) => {
    const source = await resolve(input.page, { ...input.from, frame: input.frame })
    const { target, page } = source
    const start = await center(target, page, source.objectId)
    let end: { x: number; y: number }
    if (input.to) {
      const dest = await resolve(page.targetId, { ...input.to, frame: input.frame })
      end = await center(target, page, dest.objectId)
    } else if (input.dx !== undefined || input.dy !== undefined) {
      end = { x: start.x + (input.dx ?? 0), y: start.y + (input.dy ?? 0) }
    } else {
      throw problem('INVALID_INPUT', '请提供目标元素 to 或拖拽偏移量 dx / dy。')
    }
    const send = sendTo(target, page)
    const steps = Math.min(40, Math.max(2, input.steps ?? 10))
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y })
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: start.x,
      y: start.y,
      button: 'left',
      buttons: 1,
      clickCount: 1
    })
    for (let i = 1; i <= steps; i++) {
      const ratio = i / steps
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio,
        button: 'left',
        buttons: 1
      })
      await delay(16)
    }
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: end.x,
      y: end.y,
      button: 'left',
      buttons: 0,
      clickCount: 1
    })
    const element = await callOn<string>(target, page, source.objectId, describeElement).catch(() => '')
    return {
      dragged: element,
      from: { x: Math.round(start.x), y: Math.round(start.y) },
      to: { x: Math.round(end.x), y: Math.round(end.y) }
    }
  }

  const scroll = async (
    input: Partial<Target> & {
      page?: string
      frame?: string
      dx?: number
      dy?: number
      position?: 'top' | 'bottom' | 'intoView'
    }
  ) => {
    const hasTarget = Boolean(input.ref || input.selector || input.text)
    if (hasTarget) {
      const { target, page, objectId } = await resolve(input.page, input)
      return callOn<{ scrollX: number; scrollY: number; maxScrollX: number; maxScrollY: number }>(
        target,
        page,
        objectId,
        scrollElement,
        [input.dx ?? 0, input.dy ?? 0, input.position ?? '']
      )
    }
    const result = await evaluate<{
      scrollX: number
      scrollY: number
      maxScrollX: number
      maxScrollY: number
    }>(
      input.page,
      '(' +
        scrollElement +
        ').call(document.scrollingElement || document.documentElement,' +
        JSON.stringify(input.dx ?? 0) +
        ',' +
        JSON.stringify(input.dy ?? 0) +
        ',' +
        JSON.stringify(input.position ?? '') +
        ')',
      true,
      input.frame
    )
    return result.value
  }

  const upload = async (input: Target & { page?: string; frame?: string; files: string[] }) => {
    const resolved: string[] = []
    for (const file of input.files) {
      const full = resolvePath(file)
      const info = await stat(full).catch(() => undefined)
      if (!info) throw problem('FILE_NOT_FOUND', '找不到要上传的文件：' + file)
      if (!info.isFile()) throw problem('INVALID_FILE', '上传路径必须是文件：' + file)
      resolved.push(full)
    }
    const { target, page, objectId } = await resolve(input.page, input)
    const fileInputId = await callOn<string | undefined>(target, page, objectId, resolveFileInput, [], false)
    if (!fileInputId)
      throw problem(
        'NOT_FILE_INPUT',
        '找不到对应的 <input type="file">，请定位到文件输入框或其外层上传容器。'
      )
    await sendTo(target, page)('DOM.setFileInputFiles', { files: resolved, objectId: fileInputId })
    return { uploaded: resolved.map((item) => basename(item)), count: resolved.length }
  }

  const frames = async (input: { page?: string }) => {
    const { session: target, page } = await requirePage(input.page)
    return { page: page.targetId, items: await listFrames(target, page) }
  }

  const snapshot = async (input: {
    page?: string
    frame?: string
    interactiveOnly?: boolean
    maxNodes?: number
  }) => {
    const { session: target, page } = await requirePage(input.page)
    const maxNodes = Math.min(input.maxNodes ?? 300, limit.snapshotNodes)
    const interactiveOnly = input.interactiveOnly ?? false
    const resolvedFrame = await resolveFrame(target, page, input.frame)
    const { nodes } = (await target.cdp.send(
      'Accessibility.getFullAXTree',
      resolvedFrame ? { frameId: resolvedFrame.frameId } : {},
      page.sessionId
    )) as { nodes: AxNode[] }
    const tree = formatTree(nodes, { maxNodes, interactiveOnly })
    const parts = tree.text ? [tree.text] : []
    let totalNodes = tree.nodes
    let truncated = tree.truncated
    if (!resolvedFrame && !truncated) {
      const allFrames = await listFrames(target, page).catch(() => [])
      for (const child of allFrames.filter((item) => !item.isMain)) {
        const remaining = maxNodes - totalNodes
        if (remaining <= 0) {
          truncated = true
          break
        }
        const childAx = (await target.cdp
          .send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree', { frameId: child.id }, page.sessionId)
          .catch(() => undefined)) as { nodes: AxNode[] } | undefined
        if (!childAx?.nodes?.length) continue
        const sub = formatTree(childAx.nodes, { maxNodes: remaining, interactiveOnly })
        if (!sub.text) continue
        parts.push('[iframe ' + (child.name || child.url || child.id) + ']\n' + sub.text)
        totalNodes += sub.nodes
        if (sub.truncated) truncated = true
      }
    }
    return {
      page: page.targetId,
      url: page.url.split('#')[0].slice(0, 512),
      title: clip(page.title, 120),
      dialog: page.dialog,
      text: parts.join('\n'),
      nodes: totalNodes,
      truncated
    }
  }

  const waitFor = async (
    input: {
      page?: string
      frame?: string
      selector?: string
      text?: string
      url?: string
      gone?: boolean
      load?: boolean
      networkIdle?: boolean
      timeoutMs?: number
    },
    signal?: AbortSignal
  ) => {
    const timeout = Math.min(input.timeoutMs ?? 10_000, limit.waitMs)
    const deadline = Date.now() + timeout
    const { page } = await requirePage(input.page)
    const probe = async () => {
      if (input.url && !page.url.includes(input.url)) return false
      if (input.load) {
        const ready = await evaluate<string>(page.targetId, 'document.readyState', true, input.frame).catch(
          () => ({ value: 'loading' })
        )
        if (ready.value !== 'complete') return false
      }
      if (input.networkIdle && (page.recorder.inflight > 0 || Date.now() - page.recorder.lastActivity < 500))
        return false
      if (input.selector || input.text) {
        const expression = input.selector
          ? '(() => { const el = (' +
            queryDeep +
            ')(' +
            JSON.stringify(input.selector) +
            '); return !!el && el.getClientRects().length > 0 })()'
          : '!!(' + findByText + ')(' + JSON.stringify(input.text) + ', false)'
        const found = await evaluate<boolean>(page.targetId, expression, true, input.frame).catch(() => ({
          value: false
        }))
        if (Boolean(found.value) === Boolean(input.gone)) return false
      }
      return true
    }
    while (true) {
      if (signal?.aborted) throw problem('CANCELLED', '等待已取消。')
      if (await probe())
        return {
          matched: true,
          waitedMs: timeout - (deadline - Date.now()),
          url: page.url.split('#')[0]
        }
      if (Date.now() >= deadline) throw problem('WAIT_TIMEOUT', '在 ' + timeout + ' ms 内未满足等待条件。')
      await delay(150)
    }
  }

  const navigate = async (input: {
    page?: string
    url?: string
    action?: 'goto' | 'reload' | 'back' | 'forward'
    timeoutMs?: number
  }) => {
    const { session: target, page } = await requirePage(input.page)
    const send = sendTo(target, page)
    const action = input.action ?? 'goto'
    const before = page.loads
    const previous = page.loaderId
    let expected: string | undefined
    if (action === 'goto') {
      if (!input.url) throw problem('INVALID_INPUT', '请提供 url。')
      const url = URL.parse(input.url)
      if (!url || !['http:', 'https:'].includes(url.protocol))
        throw problem('INVALID_URL', '只能打开 HTTP 或 HTTPS 地址。')
      const result = (await send('Page.navigate', { url: url.href })) as {
        errorText?: string
        loaderId?: string
      }
      if (result.errorText) throw problem('NAVIGATE_FAILED', '打开失败：' + result.errorText)
      expected = result.loaderId
    } else if (action === 'reload') await send('Page.reload', {})
    else {
      const history = (await send('Page.getNavigationHistory')) as {
        currentIndex: number
        entries: { id: number }[]
      }
      const entry = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)]
      if (!entry) throw problem('NO_HISTORY', action === 'back' ? '没有可后退的页面。' : '没有可前进的页面。')
      await send('Page.navigateToHistoryEntry', { entryId: entry.id })
    }
    // 跨文档导航按新 loaderId 的 load 事件判断，同文档跳转按 navigatedWithinDocument 判断。
    // 旧文档的 readyState 和迟到的 load 事件都不能作为完成依据。
    const done = () =>
      expected
        ? page.loaderId === expected && page.loaded
        : (page.loaderId !== previous && page.loaded) || page.loads > before
    const deadline = Date.now() + Math.min(input.timeoutMs ?? 15_000, limit.waitMs)
    while (!done() && Date.now() < deadline && target.pages.has(page.targetId)) await delay(100)
    return {
      loaded: done(),
      page: page.targetId,
      url: page.url.split('#')[0].slice(0, 512),
      title: clip(page.title, 120)
    }
  }

  const screenshot = async (
    input: Target & {
      page?: string
      fullPage?: boolean
      format?: 'png' | 'jpeg'
      quality?: number
      inline?: boolean
    }
  ) => {
    const { session: target, page } = await requirePage(input.page)
    const send = sendTo(target, page)
    const format = input.format ?? 'png'
    const params: Record<string, unknown> = { format }
    if (format === 'jpeg') params.quality = input.quality ?? 70
    if (input.ref || input.selector || input.text) {
      const found = await resolve(page.targetId, input)
      await center(target, page, found.objectId)
      const box = await callOn<{ x: number; y: number; width: number; height: number }>(
        target,
        page,
        found.objectId,
        'function(){const r=this.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height}}'
      )
      params.clip = { ...box, scale: 1 }
      params.captureBeyondViewport = true
    } else if (input.fullPage) {
      const metrics = (await send('Page.getLayoutMetrics')) as {
        cssContentSize: { width: number; height: number }
      }
      params.clip = {
        x: 0,
        y: 0,
        width: metrics.cssContentSize.width,
        height: Math.min(metrics.cssContentSize.height, 16_000),
        scale: 1
      }
      params.captureBeyondViewport = true
    }
    const { data } = (await send('Page.captureScreenshot', params)) as { data: string }
    const bytes = Buffer.from(data, 'base64')
    await mkdir(shotsDir, { recursive: true })
    const name =
      new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(3).toString('hex') + '.' + format
    const path = join(shotsDir, name)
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
    page?: string
    level?: Level | 'all'
    afterSeq?: number
    search?: string
    limit?: number
  }) => {
    const level = input.level ?? 'all'
    const term = input.search?.toLowerCase()
    const items = logs.filter(
      (item) =>
        (!input.page || item.pageId.startsWith(input.page)) &&
        (level === 'all' || item.level === level) &&
        (!input.afterSeq || item.seq > input.afterSeq) &&
        (!term || item.text.toLowerCase().includes(term))
    )
    return { total: items.length, lastSeq: consoleSeq, items: items.slice(-(input.limit ?? 50)) }
  }

  const evalScript = async (input: { page?: string; frame?: string; expression: string }) => {
    const result = await evaluate(input.page, input.expression, true, input.frame)
    const text =
      result.value === undefined
        ? (result.description ?? result.type ?? 'undefined')
        : JSON.stringify(result.value)
    return { type: result.type, value: clip(text ?? 'undefined', 64 * 1024) }
  }

  const viewport = async (input: {
    page?: string
    width?: number
    height?: number
    deviceScaleFactor?: number
    mobile?: boolean
    userAgent?: string
    reset?: boolean
  }) => {
    const { session: target, page } = await requirePage(input.page)
    const send = sendTo(target, page)
    if (input.reset) {
      await send('Emulation.clearDeviceMetricsOverride')
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => undefined)
      return { reset: true }
    }
    if (!input.width || !input.height) throw problem('INVALID_INPUT', '请提供 width 和 height，或传 reset。')
    await send('Emulation.setDeviceMetricsOverride', {
      width: input.width,
      height: input.height,
      deviceScaleFactor: input.deviceScaleFactor ?? 1,
      mobile: input.mobile ?? false
    })
    await send('Emulation.setTouchEmulationEnabled', { enabled: input.mobile ?? false })
    if (input.userAgent) await send('Emulation.setUserAgentOverride', { userAgent: input.userAgent })
    return { width: input.width, height: input.height, mobile: input.mobile ?? false }
  }

  /** Cookie 返回元数据与值。 */
  const cookies = async (input: {
    page?: string
    action: 'list' | 'delete' | 'clear'
    urls?: string[]
    name?: string
    domain?: string
  }) => {
    const { session: target, page } = await requirePage(input.page)
    const send = sendTo(target, page)
    if (input.action === 'clear') {
      await send('Network.clearBrowserCookies')
      return { cleared: true }
    }
    const { cookies: list } = (await send(
      'Network.getCookies',
      input.urls?.length ? { urls: input.urls } : {}
    )) as {
      cookies: {
        name: string
        value: string
        domain: string
        path: string
        expires: number
        httpOnly: boolean
        secure: boolean
        sameSite?: string
        session: boolean
      }[]
    }
    const selected = list.filter(
      (item) =>
        (!input.name || item.name === input.name) && (!input.domain || item.domain.endsWith(input.domain))
    )
    if (input.action === 'delete') {
      if (!input.name) throw problem('INVALID_INPUT', '删除 Cookie 需要提供 name。')
      for (const item of selected)
        await send('Network.deleteCookies', { name: item.name, domain: item.domain, path: item.path })
      return { deleted: selected.length }
    }
    return {
      total: selected.length,
      items: selected.slice(0, 200).map(({ expires, session: isSession, ...rest }) => ({
        ...rest,
        expires: isSession ? null : Math.round(expires * 1000)
      }))
    }
  }

  const dialog = async (input: { page?: string; accept: boolean; promptText?: string }) => {
    const { session: target, page } = await requirePage(input.page)
    if (!page.dialog) throw problem('NO_DIALOG', '当前页面没有打开的对话框。')
    await target.cdp.send(
      'Page.handleJavaScriptDialog',
      { accept: input.accept, promptText: input.promptText },
      page.sessionId
    )
    return { handled: page.dialog.type, accepted: input.accept }
  }

  const tabs = async (input: { action: 'list' | 'select' | 'new' | 'close'; id?: string; url?: string }) => {
    const target = requireSession()
    if (input.action === 'new') {
      const url = input.url ? URL.parse(input.url) : undefined
      if (input.url && (!url || !['http:', 'https:'].includes(url.protocol)))
        throw problem('INVALID_URL', '只能打开 HTTP 或 HTTPS 地址。')
      const { targetId } = (await target.cdp.send('Target.createTarget', { url: 'about:blank' })) as {
        targetId: string
      }
      for (let i = 0; i < 30 && !target.pages.has(targetId); i++) await delay(100)
      target.activeId = targetId
      if (url) await navigate({ page: targetId, url: url.href })
    } else if (input.action === 'select' || input.action === 'close') {
      const { page } = await requirePage(input.id)
      if (input.action === 'select') {
        target.activeId = page.targetId
        await target.cdp.send('Target.activateTarget', { targetId: page.targetId })
      } else await target.cdp.send('Target.closeTarget', { targetId: page.targetId })
    }
    options.onChange()
    return state()
  }

  const profiles = async () => {
    const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
    const items = await Promise.all(
      entries
        .filter((item) => item.isDirectory() && profileName.test(item.name))
        .map(async (item) => ({
          name: item.name,
          lastUsed: (await stat(join(profilesDir, item.name)).catch(() => undefined))?.mtimeMs,
          running: session?.profile === item.name
        }))
    )
    return { directory: profilesDir, items }
  }

  const clearProfile = async (name: string) => {
    if (!profileName.test(name))
      throw problem('INVALID_PROFILE', '资料名只能包含字母、数字、下划线和短横线。')
    if (session?.profile === name) throw problem('PROFILE_IN_USE', '请先关闭使用该资料的调试浏览器。')
    await clearEmbeddedProfile(name).catch(() => undefined)
    const folders = (await readdir(profilesDir).catch(() => [])).filter(
      (item) => item === name || item.startsWith(name + '.')
    )
    for (const item of folders)
      await rm(join(profilesDir, item), { recursive: true, force: true, maxRetries: 3 })
    return { cleared: name }
  }

  /** 读取当前会话的所有 Cookie（含 HttpOnly）与当前页 Storage。 */
  const exportSessionState = async (target: Session) => {
    let cookies: SyncCookie[] = []
    if (target.embedded) {
      const list = await target.embedded.session.cookies.get({}).catch(() => [])
      cookies = fromElectronCookies(list)
    } else {
      const activePage = target.activeId ? target.pages.get(target.activeId) : [...target.pages.values()][0]
      cookies = await readCookiesFromCdp(target.cdp, activePage?.sessionId)
    }
    const activePage = target.activeId ? target.pages.get(target.activeId) : [...target.pages.values()][0]
    const storage = activePage ? await captureOriginStorage(target.cdp, activePage.sessionId) : undefined
    const rawUrl = activePage?.url ?? ''
    const activeHttpUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined
    return { cookies, storage, activeHttpUrl }
  }

  /** 将 Cookie 注入目标会话。 */
  const importCookiesToSession = async (target: Session, cookies: SyncCookie[]) => {
    if (!cookies.length) return 0
    if (target.embedded) {
      let count = 0
      for (const item of cookies) {
        const ok = await target.embedded.session.cookies
          .set(toElectronCookieDetails(item))
          .then(() => true)
          .catch(() => false)
        if (ok) count++
      }
      return count
    }
    const activePage = target.activeId ? target.pages.get(target.activeId) : [...target.pages.values()][0]
    return writeCookiesToCdp(target.cdp, cookies, activePage?.sessionId)
  }

  /** 在内置 Chromium 与本机浏览器之间无缝切换，自动迁移全部 Cookie 与当前页 Storage。 */
  const switchEngine = async (input: {
    target: 'embedded' | 'external'
    channel?: Channel
    proxyPort?: number
  }) => {
    const current = session
    const profile = current?.profile ?? 'default'
    const proxyPort = input.proxyPort ?? current?.proxyPort
    const bypass = current?.bypass ?? []
    if (current && current.engine === input.target) {
      await show()
      return { cookies: 0, storage: false, name: current.name, state: state() }
    }
    // 先确认目标浏览器存在，找不到时保留当前会话。
    if (input.target === 'external') findBrowser(input.channel ?? 'external', await getDefaultPath())
    const exported = current
      ? await exportSessionState(current)
      : { cookies: [], storage: undefined, activeHttpUrl: undefined }
    if (current) await close()

    const channel: LaunchChannel =
      input.target === 'embedded'
        ? 'embedded'
        : !input.channel || input.channel === 'auto'
          ? 'external'
          : input.channel

    // 先不传 startUrl 启动目标内核，确保 Cookie 先注入再打开页面，避免首次请求因未带登录态被重定向到登录页
    await launch({
      profile,
      channel,
      proxyPort,
      bypass,
      width: 1280,
      height: 860
    })
    const next = requireSession()
    const syncedCookies = await importCookiesToSession(next, exported.cookies)
    let syncedStorage = false
    const targetUrl = exported.storage?.url ?? exported.activeHttpUrl
    if (targetUrl) {
      const firstPage = next.activeId ? next.pages.get(next.activeId) : [...next.pages.values()][0]
      if (firstPage) {
        await navigate({ page: firstPage.targetId, url: targetUrl }).catch(() => undefined)
        if (exported.storage) {
          syncedStorage = await applyOriginStorage(next.cdp, firstPage.sessionId, exported.storage)
          if (syncedStorage) {
            await navigate({ page: firstPage.targetId, action: 'reload' }).catch(() => undefined)
          }
        }
      }
    }
    return { cookies: syncedCookies, storage: syncedStorage, name: next.name, state: state() }
  }

  const refreshProxy = async () => {
    const target = session
    if (!target?.embedded || !target.proxyPort) return
    const pacInfo = options.getPacInfo ? await options.getPacInfo(target.proxyPort) : undefined
    target.upstreamProxy = pacInfo?.upstreamProxy ?? null
    await target.embedded.refreshProxy({
      proxyPort: target.proxyPort,
      pacUrl: pacInfo?.pacUrl,
      bypass: target.bypass
    })
    options.onChange()
  }

  const still = async (surface: Surface) => (await session?.embedded?.still(surface)) ?? null

  const setViewport = (surface: Surface, visible: boolean, bounds?: Bounds) => {
    session?.embedded?.setViewport(surface, visible, bounds)
  }

  const detach = async () => {
    const target = requireSession()
    if (!target.embedded) throw problem('NOT_EMBEDDED', '现在已经是本机浏览器。')
    await target.embedded.detach()
  }

  const dock = () => {
    session?.embedded?.dock()
  }

  const uiControl = async (
    action: 'back' | 'forward' | 'reload' | 'devTools' | 'newTab' | 'selectTab' | 'closeTab' | 'navigate',
    value?: string
  ) => {
    const target = requireSession()
    if (!target.embedded) {
      if (action === 'navigate' && value) {
        const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value.trim())
          ? value.trim()
          : 'https://' + value.trim()
        await navigate({ url: normalized })
      } else if (action === 'newTab') {
        await tabs({ action: 'new', url: value })
      } else if (action === 'selectTab' && value) {
        await tabs({ action: 'select', id: value })
      } else if (action === 'closeTab' && value) {
        await tabs({ action: 'close', id: value })
      } else if (action === 'reload') {
        await navigate({ action: 'reload' })
      } else if (action === 'back') {
        await navigate({ action: 'back' })
      } else if (action === 'forward') {
        await navigate({ action: 'forward' })
      }
      return
    }
    switch (action) {
      case 'back':
        target.embedded.goBack()
        break
      case 'forward':
        target.embedded.goForward()
        break
      case 'reload':
        target.embedded.reload()
        break
      case 'devTools':
        target.embedded.toggleDevTools()
        break
      case 'newTab':
        await target.embedded.createTab(value)
        break
      case 'selectTab':
        if (value) target.embedded.activateTab(value)
        break
      case 'closeTab':
        if (value) target.embedded.closeTab(value)
        break
      case 'navigate':
        if (value) await target.embedded.navigateActive(value)
        break
    }
  }

  return {
    launch,
    browsers,
    show,
    close,
    state,
    switchEngine,
    refreshProxy,
    setViewport,
    still,
    detach,
    dock,
    uiControl,
    snapshot,
    frames,
    click,
    fill,
    press,
    hover,
    drag,
    scroll,
    upload,
    waitFor,
    navigate,
    screenshot,
    readConsole,
    evalScript,
    viewport,
    cookies,
    dialog,
    tabs,
    profiles,
    clearProfile,
    mocks: {
      add: (input: MockInput) => mocks.add(input),
      remove: (ids?: string[]) => mocks.remove(ids),
      list: () => mocks.list()
    },
    get running() {
      return Boolean(session)
    },
    dispose: () => {
      mocks.dispose()
      const target = session
      if (target) {
        if (target.embedded) {
          target.embedded.close()
        } else {
          target.cdp.send('Browser.close', {}, undefined, 1000).catch(() => undefined)
          const child = target.child
          if (child) {
            setTimeout(() => {
              if (child.exitCode === null) child.kill()
            }, 1500).unref()
          }
        }
        cleanup(target)
      }
    }
  }
}

export type ManagedBrowser = ReturnType<typeof createManagedBrowser>
export { createManagedBrowser }
