/** 诊断工具共享当前工作台的规则、会话记录和用户选定范围。 */
import { createBreaks } from '../debug/break'
import { overlaps } from '../engine/save'
import { archive, restore } from '../debug/archive'
import { replay, compose } from '../debug/compose'
import type { DebugCommand, DebugResult } from '@/module/debug'
/** 协调本机代理、调试浏览器与手机接入的生命周期。 */
import type { DetailSide } from '@/type/traffic'
import { limit } from '@/config/limit'
import type { ExportFile } from '@/main/lib/export'
import type { Destination } from '@/module/export'
import { problem, getErrorCode } from '@/main/lib/result'
import { createCapture } from '@/main/module/capture'
import {
  createCertCheck,
  listBrowsers,
  createPhoneAgent,
  createPhonePorts,
  createPhoneDevTools,
  createUsbInspector,
  createUsbAuto,
  createUsbMobile,
  getAddresses,
  readSystemProxy,
  type UsbInspectEvent
} from '@/main/module/mobile'
import type { BrowserWindow } from 'electron'
import { createCertificateService, type CertificatePlatform } from '@/main/module/certificate'
import { createSystemProxy, type SystemPlatform } from '@/main/module/system'
import { checkTargets } from '@/main/module/system/targets'
import { createPac, openProxy, pickUpstream } from '@/main/module/proxy'
import { createRuleService } from '@/main/module/rule'
import { createManagedBrowser } from '@/main/module/managed'
import { createTraces } from '@/main/module/trace'
import type { TraceCommand } from '@/module/trace'
import { join } from 'node:path'
import { getRuleSites } from '@/module/https'
import type { Command, Snapshot, Update } from '@/module/workbench'

type Options = {
  system: SystemPlatform
  certificate: CertificatePlatform
  settingsPath: string
  legacyPath?: string
  firstPath?: string
  previousPath?: string
  getMaximized: () => boolean
  onChange: (snapshot: Update) => void
  openProject: (url: string) => Promise<void>
  openExtension: () => Promise<void>
  exportFile: ExportFile
  /** 返回要新建的文件夹路径 */
  pickFolder: (destination: Destination) => Promise<string>
  openFolder: (path: string) => Promise<void>
  getMainWindow?: () => BrowserWindow | undefined
  onRegisterWindow?: (win: BrowserWindow) => () => void
  onRequestMainTab?: () => void
  getDefaultBrowser?: () => Promise<string>
  onUsbEvent?: (event: UsbInspectEvent) => void
}

