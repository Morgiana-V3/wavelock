/** 诊断工具共享当前工作台的规则、会话记录和用户选定范围。 */
import { createBreaks } from '../debug/break'
import { overlaps } from '../engine/save'
import { archive, restore } from '../debug/archive'
import { replay, compose } from '../debug/compose'
import type { DebugCommand, DebugResult } from '@/module/debug'
/** 协调本机代理、独立窗口与临时手机共享的生命周期。 */
import type { DetailSide } from '@/type/traffic'
import { limit } from '@/config/limit'
import type { ExportFile } from '@/main/lib/export'
import type { Destination } from '@/module/export'
import { problem, getErrorCode } from '@/main/lib/result'
import { address, createCapture } from '@/main/module/capture'
import { openBrowser } from '@/main/module/browser'
import { openDemo } from '@/main/module/demo'
import { getAddresses, openMobile } from '@/main/module/mobile'
import { createCertificateService, type CertificatePlatform } from '@/main/module/certificate'
import { createSystemProxy, type SystemPlatform } from '@/main/module/system'
import { checkTargets } from '@/main/module/system/targets'
import { openProxy } from '@/main/module/proxy'
import { createRuleService } from '@/main/module/rule'
import { createManagedBrowser } from '@/main/module/managed'
import { join } from 'node:path'
import { isLoopback, parseAddress } from '@/tool/address'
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
}

type Session = {
  url: URL
  demo?: Awaited<ReturnType<typeof openDemo>>
  browser?: Awaited<ReturnType<typeof openBrowser>>
  mobile?: Awaited<ReturnType<typeof openMobile>>
}

