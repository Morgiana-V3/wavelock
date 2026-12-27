/**
 * 录制用户在调试浏览器或手机网页上的操作，以及期间的请求、控制台和截图，供 Agent 按时间线读取。
 * 每份录制是一个文件夹：info.json、timeline.json、bodies/ 和 shots/，只保存在本机，由用户决定何时删除。
 */
import { randomBytes } from 'node:crypto'
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { limit } from '@/config/limit'
import { file } from '@/main/lib/file'
import { getErrorCode, problem } from '@/main/lib/result'
import type { Capture } from '@/main/module/capture'
import {
  isFailed,
  isOperation,
  type Trace,
  type TraceBody,
  type TraceElement,
  type TraceEvent,
  type TraceInfo,
  type TracePage,
  type TraceSource,
  type TraceState
} from '@/module/trace'
import type { Traffic } from '@/type/traffic'
import probe from './probe.js?raw'
import { cleanBody, createSharer, hidePasswords } from './redact'
import { guide } from './guide'

type Send = <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>
type PageInput = {
  source: TraceSource
  send: Send
  getInfo: () => { url: string; title: string }
  /** 是否为用户正在看的标签页 */
  isActive: () => boolean
}
type LogInput = { level: string; source: string; text: string; url?: string }
type Target = PageInput & { mainFrame?: string; script?: string }
type Session = {
  id: string
  name: string
  source: TraceSource
  startedAt: number
  url: string
  directory: string
  events: TraceEvent[]
  pages: TracePage[]
  pageIds: Map<Target, string>
  counts: TraceInfo['counts']
  sequence: number
  bytes: number
  isShooting: boolean
  shots: number
  lastStep?: { id: string; at: number }
  /** 连续输入和滚动按页面与编号更新同一条 */
  moving?: { page: string; key: number; event: TraceEvent }
  requests: Map<string, TraceEvent>
  sockets: Map<string, TraceEvent>
  saving: Set<Promise<unknown>>
  shotTimer?: NodeJS.Timeout
  shotAt: number
  saveTimer?: NodeJS.Timeout
  endTimer?: NodeJS.Timeout
  lostTimer?: NodeJS.Timeout
  isStopping: boolean
}

const binding = '__wavelockTrace'
const worldName = 'wavelock-trace'
const relatedMs = 3000
const untitled = '新录制'
const idPattern = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const sources = { browser: 'managed', phone: 'usb' } as const
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : undefined)
const whole = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined
const element = (value: unknown): TraceElement | undefined => {
  if (!value || typeof value !== 'object') return
  const { role, name, placeholder, hint, near, selector } = value as Record<string, unknown>
  const path = text(selector, 1000)
  if (!path) return
  return compact({
    role: text(role, 40) ?? '',
    name: text(name, 100),
    placeholder: text(placeholder, 100),
    hint: text(hint, 100),
    near: text(near, 100),
    selector: path
  })
}
/** 去掉没有值的字段，时间线更短，也便于直接比较。 */
const compact = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T