/** 创建桌面工作台。 */
const createWorkbench = async (options: Options) => {
  const settings = await createRuleService(
    options.settingsPath,
    options.legacyPath,
    options.previousPath,
    options.firstPath
  )
  let proxy: Awaited<ReturnType<typeof openProxy>> | undefined
  let notice = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let isDisposed = false
  let isBusy = false
  let addresses = getAddresses()
  const emptyEdits: Snapshot['responseEdits'] = []
  let lastEdits: Snapshot['responseEdits'] | undefined
  let lastRules: Snapshot['rules'] | undefined

  let browserPacManual: import('@/main/module/proxy').ManualRoute | undefined
  let browserPacRevision = 1

  const summarizeManaged = () => {
    const state = external.state()
    return state.running
      ? {
          profile: state.profile,
          engine: state.engine,
          channel: state.channel,
          docked: state.docked,
          pages: state.pages.length,
          activePage: state.activePage,
          tabs: state.pages.map((p) => ({
            id: p.id,
            url: p.url,
            title: p.title,
            active: p.active,
            canGoBack: p.canGoBack,
            canGoForward: p.canGoForward,
            isLoading: p.isLoading,
            isDevToolsOpen: p.isDevToolsOpen
          })),
          proxyPort: state.proxyPort,
          upstreamProxy: state.upstreamProxy,
          mocks: state.mocks
        }
      : null
  }

  /** 生成轻量快照，正文通过独立接口查询。 */
  const snapshot = (): Snapshot => ({
    isMaximized: options.getMaximized(),
    https: certificate.snapshot(),
    responseEdits: proxy?.edits.snapshot() ?? emptyEdits,
    profiles: settings.profiles,
    activeId: settings.activeId,
    proxy: {
      pending: breaks.state().pending.length,
      system: system.state,
      port: proxy?.port ?? settings.port,
      isRunning: Boolean(proxy),
      extension: proxy?.getExtension() ?? null,
      isRecordingAll: settings.isRecordingAll,
      isWatchingPages: settings.isWatchingPages
    },
    ruleRevision: settings.ruleRevision,
    ruleText: settings.ruleText,
    ruleIssues: settings.ruleIssues,
    rules: settings.getRules(),
    overrides: settings.overrides.map(({ id, label, expiresAt, rules }) => ({
      id,
      label,
      expiresAt,
      count: rules.length
    })),
    requests: capture.getRequests(),
    trace: traces.state,
    managed: external.running ? summarizeManaged() : null,
    isPaused: capture.isPaused,
    addresses,
    usb: usb.active,
    notice: notice || settings.warning
  })

  /** 合并短时间内到达的网络事件。 */
  const schedule = () => {
    if (isDisposed || timer) return
    timer = setTimeout(() => {
      timer = undefined
      const { rules, ruleText, responseEdits, ...current } = snapshot()
      const update: Update = current
      if (rules !== lastRules) {
        update.rules = lastRules = rules
        update.ruleText = ruleText
      }
      if (responseEdits !== lastEdits) update.responseEdits = lastEdits = responseEdits
      options.onChange(update)
    }, limit.refreshMs)
  }

  const capture = createCapture(schedule)
  const traces = createTraces({
    directory: join(options.system.directory, 'recordings'),
    capture,
    onChange: schedule,
    onNotice: (text) => notify(text)
  })
  const breaks = createBreaks(schedule)
  const usb = createUsbMobile({
    onChange: schedule,
    getSystemManual: () => system.manual,
    getProxyPort: () => proxy?.port ?? settings.port,
    openEntry: async () => proxy?.openPhone()
  })
  const usbAuto = await createUsbAuto({
    path: join(options.system.directory, 'usb-phones.json'),
    usb,
    getProxyPort: () => proxy?.port,
    onNotice: (text) => notify(text)
  })
  const devTools = createPhoneDevTools({
    getMainWindow: () => options.getMainWindow?.(),
    onPicking: (isPicking) => options.onUsbEvent?.({ type: 'picking', isPicking })
  })
  const usbInspector = createUsbInspector({
    getAdb: usb.requireAdb,
    capture,
    traces,
    onEvent: (event) => {
      if (event.type === 'state' && event.state.mode !== 'cdp') devTools.close()
      options.onUsbEvent?.(event)
    }
  })
  const phonePorts = createPhonePorts({
    runAdb: usb.runAdb,
    isUsed: (serial, port) =>
      usb.active?.serial === serial &&
      [usb.active.phoneProxyPort, ...usb.active.forwardedPorts].includes(port)
  })
  const certCheck = createCertCheck({ runAdb: usb.runAdb, issue: () => certificate.issueCheck() })
  const phone = createPhoneAgent({
    ports: phonePorts,
    getStatus: usb.status,
    inspector: usbInspector,
    directory: join(options.system.directory, 'phone-screenshots')
  })
  const external = createManagedBrowser({
    capture,
    traces,
    directory: join(options.system.directory, 'managed-browser'),
    onChange: schedule,
    getMainWindow: options.getMainWindow,
    onRegisterWindow: options.onRegisterWindow,
    onRequestMainTab: options.onRequestMainTab,
    getDefaultBrowser: options.getDefaultBrowser,
    getPacInfo: async (proxyPort) => {
      const manual = system.manual ?? (await readSystemProxy(proxyPort))
      browserPacManual = manual
      if (!manual) return { pacUrl: undefined, upstreamProxy: null }
      browserPacRevision++
      return {
        pacUrl: 'http://127.0.0.1:' + proxyPort + '/browser.pac?v=' + browserPacRevision,
        upstreamProxy: manual.server
      }
    }
  })
  type ManagedLaunch = Omit<Parameters<typeof external.launch>[0], 'proxyPort'> & { useProxy: boolean }
  /** 托管浏览器默认使用当前代理规则，代理未运行时按已保存端口自动启动；直连模式只做页面调试。 */
  const launchManaged = async (input: ManagedLaunch) => {
    const { useProxy, ...rest } = input
    if (useProxy && !proxy) await startProxy()
    return external.launch({ ...rest, proxyPort: useProxy ? proxy?.port : undefined })
  }
  const managed = {
    ...external,
    launch: (input: ManagedLaunch) => exclusive(() => launchManaged(input))
  }
  let directory: string | undefined
  const debug = async (command: DebugCommand & { path?: string }): Promise<DebugResult> => {
    switch (command.kind) {
      case 'targets':
        return {
          targets: await checkTargets(
            options.system,
            settings.getEffectiveRules(),
            capture.getRequests(),
            proxy?.port ?? settings.port
          )
        }
      case 'plugin':
        if (command.remove) settings.engine.unload(command.remove)
        else if (command.path) await settings.engine.loadPlugin(command.path)
        settings.refreshPlugins()
        await certificate.syncRules()
        proxy?.refresh()
        await system.refresh()
        schedule()
        break
      case 'pages':
        return { pages: settings.engine.pages.inspect(command.id, command.highlight, command.clear) }
      case 'console':
        return { console: settings.engine.pages.read(command.after) }
      case 'directory': {
        const path = command.clear ? undefined : command.path
        const other = command.output ? directory : settings.engine.output?.root
        if (path && other && (await overlaps(path, other)))
          throw problem('DIRECTORY', '报文输出与资源映射需要使用互不包含的目录。')
        if (command.output) settings.engine.setOutput(path, command.original)
        else directory = path
        break
      }
      case 'break':
        breaks.set(command)
        break
      case 'release':
        breaks.release(command)
        break
      case 'frames': {
        const flow = capture.getFlow(command.id)
        if (command.stateOnly) return { flow }
        const frames = capture.getFrames(command.id)
        if (command.after === (frames.at(-1)?.seq ?? 0)) return { flow }
        const index = command.after ? frames.findIndex((item) => item.seq === command.after) : -1
        if (index < 0) return { frames, flow }
        return { frames: frames.slice(index + 1), appendFrames: true, flow }
      }
      case 'sendFrame':
        capture.sendFrame(command.id, command.message)
        return { flow: capture.getFlow(command.id) }
      case 'clearFrames':
        capture.clearFrames(command.id)
        return {}
      case 'flow':
        return { flow: capture.controlFlow(command.id, command.direction, command.mode) }
      case 'compose':
      case 'replay':
        return compose(
          command.kind === 'compose' ? command.input : await replay(capture, command.id),
          capture,
          settings.engine,
          settings.getEffectiveRules(),
          proxy?.port ?? 0,
          directory
        )
      case 'archive':
        return archive(capture, command.ids)
      case 'import':
        return restore(capture, command.data)
      case 'state': {
        // 切换 Wi-Fi 后网卡会变，查看状态时顺带更新。
        const next = getAddresses()
        if (JSON.stringify(next) !== JSON.stringify(addresses)) {
          addresses = next
          schedule()
        }
        break
      }
      case 'lan':
        if (!proxy) throw problem('NO_PROXY', '请先启动本机代理。')
        await proxy.startLan(command.address, certificate.publicRoot, certificate.issueCheck)
        break
      case 'usbStatus':
        return { usb: await usb.status() }
      case 'usbAdb':
        return { usb: await usb.setAdbPath(command.clear ? undefined : command.path) }
      case 'usbConnect': {
        if (!proxy) await startProxy()
        if (!proxy) throw problem('NO_PROXY', '无法启动本机代理，请检查代理端口设置。')
        if (command.syncSystemProxy && !system.state) {
          await system.enable(proxy.port)
        }
        const result = await usb.connect({
          serial: command.serial,
          proxyPort: proxy.port,
          extraPorts: command.extraPorts,
          syncPcProxy: command.syncPcProxy
        })
        await usbAuto.remember({
          serial: command.serial,
          syncPcProxy: command.syncPcProxy !== false,
          extraPorts: command.extraPorts ?? []
        })
        return { usb: result }
      }
      case 'usbDisconnect':
        // 用户主动断开后不再自动接入，下次手动开启时重新记住。
        if (usb.active) await usbAuto.forget(usb.active.serial)
        return { usb: await usb.disconnect() }
      case 'usbCert': {
        if (!certificate.snapshot().certificate) {
          await certificate.run({ kind: 'createRoot' })
        }
        const pushed = await usb.pushCertificate(command.serial, certificate.publicRoot())
        return { usb: await usb.status(), usbMessage: pushed.message }
      }
      case 'browsers':
        return { browsers: await external.browsers() }
      case 'usbBrowsers':
        return { usbBrowsers: await listBrowsers(usb.runAdb, command.serial) }
      case 'usbCertCheck':
        return { usbCertCheck: await certCheck.start(command.serial, command.browser) }
      case 'usbCertState':
        return { usbCertCheck: certCheck.state }
      case 'usbCertStop':
        await certCheck.stop()
        return {}
      case 'usbTargets': {
        const targets = await usbInspector.listTargets(command.serial)
        return {
          usbTargets: targets.map(({ id, socket, browser, title, url }) => ({
            id,
            socket,
            browser,
            title,
            url
          }))
        }
      }
      case 'usbFront':
        return { usbFront: await usbInspector.readFront(command.serial) }
      case 'usbAttach': {
        const res = await usbInspector.attachPage({
          serial: command.serial,
          socket: command.socket,
          targetId: command.targetId,
          captureNetwork: command.captureNetwork
        })
        return { usbInspect: res.state, usbLogs: res.logs }
      }
      case 'usbScreen': {
        const res = await usbInspector.startScreenMirror(command.serial)
        return { usbInspect: res.state, usbLogs: res.logs }
      }
      case 'usbScreenStop':
        usbInspector.stopScreen()
        return { usbInspect: usbInspector.state }
      case 'usbDetach':
        await usbInspector.detach()
        return { usbInspect: usbInspector.state }
      case 'usbNavigate':
        if (command.browser) {
          const usbAttached = await usbInspector.openIn(command.serial, command.url, command.browser)
          return { usbInspect: usbInspector.state, usbLogs: usbInspector.logs, usbAttached }
        }
        await usbInspector.navigate(command.serial, command.url)
        return { usbInspect: usbInspector.state }
      case 'usbReload':
        await usbInspector.reload()
        return { usbInspect: usbInspector.state }
      case 'usbProps':
        return command.getter
          ? { usbValue: await usbInspector.readGetter(command.id, command.getter) }
          : { usbProps: await usbInspector.readProps(command.id, command.range) }
      case 'usbEval': {
        const res = await usbInspector.evalCode(command.expression)
        return { usbEvalValue: res?.value, usbEvalError: res?.error }
      }
      case 'usbInput':
        await usbInspector.sendInput({
          serial: command.serial,
          kind: command.inputKind,
          x: command.x,
          y: command.y
        })
        return {}
      case 'usbDevTools': {
        const wsUrl = usbInspector.pageUrl
        if (command.bounds && wsUrl)
          await devTools.show({ wsUrl, isDark: Boolean(command.isDark), bounds: command.bounds })
        else devTools.hide()
        return {}
      }
      case 'usbDevToolsStill':
        return { usbStill: await devTools.still() }
      case 'usbNode':
        // 网页正在跳转或位置上没有元素时不标出。
        return { usbNode: await usbInspector.describeNode(command.x, command.y).catch(() => undefined) }
      case 'usbPick':
        await devTools.pick((await usbInspector.findNode(command.x, command.y)).id)
        return {}
      case 'usbConsoleClear':
        usbInspector.clearConsole()
        return {}
      case 'usbCaptureNet':
        await usbInspector.setCaptureNetwork(command.enabled)
        return { usbInspect: usbInspector.state }
      case 'usbInspectState':
        return { usbInspect: usbInspector.state, usbLogs: usbInspector.logs }
    }
    return {
      ...breaks.state(),
      directory,
      output: settings.engine.output?.root,
      plugins: settings.engine.plugins,
      original: settings.engine.output?.original,
      writeFailures: settings.engine.output?.failed,
      lan: proxy?.lanState() ?? null
    }
  }

  const notify = (message: string) => {
    notice = message
    schedule()
  }

  const system = createSystemProxy({
    ...options.system,
    getRules: settings.getEffectiveRules,
    notify
  })
  try {
    if ((await system.restore()) === 'RESTORED') notify('已恢复上次退出前的系统代理。')
  } catch {
    notify('上次代理设置未能恢复，请检查系统代理设置。')
  }

  const certificate = await createCertificateService({
    getRuleSites: () => getRuleSites(settings.getEffectiveRules()),
    platform: options.certificate,
    notify,
    onChange: schedule,
    activate: (identities, events, project) => {
      if (!proxy) throw problem('NO_PROXY', '请先启动本机代理。')
      return proxy.startHttps(identities, events, project)
    }
  })

  /** 启动成功后才记住自动分配的端口，失败时保留已有设置。 */
  const startProxy = async (isAutomatic = false, resumeHttps = true) => {
    if (proxy) return
    const service = await openProxy({
      getSystemPac: system.getPac,
      getBrowserPac: (path) => {
        if (!/^\/browser\.pac(?:\?v=\d{1,20})?$/.test(path)) return undefined
        const https = certificate.snapshot()
        const sites = https.isEnabled ? https.activeSites : []
        return createPac(service.port, settings.getEffectiveRules(), sites, browserPacManual)
      },
      breaks,
      getDirectory: () => directory,
      onExtensionChange: schedule,
      port: isAutomatic ? 0 : settings.port,
      capture,
      engine: settings.engine,
      getRules: settings.getEffectiveRules,
      isRecordingAll: () => settings.isRecordingAll,
      // USB 手机的全部流量都经过这里，未命中规则的请求仍走电脑原来的上游代理。
      pickUpstream: (hostname) => (usb.active ? pickUpstream(usb.upstream, hostname) : undefined)
    })
    try {
      if (isAutomatic) {
        await settings.update({
          kind: 'configure',
          port: service.port,
          isRecordingAll: settings.isRecordingAll
        })
      }
    } catch (error) {
      service.close()
      throw error
    }
    if (isDisposed) return service.close()
    proxy = service
    if (resumeHttps && certificate.snapshot().isStandby) {
      try {
        await certificate.resume()
        service.refresh()
      } catch (error) {
        service.close()
        proxy = undefined
        throw error
      }
    }
    usbAuto.start()
  }

  // 只恢复退出时仍在运行的本机调试。系统代理、Wi-Fi 代理和单次授权均不自动开启。
  if (certificate.restoreOnLaunch) {
    try {
      await startProxy()
    } catch (error) {
      const reason = error instanceof Error && 'isPublic' in error ? error.message : '请检查代理设置。'
      notify('未能恢复 HTTPS。' + reason)
    }
  }

  /** 导出的环境不含请求记录。 */
  const exportData = async (kind: 'export' | 'exportProfile', destination: Destination) => {
    const isProfile = kind === 'exportProfile'
    if (isProfile) await options.exportFile(destination, settings.ruleText, 'rules')
    else await options.exportFile(destination, JSON.stringify(capture.getRequests(), null, 2))
    notify(isProfile ? '已导出当前环境的规则。' : '已导出请求摘要，未包含请求头和正文。')
  }

  const runTrace = async (command: TraceCommand) => {
    switch (command.kind) {
      case 'start':
        if (command.source === 'phone' && !usbInspector.state.captureNetwork)
          await usbInspector.setCaptureNetwork(true)
        return traces.start(command)
      case 'stop':
        return traces.stop()
      case 'rename':
        return traces.rename(command.id, command.name)
      case 'remove':
        return traces.remove(command.id)
      case 'reveal':
        return options.openFolder(traces.getFolder(command.id))
      case 'export':
        await traces.share(command.id, await options.pickFolder(command.destination), command.keepSecrets)
        notify(command.keepSecrets ? '已导出录制，包含登录凭据。' : '已导出录制，登录凭据已去掉。')
    }
  }

  const execute = async (command: Exclude<Command, { kind: 'window' }>) => {
    notice = ''
    switch (command.kind) {
      case 'trace':
        await runTrace(command.operation)
        return
      case 'systemProxy':
        if (!command.enabled) return system.disable()
        if (!proxy) throw problem('NO_PROXY', '请先启动本机代理。')
        return system.enable(proxy.port)
      case 'startProxy':
        return startProxy(command.isAutomatic, command.resumeHttps)
      case 'saveFields':
      case 'removeFields':
        if (!proxy) throw problem('NO_PROXY', '请先启动本机代理。')
        proxy.edits.run(command)
        return
      case 'https':
        await certificate.run(command.operation)
        proxy?.refresh()
        return
      case 'stopProxy':
        usbAuto.stop()
        await usb.cleanup()
        if (system.needsRestore) await system.disable()
        proxy?.close()
        proxy = undefined
        breaks.clear()
        await certificate.suspend()
        if (capture.isPaused) capture.toggle()
        return
      case 'clear':
        return capture.clear()
      case 'pause':
        return capture.toggle()
      case 'openProject': {
        const url = certificate.getProjectUrl()
        if (!url) throw problem('NO_PROJECT', '请先启动本地项目的 HTTPS 代理。')
        return options.openProject(url)
      }
      case 'openExtension':
        return options.openExtension()
      case 'export':
      case 'exportProfile':
        return exportData(command.kind, command.destination)
      case 'configure':
        if (proxy && command.port !== proxy.port) throw problem('PROXY_RUNNING', '请先停止代理再更换端口。')
        return settings.update(command)
      case 'managed':
        switch (command.action) {
          case 'close':
            await external.close()
            return
          case 'show':
            if (external.running) return external.show()
            await launchManaged({
              profile: command.profile ?? 'default',
              channel: command.engine === 'external' ? (command.channel ?? 'external') : 'embedded',
              useProxy: true,
              bypass: [],
              width: 1280,
              height: 860,
              url: command.url
            })
            return
          case 'open':
            if (external.running) return external.show()
            await launchManaged({
              profile: command.profile ?? 'default',
              channel: command.engine === 'external' ? (command.channel ?? 'external') : 'embedded',
              useProxy: true,
              bypass: [],
              width: 1280,
              height: 860,
              url: command.url
            })
            return
          case 'detach':
            await external.detach()
            return
          case 'dock':
            external.dock()
            return
          case 'switchEngine': {
            if (!proxy) await startProxy()
            const target = command.engine ?? 'external'
            const res = await external.switchEngine({
              target,
              channel: command.channel,
              proxyPort: proxy?.port
            })
            const label = target === 'embedded' ? '内置浏览器' : (res.name ?? '本机浏览器')
            const syncParts: string[] = []
            if (res.cookies > 0) syncParts.push(res.cookies + ' 条 Cookie')
            if (res.storage) syncParts.push('当前页 Storage')
            notify('已切换到' + label + (syncParts.length ? '，并同步 ' + syncParts.join('与 ') : '') + '。')
            return
          }
          case 'back':
          case 'forward':
          case 'reload':
          case 'devTools':
          case 'newTab':
          case 'selectTab':
          case 'closeTab':
          case 'navigate':
            await external.uiControl(
              command.action,
              command.action === 'navigate' || command.action === 'newTab' ? command.url : command.tabId
            )
            return
          case 'viewport':
            external.setViewport(command.surface ?? 'embedded', Boolean(command.visible), command.bounds)
            return
        }
        return
      case 'clearOverrides':
        await removeOverrides()
        return
      default: {
        const previous = settings.activeId
        const version = settings.engine.version
        await settings.update(command)
        // 重命名环境等操作未改变生效的原文，保留现有连接。
        if (previous === settings.activeId && version === settings.engine.version) return
        if (previous !== settings.activeId) {
          directory = undefined
          settings.engine.setOutput()
          settings.engine.unload()
          settings.refreshPlugins()
          settings.engine.pages.clear()
          breaks.set({ kind: 'break', stage: 'off', match: '' })
          proxy?.edits.clear()
          await proxy?.startLan(undefined, certificate.publicRoot)
        }
        await syncRuntime()
      }
    }
  }

  /** 生效规则变化后同步 HTTPS 站点、代理连接、系统 PAC 和调试浏览器。 */
  const syncRuntime = async () => {
    await certificate.syncRules()
    proxy?.refresh()
    await system.refresh()
    void external.refreshProxy()
  }

  /** 防止快速点击造成两次启动或并发写入同一配置。 */
  const exclusive = async <T>(action: () => Promise<T>) => {
    if (isBusy || isDisposed) throw problem('BUSY', '当前操作尚未完成。')
    isBusy = true
    try {
      return await action()
    } finally {
      isBusy = false
      schedule()
    }
  }
  const run = (command: Exclude<Command, { kind: 'window' }>) => {
    // 视口同步与轻量的标签/导航操作不占全局互斥锁，避免阻塞界面响应
    if (
      command.kind === 'managed' &&
      ['viewport', 'back', 'forward', 'reload', 'devTools', 'selectTab', 'closeTab', 'dock'].includes(
        command.action
      )
    ) {
      return execute(command).then(() => schedule())
    }
    // 录制与代理、浏览器的启停互不影响，停止录制不能被其他操作挡住。
    if (command.kind === 'trace') return execute(command).then(() => schedule())
    return exclusive(() => execute(command))
  }

  /** 临时规则只在内存中生效，到期由计时器撤销，忙碌时稍后重试。 */
  const overrideTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const expire = (id: string) => {
    overrideTimers.delete(id)
    if (isDisposed) return
    if (isBusy) {
      overrideTimers.set(
        id,
        setTimeout(() => expire(id), 500)
      )
      return
    }
    void exclusive(async () => {
      if (!(await settings.removeOverrides([id]))) return
      await syncRuntime()
      notify('临时规则已到期，已自动撤销。')
    }).catch((error) => console.warn('撤销临时规则失败', getErrorCode(error)))
  }
  const overrides = {
    add: (input: { text: string; label?: string; ttlMs: number }) =>
      exclusive(async () => {
        const item = await settings.addOverride(input)
        overrideTimers.set(
          item.id,
          setTimeout(() => expire(item.id), input.ttlMs)
        )
        await syncRuntime()
        return item
      }),
    remove: (ids?: string[]) => exclusive(() => removeOverrides(ids)),
    list: () => settings.overrides
  }
  async function removeOverrides(ids?: string[]) {
    const removed = await settings.removeOverrides(ids)
    for (const id of ids ?? [...overrideTimers.keys()]) {
      clearTimeout(overrideTimers.get(id))
      overrideTimers.delete(id)
    }
    if (removed) await syncRuntime()
    return removed
  }

  /** 查找内存中的请求详情，淘汰后返回可见提示。 */
  const detail = async (id: string, side?: DetailSide) => {
    const record = await capture.loadDetail(id, side)
    if (!record) throw problem('EXPIRED', '这条记录已经被清空或移出列表。')
    return record
  }

  /** 释放调试浏览器和本机服务。 */
  const dispose = () => {
    isDisposed = true
    clearTimeout(timer)
    for (const item of overrideTimers.values()) clearTimeout(item)
    overrideTimers.clear()
    void traces.dispose()
    external.dispose()
    devTools.close()
    void usbInspector.dispose().catch(() => undefined)
    void certCheck.stop()
    usbAuto.stop()
    void usb.cleanup().catch(() => undefined)
    breaks.clear()
    settings.close()
    system.dispose()
    proxy?.close()
    proxy = undefined
    certificate.dispose()
    capture.clear()
  }

  return {
    debug,
    pages: settings.engine.pages,
    preview: settings.preview,
    inspect: settings.engine.inspect,
    snapshot,
    run,
    overrides,
    managed,
    phone,
    traces,
    runTrace,
    detail,
    schedule,
    dispose,
    releaseSystem: () => {
      const tasks: Promise<unknown>[] = []
      if (traces.isBusy) tasks.push(traces.dispose())
      if (system.needsRestore) tasks.push(system.disable())
      usbAuto.stop()
      if (usb.isInUse) tasks.push(usb.cleanup())
      // 窗口关闭后进程很快退出，手机端口映射要在此之前清理完。
      if (phonePorts.size) tasks.push(phonePorts.release())
      if (certCheck.isActive) tasks.push(certCheck.stop())
      if (usbInspector.isActive) tasks.push(usbInspector.dispose())
      return tasks.length ? Promise.allSettled(tasks).then(() => undefined) : undefined
    }
  }
}

export type Workbench = Awaited<ReturnType<typeof createWorkbench>>
export { createWorkbench }
