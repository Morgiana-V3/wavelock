/** 按页面分配同源回传地址。Weinre 的目标与检查窗口分开授权。 */
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { limit } from '@/config/limit'
import type { PageConsole, PageLog, PagePart, PageState } from '@/module/debug'
import { getPreview } from '../capture'
import { readBuffer } from './transform'
import { routeFor } from './connection'
import type { Plan } from './match'

import { bootstrap, type Tag } from './inject'
const prefix = '/.well-known/wavelock/page/'
const auto = 'auto'
/** 网页每 20 秒报告一次，后台标签页的计时会被浏览器放慢到一分钟以上。 */
const liveMs = 150_000
const part: z.ZodType<PagePart> = z.object({
  kind: z.enum(['string', 'number', 'empty', 'function', 'object']),
  text: z.string().max(2001),
  items: z.lazy(() => z.array(z.object({ name: z.string().max(121), value: part })).max(201)).optional()
})
const payload = z.object({
  path: z.string().max(500).optional(),
  frame: z.boolean().optional(),
  closing: z.boolean().optional(),
  entries: z
    .array(
      z.object({
        level: z.enum(['log', 'info', 'debug', 'warn', 'error']),
        text: z.string().max(2001),
        parts: z.array(part).max(20).optional(),
        source: z.string().max(500).optional()
      })
    )
    .max(51),
  nodes: z
    .array(
      z.object({
        tag: z.string().max(40),
        box: z.string().max(48),
        depth: z.int().min(0).max(24),
        css: z.string().max(120)
      })
    )
    .max(300)
})
type Inspector = { port: number; target: string; close: () => void; focus: () => void }
const createPages = () => {
  const inspectors = new Map<string, Inspector>()
  const remove = (key: string) => {
    const id = pages.get(key)?.page.id
    pages.delete(key)
    if (id) {
      inspectors.get(id)?.close()
      inspectors.delete(id)
    }
  }
  const attach = (id: string, viewer: Inspector) => {
    if (!Array.from(pages.values()).some((item) => item.page.id === id && item.page.weinre))
      throw new Error('页面已过期')
    inspectors.get(id)?.close()
    inspectors.set(id, viewer)
    return () => {
      if (inspectors.get(id) === viewer) inspectors.delete(id)
    }
  }
  type Item = { page: PageState; highlight: number; href: string; name: string; isClosed?: boolean }
  const pages = new Map<string, Item>()
  let isAuto = false
  let logs: PageLog[] = []
  let seq = 0
  let floor = 0
  const push = (item: Item, entry: Pick<PageLog, 'level' | 'text' | 'parts' | 'source'>) => {
    const { id, isPhone, isUsb } = item.page
    logs.push({ ...entry, seq: ++seq, at: Date.now(), page: id, name: item.name, isPhone, isUsb })
    if (logs.length > limit.pageLogs + 200) logs = logs.slice(-limit.pageLogs)
  }
  /** 只匹配到全局规则的网页不算，否则日常浏览的网站都会被插入脚本。 */
  const isWatching = (plan: Plan) =>
    isAuto && !plan.hidden && plan.actions.some((op) => op.type !== '%' && op.isWide?.() !== true)
  /** 规则变化后重新核对，不再命中的网页停止接收日志。 */
  const keep = (match: (href: string) => Plan) => {
    for (const [key, { page, href }] of pages) {
      const plan = match(href)
      const find = (type: string) => plan.actions.find((op) => op.type === type)?.value
      const log = find('log') ?? (isWatching(plan) ? auto : undefined)
      if (page.log && !log) remove(key)
      else if (page.weinre && page.weinre !== find('weinre')) remove(key)
      else if (page.log) page.log = log
    }
  }
  const watch = (isOn: boolean) => {
    isAuto = isOn
    if (!isOn) for (const [key, { page }] of pages) if (page.log === auto) remove(key)
  }
  const prune = () => {
    for (const [key, item] of pages) if (Date.now() - item.page.at > 3600000) remove(key)
  }
  type Opening = {
    localFile: boolean
    script: boolean
    hasPolicy: boolean
    isPage: boolean
    isPhone?: boolean
    isUsb?: boolean
  }
  /** 返回字符串时放进脚本开头，返回对象时插入网页。 */
  const open = (plan: Plan, url: URL, { localFile, script, hasPolicy, isPage, isPhone, isUsb }: Opening) => {
    const route = routeFor(url, plan)
    const isLocal =
      localFile ||
      (!route.via && !route.optionalHost && ['127.0.0.1', 'localhost', '[::1]'].includes(route.hostname))
    if (script && (!isLocal || hasPolicy)) return
    const find = (type: string) => plan.actions.find((op) => op.type === type)?.value
    const log = find('log') ?? (!script && isPage && isWatching(plan) ? auto : undefined)
    // 元素检查能在网页里执行脚本，只用于本机页面。
    const weinre = isLocal && !hasPolicy ? find('weinre') : undefined
    if (!log && !weinre) return
    prune()
    const describe = (endpoint: string): Tag => ({
      endpoint,
      origin: url.origin,
      log: !!log,
      inspect: !!weinre,
      auto: log === auto && !weinre
    })
    if (script) {
      for (const [endpoint, { page }] of Array.from(pages).reverse()) {
        if (page.origin === url.origin && page.log === log && page.weinre === weinre)
          return bootstrap(describe(endpoint))
      }
    }
    while (pages.size >= limit.pages) {
      const closed = Array.from(pages).find(([, item]) => item.isClosed)
      remove(closed?.[0] ?? pages.keys().next().value!)
    }
    const id = randomUUID()
    const path = prefix + randomUUID()
    pages.set(path, {
      page: { id, origin: url.origin, isPhone, isUsb, log, weinre, entries: [], nodes: [], at: Date.now() },
      href: url.origin + url.pathname + url.search,
      name: url.host + url.pathname,
      highlight: -1
    })
    return script ? bootstrap(describe(path)) : describe(path)
  }
  const handle = async (url: URL, req: IncomingMessage, res: ServerResponse) => {
    if (!url.pathname.startsWith(prefix)) return false
    const reject = (code: number) => {
      req.resume()
      res.writeHead(code).end()
      return true
    }
    prune()
    const key = url.pathname.slice(0, prefix.length + 36)
    const item = pages.get(key)
    if (!item || item.page.origin !== url.origin) return reject(404)
    const viewer = inspectors.get(item.page.id)
    const path = url.pathname.slice(key.length)
    if (path) {
      if (!viewer || !/^\/(?:target\/target-script-min\.js|ws\/target(?:\/[\w.-]*)?)$/.test(path))
        return reject(404)
      if (req.method !== 'GET' && (req.method !== 'POST' || req.headers.origin !== url.origin))
        return reject(403)
      const upstream = request(
        {
          hostname: '127.0.0.1',
          port: viewer.port,
          method: req.method,
          path,
          agent: false,
          headers: {
            'x-wavelock-view': viewer.target,
            'content-type': req.headers['content-type'] ?? 'application/json'
          },
          signal: AbortSignal.timeout(15000)
        },
        (reply) => {
          res.writeHead(reply.statusCode ?? 502, {
            'content-type': reply.headers['content-type'] ?? 'application/json',
            'cache-control': 'no-store'
          })
          reply.on('error', () => res.destroy()).pipe(res)
        }
      )
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502).end()
        else res.destroy()
      })
      res.once('close', () => upstream.destroy())
      req.pipe(upstream)
      return true
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== url.origin ||
      req.headers['content-type'] !== 'application/json'
    )
      return reject(403)
    try {
      const report = payload.parse(JSON.parse((await readBuffer(req, 2 * 1024 * 1024)).toString()))
      const { page } = item
      if (page.log && page.path === undefined && !report.frame)
        push(item, { level: 'open', text: item.href.split('?', 1)[0] })
      page.at = Date.now()
      item.isClosed = !!report.closing
      if (report.path !== undefined) page.path = report.path
      if (report.frame !== undefined) page.frame = report.frame
      if (page.log) {
        for (const entry of report.entries)
          push(item, { ...entry, text: getPreview(entry.text, 'text/plain') })
      }
      if (page.weinre) page.nodes = report.nodes
      res
        .writeHead(200, { 'cache-control': 'no-store', 'content-type': 'application/json' })
        .end(JSON.stringify({ highlight: item.highlight, inspector: viewer ? page.id : undefined }))
      return true
    } catch {
      return reject(400)
    }
  }
  const readLogs = (id: string): PageState['entries'] =>
    logs
      .filter((item) => item.page === id && item.level !== 'open')
      .slice(-200)
      .map(({ at, level, text, source }) => ({ at, level, text, source }))
  const inspect = (id?: string, highlight?: number, clear?: boolean) => {
    prune()
    return Array.from(pages.values())
      .reverse()
      .map((item, index) => {
        const { page } = item
        if (page.id === id) {
          if (clear) logs = logs.filter((entry) => entry.page !== id)
          if (highlight !== undefined) item.highlight = highlight
        }
        return page.id === id || (!id && index === 0)
          ? { ...page, entries: readLogs(page.id) }
          : { ...page, entries: [], nodes: [] }
      })
  }
  const read = (after = 0): PageConsole => ({
    live: Array.from(pages.values()).filter(
      ({ page, isClosed }) =>
        page.log && page.path !== undefined && !isClosed && Date.now() - page.at < liveMs
    ).length,
    floor,
    entries: logs.filter((item) => item.seq > after)
  })
  const clearLogs = () => {
    logs = []
    floor = seq
  }
  const focus = (id: string) => {
    const view = inspectors.get(id)
    view?.focus()
    return !!view
  }
  return {
    open,
    handle,
    inspect,
    attach,
    focus,
    isWatching,
    watch,
    keep,
    read,
    clearLogs,
    clear: () => {
      for (const key of pages.keys()) remove(key)
      clearLogs()
    }
  }
}
export type Pages = ReturnType<typeof createPages>
export { createPages }