/** 创建桌面工作台，一个时刻至多有一个活动目标。 */
const createWorkbench = async (options: Options) => {
  const settings = await createRuleService(
    options.settingsPath,
    options.legacyPath,
    options.previousPath,
    options.firstPath
  )
  let proxy: Awaited<ReturnType<typeof openProxy>> | undefined
  let active: Session | undefined
  let notice = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let isDisposed = false
  let isBusy = false
  let addresses = getAddresses()
  const emptyEdits: Snapshot['responseEdits'] = []
  let lastEdits: Snapshot['responseEdits'] | undefined
  let lastRules: Snapshot['rules'] | undefined

  const summarizeManaged = () => {
    const state = external.state()
    return state.running
      ? { profile: state.profile, pages: state.pages.length, proxyPort: state.proxyPort, mocks: state.mocks }
      : null
  }

  /** 生成轻量快照，正文通过独立接口查询。 */
  const snapshot = (): Snapshot => ({
    isMaximized: options.getMaximized(),
    recent: settings.recent,
    target: active
      ? {
          url: address(active.url),
          isDemo: Boolean(active.demo),
          isLocal: isLoopback(active.url),
          hasWindow: Boolean(active.browser),
          isDevToolsOpen: active.browser?.devTools.isOpen() ?? false
        }
      : null,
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
      isRecordingAll: settings.isRecordingAll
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
    managed: external.running ? summarizeManaged() : null,
    isPaused: capture.isPaused,
    addresses,
    mobile: active?.mobile?.snapshot() ?? null,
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
  const breaks = createBreaks(schedule)
  const external = createManagedBrowser({
    capture,
    directory: join(options.system.directory, 'managed-browser'),
    onChange: schedule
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
            options.system.executable,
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
      case 'lan':
        if (!proxy) throw problem('NO_PROXY', '请先启动本机代理。')
        await proxy.startLan(command.address, certificate.publicRoot)
        break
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
    notify('上次代理设置未能恢复，请检查 Windows 系统代理。')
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

  const stop = () => {
    const previous = active
    active = undefined
    previous?.mobile?.close()
    previous?.browser?.close()
    previous?.demo?.close()
    capture.clear(true)
    if (!proxy && capture.isPaused) capture.toggle()
    notify('')
  }

  const show = async (target: Session) => {
    if (target.browser) return target.browser.show()
    const browser = await openBrowser({
      url: target.url,
      isDemo: Boolean(target.demo),
      capture,
      engine: settings.engine,
      getRules: settings.getEffectiveRules,
      getDirectory: () => directory,
      onError: (message) => {
        if (active === target) {
          notify(message)
        }
      },
      onToolsChange: schedule,
      onClose: () => {
        target.browser = undefined
        schedule()
      }
    })
    if (active !== target) return browser.close()
    target.browser = browser
  }

  const start = async (input?: string) => {
    if (active) throw problem('ALREADY_STARTED', '请先结束当前独立窗口的调试。')
    const demo = input === undefined ? await openDemo() : undefined
    const url = parseAddress(demo?.origin ?? input ?? '')
    if (!url || isDisposed) {
      demo?.close()
      throw problem('INVALID_ADDRESS', '请填写 HTTP 或 HTTPS 网址，例如 http://localhost:5173。')
    }
    const target = { url, demo }
    active = target
    addresses = getAddresses()
    try {
      await show(target)
    } catch (error) {
      stop()
      console.error('调试窗口创建失败', getErrorCode(error))
      throw problem('OPEN_FAILED', '无法建立调试窗口，请重试。')
    }
    if (!demo) {
      await settings.remember(url.origin).catch((error) => {
        console.warn('保存最近站点失败', getErrorCode(error))
        notify('未能保存最近站点，调试仍可继续。')
      })
    }
  }

  const connect = async (target: Session, address: string) => {
    addresses = getAddresses()
    if (!addresses.some((item) => item.ip === address))
      throw problem('INVALID_INTERFACE', '网卡不可用，请检查 Wi-Fi 或有线网络。')
    if (target.mobile) throw problem('SHARING', '请先关闭当前共享。')
    const mobile = await openMobile({
      url: target.url,
      address,
      isDemo: Boolean(target.demo),
      capture,
      engine: settings.engine,
      getRules: settings.getEffectiveRules,
      getDirectory: () => directory,
      onChange: schedule
    })
    if (active !== target) return mobile.close()
    target.mobile = mobile
  }

  /** 启动成功后才记住自动分配的端口，失败时保留已有设置。 */
  const startProxy = async (isAutomatic = false, resumeHttps = true) => {
    if (proxy) return
    const service = await openProxy({
      getSystemPac: system.getPac,
      breaks,
      getDirectory: () => directory,
      onExtensionChange: schedule,
      port: isAutomatic ? 0 : settings.port,
      capture,
      engine: settings.engine,
      getRules: settings.getEffectiveRules,
      isRecordingAll: () => settings.isRecordingAll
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
  }

  // 只恢复退出时仍在运行的本机调试。系统代理、手机共享和单次授权均不自动开启。
  if (certificate.restoreOnLaunch) {
    try {
      await startProxy()
    } catch (error) {
      const reason = error instanceof Error && 'isPublic' in error ? error.message : '请检查代理设置。'
      notify('未能恢复 HTTPS。' + reason)
    }
  }

  /** 导出的环境不含请求记录和最近使用地址。 */
  const exportData = async (kind: 'export' | 'exportProfile', destination: Destination) => {
    const isProfile = kind === 'exportProfile'
    if (isProfile) await options.exportFile(destination, settings.ruleText, 'rules')
    else await options.exportFile(destination, JSON.stringify(capture.getRequests(), null, 2))
    notify(isProfile ? '已导出当前环境的规则。' : '已导出请求摘要，未包含请求头和正文。')
  }

  const requireTarget = () => {
    if (!active) throw problem('NO_TARGET', '请在「网络请求」打开独立窗口。')
    return active
  }

  const execute = async (command: Exclude<Command, { kind: 'window' }>) => {
    notice = ''
    switch (command.kind) {
      case 'start':
        return start(command.url)
      case 'demo':
        return start()
      case 'forget':
        return settings.forget()
      case 'stop':
        return stop()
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
        if (system.needsRestore) await system.disable()
        proxy?.close()
        proxy = undefined
        breaks.clear()
        await certificate.suspend()
        if (!active && capture.isPaused) capture.toggle()
        return
      case 'show':
        return show(requireTarget())
      case 'devTools':
        return requireTarget().browser?.devTools.toggle()
      case 'reload': {
        const target = requireTarget()
        if (!target.browser) return show(target)
        return target.browser.reload()
      }
      case 'clear':
        settings.engine.pages.clear()
        return capture.clear()
      case 'pause':
        return capture.toggle()
      case 'connect':
        return connect(requireTarget(), command.address)
      case 'interfaces':
        addresses = getAddresses()
        return
      case 'disconnect': {
        const target = requireTarget()
        target.mobile?.close()
        target.mobile = undefined
        return
      }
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
        if (command.action === 'close') {
          await external.close()
          return
        }
        if (external.running) return external.show()
        await launchManaged({
          profile: 'default',
          channel: 'auto',
          useProxy: true,
          bypass: [],
          width: 1280,
          height: 860
        })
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

  /** 生效规则变化后同步 HTTPS 站点、代理连接、系统 PAC 和独立窗口的拦截范围。 */
  const syncRuntime = async () => {
    await certificate.syncRules()
    proxy?.refresh()
    await system.refresh()
    await active?.browser?.refresh().catch(() => {
      notify('规则已保存，独立窗口需要重新打开才能应用。')
    })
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
  const run = (command: Exclude<Command, { kind: 'window' }>) => exclusive(() => execute(command))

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

  /** 释放调试窗口和本机服务。 */
  const dispose = () => {
    isDisposed = true
    clearTimeout(timer)
    for (const item of overrideTimers.values()) clearTimeout(item)
    overrideTimers.clear()
    external.dispose()
    breaks.clear()
    settings.close()
    system.dispose()
    proxy?.close()
    proxy = undefined
    certificate.dispose()
    stop()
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
    detail,
    schedule,
    dispose,
    releaseSystem: () => (system.needsRestore ? system.disable() : undefined)
  }
}

export type Workbench = Awaited<ReturnType<typeof createWorkbench>>
export { createWorkbench }
