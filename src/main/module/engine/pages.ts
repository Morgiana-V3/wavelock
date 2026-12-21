/** 按页面分配同源回传地址。Weinre 的目标与检查窗口分开授权。 */
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import type { PageState } from '@/module/debug'
import { privacy } from '../capture'
import { readBuffer } from './transform'
import { routeFor } from './connection'
import type { Plan } from './match'
import client from './page-client.js?raw'
const prefix = '/.well-known/wavelock/page/'
const payload = z.object({
  entries: z
    .array(z.object({ level: z.enum(['log', 'info', 'debug', 'warn', 'error']), text: z.string().max(1000) }))
    .max(30),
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
  const pages = new Map<string, { page: PageState; highlight: number }>()
  const prune = () => {
    for (const [key, item] of pages) if (Date.now() - item.page.at > 3600000) remove(key)
  }
  const open = (plan: Plan, url: URL, localFile = false, script = false) => {
    const log = plan.actions.find((op) => op.type === 'log')?.value
    const weinre = plan.actions.find((op) => op.type === 'weinre')?.value
    if (!log && !weinre) return
    const route = routeFor(url, plan)
    if (
      !localFile &&
      (route.via || route.optionalHost || !['127.0.0.1', 'localhost', '[::1]'].includes(route.hostname))
    )
      return
    prune()
    const bootstrap = (endpoint: string) => {
      const config = JSON.stringify({
        dataset: { endpoint, log: String(Number(!!log)), inspect: String(Number(!!weinre)) }
      })
      return ';(' + client + ')(' + config + ');\n'
    }
    if (script) {
      for (const [endpoint, { page }] of Array.from(pages).reverse()) {
        if (page.origin === url.origin && page.log === log && page.weinre === weinre)
          return bootstrap(endpoint)
      }
    }
    while (pages.size >= 16) remove(pages.keys().next().value!)
    const id = randomUUID()
    const path = prefix + randomUUID()
    pages.set(path, {
      page: { id, origin: url.origin, log, weinre, entries: [], nodes: [], at: Date.now() },
      highlight: -1
    })
    if (script) return bootstrap(path)
    return (
      '<script data-endpoint="' +
      path +
      '" data-log="' +
      Number(!!log) +
      '" data-inspect="' +
      Number(!!weinre) +
      '">(' +
      client +
      ')(document.currentScript);</script>'
    )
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
      const report = payload.parse(JSON.parse((await readBuffer(req, 160 * 1024)).toString()))
      const { page } = item
      page.at = Date.now()
      if (page.log) {
        for (const entry of report.entries)
          page.entries.push({ ...entry, at: page.at, text: privacy.getPreview(entry.text, 'text/plain') })
        page.entries = page.entries.slice(-200)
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
  const inspect = (id?: string, highlight?: number, clear?: boolean) => {
    prune()
    return Array.from(pages.values())
      .reverse()
      .map((item, index) => {
        const { page } = item
        if (page.id === id) {
          if (clear) page.entries = []
          if (highlight !== undefined) item.highlight = highlight
        }
        return page.id === id || (!id && index === 0) ? page : { ...page, entries: [], nodes: [] }
      })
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
    clear: () => {
      for (const key of pages.keys()) remove(key)
    }
  }
}
export type Pages = ReturnType<typeof createPages>
export { createPages }