const createTraces = (options: {
  directory: string
  capture: Capture
  onChange: () => void
  onNotice: (message: string) => void
}) => {
  const { capture } = options
  const targets = new Set<Target>()
  let items: TraceInfo[] = []
  let active: Session | undefined
  let isStarting = false

  const getFolder = (id: string) => {
    if (!idPattern.test(id)) throw problem('TRACE_MISSING', '找不到这份录制，可能已经删除。')
    return join(options.directory, id)
  }
  const load = async () => {
    const names = await readdir(options.directory).catch(() => [] as string[])
    const found = await Promise.all(
      names
        .filter((name) => idPattern.test(name))
        .map((name) => file.readJson(join(options.directory, name, 'info.json')).catch(() => undefined))
    )
    items = (found.filter(Boolean) as TraceInfo[]).sort((a, b) => b.startedAt - a.startedAt)
    options.onChange()
  }
  const ready = load()

  const describe = (session: Session): TraceInfo => ({
    id: session.id,
    name: session.name,
    source: session.source,
    startedAt: session.startedAt,
    durationMs: Date.now() - session.startedAt,
    url: session.url,
    counts: { ...session.counts }
  })
  /** 录制中途也定期保存，应用意外退出时仍能读取已录内容。 */
  let writing: Promise<unknown> = Promise.resolve()
  const save = (session: Session, info = describe(session)) => {
    clearTimeout(session.saveTimer)
    session.saveTimer = undefined
    writing = writing
      .then(async () => {
        const trace: Trace = { version: 1, ...info, pages: session.pages, events: session.events }
        await file.writeJson(join(session.directory, 'timeline.json'), trace)
        await file.writeJson(join(session.directory, 'info.json'), info)
      })
      .catch((error) => console.warn('录制保存失败', getErrorCode(error)))
    return writing
  }

  const getPage = (session: Session, target: Target) => {
    const known = session.pageIds.get(target)
    const { url, title } = target.getInfo()
    if (known) {
      const page = session.pages.find((item) => item.id === known)
      if (page) Object.assign(page, { url: hidePasswords(url), title })
      return known
    }
    const id = 'p' + (session.pages.length + 1)
    session.pageIds.set(target, id)
    session.pages.push({ id, url: hidePasswords(url), title })
    return id
  }

  const add = (session: Session, input: Omit<TraceEvent, 'id' | 'at'>, target?: Target) => {
    const now = Date.now()
    const step = session.lastStep
    const isStep = isOperation(input)
    const page = target && getPage(session, target)
    const event = compact<TraceEvent>({
      id: 'e' + ++session.sequence,
      at: now - session.startedAt,
      after: !isStep && step && now - step.at <= relatedMs ? step.id : undefined,
      page: page === 'p1' ? undefined : page,
      ...input
    })
    session.events.push(event)
    if (isStep) {
      session.counts.steps++
      session.lastStep = { id: event.id, at: now }
    } else if (event.type === 'request') session.counts.requests++
    if (isFailed(event)) session.counts.errors++
    touch(session)
    if (session.events.length >= limit.traceEvents) finishEarly(session, '录制内容已达上限')
    return event
  }
  const touch = (session: Session) => {
    session.saveTimer ??= setTimeout(() => void save(session), 3000)
    options.onChange()
  }
  const finishEarly = (session: Session, reason: string) => {
    if (active !== session || session.isStopping) return
    void stop()
      .then(() => options.onNotice(reason + '，已自动停止并保存。'))
      .catch((error) => console.warn('录制停止失败', getErrorCode(error)))
  }

  const isLive = (session: Session, target: Target) =>
    active === session && !session.isStopping && targets.has(target)
  /** 等页面有反应后再截图。间隔很短的操作画面会混在一起，只截最后一步。 */
  const shoot = (session: Session, target: Target, event: TraceEvent, wait = 300) => {
    if (!session.isShooting || session.shots >= limit.traceShots) return
    clearTimeout(session.shotTimer)
    session.shotTimer = setTimeout(() => {
      session.shotTimer = undefined
      session.shotAt = Date.now()
      const task = target
        .send<{ data?: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 60 })
        .then(async ({ data }) => {
          if (!data) return
          const shot = 'shots/' + event.id + '.jpg'
          await writeFile(join(session.directory, shot), Buffer.from(data, 'base64'))
          event.shot = shot
          session.shots++
        })
        .catch(() => undefined)
        .finally(() => session.saving.delete(task))
      session.saving.add(task)
    }, wait)
  }

  /** 报错时补一张截图。操作刚截过或马上要截时不重复。 */
  const shootFailure = (session: Session, target: Target | undefined, event: TraceEvent) => {
    if (target && !session.shotTimer && Date.now() - session.shotAt > 400) shoot(session, target, event)
  }

  // ---- 网页事件 ----

  const step = (session: Session, target: Target, payload: unknown) => {
    let data: Record<string, unknown>
    try {
      data = JSON.parse(String(payload)) as Record<string, unknown>
    } catch {
      return
    }
    const type = data.type as TraceEvent['type']
    if (!isOperation({ type })) return
    const key = whole(data.key)
    const isMoving = type === 'input' || type === 'scroll'
    const input: Omit<TraceEvent, 'id' | 'at'> = {
      type,
      frame: text(data.frame, limit.urlChars),
      target: element(data.target),
      to: element(data.to),
      x: whole(data.x),
      y: whole(data.y),
      dx: whole(data.dx),
      dy: whole(data.dy),
      button: data.button === 'right' || data.button === 'middle' ? data.button : undefined,
      checked: typeof data.checked === 'boolean' ? data.checked : undefined,
      key: type === 'key' ? text(data.key, 40) : undefined,
      value: data.masked ? null : text(data.value, 5000),
      masked: data.masked ? true : undefined
    }
    if (isMoving && key !== undefined) {
      // iframe 有自己的编号，和页面一起区分。
      const page = getPage(session, target) + ' ' + (input.frame ?? '')
      const { moving } = session
      if (moving?.page === page && moving.key === key && moving.event.type === type) {
        const { event } = moving
        Object.assign(event, compact(input), {
          durationMs: Date.now() - session.startedAt - event.at
        })
        session.lastStep = { id: event.id, at: Date.now() }
        touch(session)
        return shoot(session, target, event)
      }
      const event = add(session, input, target)
      session.moving = { page, key, event }
      return shoot(session, target, event)
    }
    session.moving = undefined
    shoot(session, target, add(session, input, target))
  }

  const navigate = (session: Session, target: Target, value: unknown) => {
    const url = hidePasswords(String(value ?? '').slice(0, limit.urlChars))
    const page = getPage(session, target)
    const last = session.events.findLast((item) => item.type === 'navigate' && (item.page ?? 'p1') === page)
    if (!url || last?.url === url) return
    const event = add(session, { type: 'navigate', url }, target)
    if (!session.url) session.url = url
    shoot(session, target, event, 800)
  }

  const handle = (target: Target, method: string, params: Record<string, unknown>) => {
    if (method === 'Page.frameNavigated') {
      const frame = params.frame as { id?: string; parentId?: string; url?: string; urlFragment?: string }
      if (frame.parentId) return
      target.mainFrame = frame.id
      if (active && isLive(active, target) && active.source === target.source)
        navigate(active, target, (frame.url ?? '') + (frame.urlFragment ?? ''))
      return
    }
    const session = active
    if (!session || !isLive(session, target) || session.source !== target.source) return
    if (method === 'Runtime.bindingCalled' && params.name === binding) step(session, target, params.payload)
    else if (method === 'Page.navigatedWithinDocument') {
      if (!target.mainFrame || params.frameId === target.mainFrame) navigate(session, target, params.url)
    } else if (method === 'Page.javascriptDialogOpening') {
      const content = String(params.type ?? 'alert') + '：' + String(params.message ?? '')
      add(session, { type: 'dialog', text: content.slice(0, 1000) }, target)
    } else if (method === 'Page.javascriptDialogClosed') {
      const event = session.events.findLast((item) => item.type === 'dialog')
      if (event) event.accepted = Boolean(params.result)
    }
  }

  const log = (target: Target, entry: LogInput) => {
    const session = active
    if (!session || !isLive(session, target) || session.source !== target.source) return
    // 请求失败已经记在请求里，对话框也有单独的事件。
    if (['network', 'dialog', 'eval'].includes(entry.source)) return
    // 开发版的内置浏览器自己输出的提示，与网页无关。
    if (entry.text.includes('Electron Security Warning')) return
    const content = hidePasswords(entry.text).slice(0, 2000)
    const last = session.events.at(-1)
    if (last?.type === 'console' && last.text === content && last.level === entry.level) {
      last.count = (last.count ?? 1) + 1
      return touch(session)
    }
    const event = add(
      session,
      { type: 'console', level: entry.level, text: content, url: entry.url && hidePasswords(entry.url) },
      target
    )
    if (isFailed(event)) shootFailure(session, target, event)
  }

  // ---- 请求 ----

  const persist = async (session: Session, id: string, event: TraceEvent, isLast = false) => {
    const detail = await capture.loadDetail(id, 'both')
    if (!detail) return
    const cut = (value: string) =>
      value.length > limit.traceBodyChars ? value.slice(0, limit.traceBodyChars) + '…（过长，已截断）' : value
    const messages = session.sockets.has(id)
      ? capture
          .getFrames(id)
          .filter((item) => item.at >= session.startedAt)
          .map(({ direction, at, type, size, text: content }) => ({
            direction,
            at: at - session.startedAt,
            type,
            size,
            text: content
          }))
      : undefined
    const body: TraceBody = cleanBody({
      requestHeaders: detail.requestHeaders,
      requestBody: cut(detail.requestBody),
      responseHeaders: detail.responseHeaders,
      responseBody: cut(detail.responseBody),
      messages
    })
    const content = JSON.stringify(body, null, 2)
    const bytes = Buffer.byteLength(content)
    if (!isLast && session.bytes + bytes > limit.traceBytes) return
    session.bytes += bytes
    const path = 'bodies/' + event.id + '.json'
    await writeFile(join(session.directory, path), content, { mode: 0o600 })
    event.body = path
  }
  const track = (session: Session, task: Promise<unknown>) => {
    const item: Promise<unknown> = task
      .catch((error) => console.warn('录制正文保存失败', getErrorCode(error)))
      .finally(() => session.saving.delete(item))
    session.saving.add(item)
  }
  const observe = (kind: 'start' | 'finish', summary: Traffic) => {
    const session = active
    if (!session || summary.source !== sources[session.source]) return
    if (kind === 'start') {
      if (session.isStopping) return
      const event = add(session, {
        type: 'request',
        method: summary.method,
        url: hidePasswords(summary.url),
        resource: summary.resource,
        status: null
      })
      session.requests.set(summary.id, event)
      if (summary.resource === 'ws') session.sockets.set(summary.id, event)
      return
    }
    const event = session.requests.get(summary.id)
    if (!event) return
    session.requests.delete(summary.id)
    Object.assign(
      event,
      compact({
        status: summary.status,
        resource: summary.resource,
        durationMs: summary.durationMs,
        sizeBytes: summary.sizeBytes || undefined,
        error: summary.error
      })
    )
    if (isFailed(event)) {
      session.counts.errors++
      if (!session.isStopping)
        shootFailure(
          session,
          [...targets].find((item) => item.source === session.source && item.isActive()),
          event
        )
    }
    touch(session)
    // 脚本、样式和图片只留摘要。出错时保留响应，便于查原因。
    if (!['script', 'style', 'image'].includes(summary.resource) || isFailed(event))
      track(session, persist(session, summary.id, event))
  }
  const unobserve = capture.observe(observe)

  // ---- 接入网页 ----

  const install = async (target: Target) => {
    await target.send('Runtime.addBinding', { name: binding, executionContextName: worldName })
    const { identifier } = await target.send<{ identifier?: string }>(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: probe, worldName }
    )
    target.script = identifier
  }
  type Tree = { frame: { id: string }; childFrames?: Tree[] }
  /** 已经打开的页面不会重新执行文档脚本，逐个框架补上。 */
  const inject = async (target: Target) => {
    const { frameTree } = await target.send<{ frameTree: Tree }>('Page.getFrameTree')
    target.mainFrame = frameTree.frame.id
    const frames: string[] = []
    const walk = (node: Tree) => {
      frames.push(node.frame.id)
      node.childFrames?.forEach(walk)
    }
    walk(frameTree)
    await Promise.all(
      frames.map(async (frameId) => {
        const { executionContextId } = await target.send<{ executionContextId: number }>(
          'Page.createIsolatedWorld',
          { frameId, worldName }
        )
        await target.send('Runtime.evaluate', { expression: probe, contextId: executionContextId })
      })
    ).catch(() => undefined)
  }
  const uninstall = async (target: Target) => {
    const { script } = target
    target.script = undefined
    if (script) await target.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script })
    await target.send('Runtime.removeBinding', { name: binding })
  }

  /** 每个可录制的网页接入时登记，断开时移除。录制中新开的标签页会自动加入。 */
  const open = (input: PageInput) => {
    const target: Target = { ...input }
    targets.add(target)
    const session = active
    const isJoining = session?.source === input.source && !session.isStopping
    if (isJoining) {
      clearTimeout(session.lostTimer)
      session.lostTimer = undefined
    }
    return {
      /** 在网页脚本运行前完成，新标签页的首个操作也能记到 */
      ready: isJoining ? install(target).catch(() => undefined) : Promise.resolve(),
      /** 接入时已经加载好的网页要补一次 */
      join: async () => {
        if (!active || active.source !== input.source || !isLive(active, target)) return
        await inject(target).catch(() => undefined)
        navigate(active, target, target.getInfo().url)
      },
      handle: (method: string, params: Record<string, unknown>) => handle(target, method, params),
      log: (entry: LogInput) => log(target, entry),
      close: () => {
        targets.delete(target)
        const current = active
        if (!current || current.source !== input.source || current.lostTimer) return
        if ([...targets].some((item) => item.source === input.source)) return
        // 切换标签页或更换浏览器时会短暂断开，等一会再结束。
        current.lostTimer = setTimeout(
          () =>
            finishEarly(current, input.source === 'phone' ? '手机网页已断开，录制' : '浏览器已关闭，录制'),
          10_000
        )
      }
    }
  }

  // ---- 开始、停止与管理 ----

  const start = async (input: { source: TraceSource; name?: string; shots?: boolean }) => {
    if (active || isStarting) throw problem('TRACE_BUSY', '正在录制，请先停止当前录制。')
    const pages = [...targets].filter((item) => item.source === input.source)
    if (!pages.length)
      throw problem(
        'TRACE_NO_PAGE',
        input.source === 'phone' ? '请先在「网页画面」里选择一个手机网页。' : '请先打开调试浏览器。'
      )
    isStarting = true
    try {
      if (capture.isPaused) capture.toggle()
      const now = new Date()
      const pad = (value: number) => String(value).padStart(2, '0')
      const id =
        [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('') +
        '-' +
        [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('') +
        '-' +
        randomBytes(3).toString('hex')
      const directory = join(options.directory, id)
      await mkdir(join(directory, 'bodies'), { recursive: true })
      if (input.shots) await mkdir(join(directory, 'shots'))
      const main = pages.find((item) => item.isActive()) ?? pages[0]
      const { url, title } = main.getInfo()
      const host = URL.parse(url)?.host
      const isBlank = !/^https?:/.test(url)
      await Promise.all(pages.map((target) => install(target).catch(() => undefined)))
      const session: Session = {
        id,
        name: input.name?.trim() || (isBlank ? untitled : title.trim().slice(0, 40) || host || untitled),
        source: input.source,
        startedAt: Date.now(),
        url: isBlank ? '' : hidePasswords(url),
        directory,
        events: [],
        pages: [],
        pageIds: new Map(),
        counts: { steps: 0, requests: 0, errors: 0 },
        sequence: 0,
        bytes: 0,
        isShooting: Boolean(input.shots),
        shots: 0,
        requests: new Map(),
        sockets: new Map(),
        saving: new Set(),
        shotAt: 0,
        isStopping: false
      }
      active = session
      session.endTimer = setTimeout(
        () => finishEarly(session, '录制已满 ' + limit.traceMs / 60_000 + ' 分钟'),
        limit.traceMs
      )
      if (isBlank) getPage(session, main)
      else shoot(session, main, add(session, { type: 'navigate', url: session.url }, main), 0)
      await Promise.all(pages.map((target) => inject(target).catch(() => undefined)))
      await save(session)
      options.onChange()
      return describe(session)
    } finally {
      isStarting = false
    }
  }

  const stop = async () => {
    const session = active
    if (!session || session.isStopping) throw problem('TRACE_IDLE', '当前没有进行中的录制。')
    session.isStopping = true
    // 从空白页开始时还没有名称，用后来打开的网页命名。
    if (session.name === untitled) {
      const page = session.pages.find((item) => /^https?:/.test(item.url))
      session.name = page?.title.trim().slice(0, 40) || URL.parse(session.url)?.host || untitled
    }
    const info = describe(session)
    clearTimeout(session.endTimer)
    clearTimeout(session.lostTimer)
    clearTimeout(session.shotTimer)
    options.onChange()
    // 停止前刚发出的请求再等一会，尽量带上响应。
    const deadline = Date.now() + 1000
    while (session.requests.size > session.sockets.size && Date.now() < deadline) await delay(50)
    for (const target of targets) {
      if (target.source !== session.source) continue
      if (session.pageIds.has(target)) getPage(session, target)
      void uninstall(target).catch(() => undefined)
    }
    for (const [id, event] of session.sockets) track(session, persist(session, id, event, true))
    await Promise.race([Promise.all(session.saving), delay(3000)])
    info.counts = { ...session.counts }
    await save(session, info)
    active = undefined
    items = [info, ...items]
    options.onChange()
    return info
  }

  const read = async (id?: string): Promise<Trace & { isActive: boolean }> => {
    await ready
    if (active && (!id || id === active.id))
      return {
        version: 1,
        ...describe(active),
        pages: active.pages,
        events: [...active.events],
        isActive: true
      }
    const key = id ?? items[0]?.id
    if (!key) throw problem('TRACE_MISSING', '还没有录制。请用户在「调试浏览器」或「手机调试」里点「录制」。')
    const trace = (await file.readJson(join(getFolder(key), 'timeline.json'))) as Trace | undefined
    if (!trace) throw problem('TRACE_MISSING', '找不到这份录制，可能已经删除。')
    // 以前的录制把统计打点也算作报错，按现在的标准重新数。
    const counts = { ...trace.counts, errors: trace.events.filter(isFailed).length }
    if (items.some((item) => item.id === key && item.counts.errors !== counts.errors)) {
      items = items.map((item) => (item.id === key ? { ...item, counts } : item))
      options.onChange()
    }
    return { ...trace, counts, isActive: false }
  }
  const readBody = async (id: string, event: TraceEvent) =>
    event.body
      ? ((await file.readJson(join(getFolder(id), 'bodies', event.id + '.json'))) as TraceBody | undefined)
      : undefined

  const readShot = (id: string, event: TraceEvent) =>
    event.shot
      ? readFile(join(getFolder(id), 'shots', event.id + '.jpg')).catch(() => undefined)
      : Promise.resolve(undefined)
  const readEvent = async (id: string, eventId: string) => {
    const event = (await read(id)).events.find((item) => item.id === eventId)
    if (!event) throw problem('TRACE_MISSING', '这份录制里没有该事件。')
    const [body, shot] = await Promise.all([readBody(id, event), readShot(id, event)])
    return { event, body, shot: shot && 'data:image/jpeg;base64,' + shot.toString('base64') }
  }

  const requireItem = (id: string) => {
    const item = items.find((value) => value.id === id)
    if (!item) throw problem('TRACE_MISSING', '找不到这份录制，可能已经删除。')
    return item
  }
  const rename = async (id: string, name: string) => {
    const item = { ...requireItem(id), name }
    const { isActive: _isActive, ...trace } = await read(id)
    await file.writeJson(join(getFolder(id), 'timeline.json'), { ...trace, name })
    await file.writeJson(join(getFolder(id), 'info.json'), item)
    items = items.map((value) => (value.id === id ? item : value))
    options.onChange()
  }
  const remove = async (id: string) => {
    requireItem(id)
    await rm(getFolder(id), { recursive: true, force: true })
    items = items.filter((value) => value.id !== id)
    options.onChange()
  }

  /** 导出给其他人时默认去掉登录凭据，截图和用户输入的内容保留。 */
  const share = async (id: string, directory: string, keepSecrets: boolean) => {
    requireItem(id)
    const folder = getFolder(id)
    const isTaken = await access(directory).then(
      () => true,
      () => false
    )
    if (isTaken) throw problem('EXPORT_EXISTS', '文件夹已存在，请换个名称。')
    const { isActive: _isActive, ...trace } = await read(id)
    try {
      await mkdir(join(directory, 'bodies'), { recursive: true })
      if (trace.events.some((event) => event.shot))
        await cp(join(folder, 'shots'), join(directory, 'shots'), { recursive: true })
      if (keepSecrets) await cp(join(folder, 'bodies'), join(directory, 'bodies'), { recursive: true })
      else {
        const sharer = createSharer([
          trace.url,
          ...trace.pages.map((page) => page.url),
          ...trace.events.flatMap((event) => [event.url ?? '', event.frame ?? ''])
        ])
        for (const event of trace.events) {
          const body = await readBody(id, event)
          if (body) await file.writeJson(join(directory, 'bodies', event.id + '.json'), sharer.body(body))
        }
        trace.events = trace.events.map(sharer.event)
        trace.pages = trace.pages.map((page) => ({ ...page, url: sharer.url(page.url) }))
        trace.url = sharer.url(trace.url)
      }
      await file.writeJson(join(directory, 'timeline.json'), trace)
      await writeFile(join(directory, '说明.md'), guide(trace, keepSecrets))
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
      console.warn('录制导出失败', getErrorCode(error))
      throw problem('EXPORT_WRITE', '无法写入该文件夹，请更换保存位置。')
    }
  }

  const getState = (): TraceState => {
    if (!active) return { active: null, items }
    const { durationMs: _durationMs, ...info } = describe(active)
    return { active: info, items }
  }

  return {
    open,
    start,
    stop,
    read,
    readEvent,
    rename,
    remove,
    share,
    getFolder,
    get state() {
      return getState()
    },
    get isBusy() {
      return Boolean(active)
    },
    /** 退出前保存进行中的录制 */
    dispose: async () => {
      unobserve()
      if (active && !active.isStopping) await stop().catch(() => undefined)
      await writing
    }
  }
}

type TraceService = ReturnType<typeof createTraces>
type TracePort = ReturnType<TraceService['open']>
export type { TracePort, TraceService }
export { createTraces }
