/** 在网页开头插入日志脚本。只等到 head 读完，其余内容边收边发，字节和编码保持原样。 */
import { createHash } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { constants, createBrotliDecompress, createGunzip } from 'node:zlib'
import client from './page-client.js?raw'
import { pageScript } from '@/config/page'
import { relaxHeaders, relaxMeta } from './policy'

type Tag = { endpoint: string; origin: string; log: boolean; inspect: boolean; auto: boolean }

/** 等待 head 的字节数和时间上限。服务端分段输出网页时，不能一直扣着不发。 */
const headBytes = 256 * 1024
const headMs = 1000

// 给脚本单独命名，调试工具才能把它和网页自己的代码分开。不能换行，否则网页报错的行号会变。
const code = '(' + client + ')(document.currentScript);//# sourceURL=' + pageScript
const hash = "'sha256-" + createHash('sha256').update(code).digest('base64') + "'"

const encodingOf = (headers: IncomingHttpHeaders) =>
  String(headers['content-encoding'] ?? 'identity').toLowerCase()
const canDecode = (headers: IncomingHttpHeaders) =>
  ['', 'identity', 'gzip', 'x-gzip', 'br'].includes(encodingOf(headers))

/** 请求网页时只声明能解压的格式。 */
const acceptEncoding = (value: unknown) =>
  String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => /^(?:gzip|br)(?:;|$)/i.test(item))
    .join(', ') || 'identity'

/** 自动抓取只针对浏览器打开的页面，接口返回的 HTML 片段不处理。 */
const isPageRequest = (headers: Record<string, unknown>) => {
  const target = headers['sec-fetch-dest']
  if (target) return ['document', 'iframe', 'frame'].includes(String(target))
  return (
    String(headers.accept ?? '').includes('text/html') && headers['x-requested-with'] !== 'XMLHttpRequest'
  )
}

const decodeStream = (response: Readable, headers: IncomingHttpHeaders) => {
  const encoding = encodingOf(headers)
  if (!encoding || encoding === 'identity') return response
  // 站点提前结束压缩流时，浏览器仍会显示已收到的部分。
  const decoder =
    encoding === 'br'
      ? createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH })
      : createGunzip({ finishFlush: constants.Z_SYNC_FLUSH })
  response.once('error', (error) => decoder.destroy(error))
  return response.pipe(decoder)
}

const place = (html: string) => {
  const start =
    /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  if (start) return start.index + start[0].length
  if (/<(?:body|meta|title|script)\b/i.test(html)) return html.startsWith('\xef\xbb\xbf') ? 3 : 0
  // 没有网页结构的内容可能只是片段，不改动。
  return -1
}

const injectPage = async (response: Readable, headers: IncomingHttpHeaders, tag: Tag) => {
  const source = decodeStream(response, headers)
  const iterator = source.iterator({ destroyOnReturn: false })
  const timer = new AbortController()
  const late = delay(headMs, 'late' as const, { signal: timer.signal }).catch(() => 'late' as const)
  const read = () => {
    const next = iterator.next() as Promise<IteratorResult<Buffer>>
    // 错误在下一次读取时处理，这里只避免未处理的拒绝。
    next.catch(() => undefined)
    return next
  }
  let head = Buffer.alloc(0)
  let pending = read()
  let isEnded = false
  try {
    while (true) {
      const item = await Promise.race([pending, late])
      if (item === 'late') break
      if (item.done) {
        isEnded = true
        break
      }
      head = Buffer.concat([head, item.value])
      pending = read()
      if (head.length >= headBytes || /<\/head\s*>|<body\b/i.test(head.toString('latin1'))) break
    }
  } finally {
    timer.abort()
  }
  for (const name of [
    'content-length',
    'content-encoding',
    'transfer-encoding',
    'etag',
    'last-modified',
    'accept-ranges',
    'content-md5',
    'digest',
    'content-digest',
    'repr-digest'
  ])
    delete headers[name]
  headers['cache-control'] = 'no-store'
  // 标签和脚本都是 ASCII，按单字节处理不会破坏 GBK 等编码的正文。
  const html = head.toString('latin1')
  const type = String(headers['content-type'] ?? '')
  const isWide = /charset\s*=\s*["']?utf-?16/i.test(type) || /^(?:\xff\xfe|\xfe\xff)/.test(html)
  const offset = isWide ? -1 : place(html)
  if (offset >= 0) {
    const grant = { hash, endpoint: tag.origin + tag.endpoint }
    relaxHeaders(headers, grant)
    // 浏览器只在开头一小段里找编码声明，插入脚本后可能找不到，改由响应头声明。
    const charset = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([\w-]+)/i.exec(html)?.[1]
    if (charset && !/charset\s*=/i.test(type) && !html.startsWith('\xef\xbb\xbf'))
      headers['content-type'] = type.replace(/;?\s*$/, '') + '; charset=' + charset
    const script =
      `<script data-endpoint="${tag.endpoint}" data-log="${Number(tag.log)}"` +
      ` data-inspect="${Number(tag.inspect)}" data-auto="${Number(tag.auto)}">${code}</script>`
    head = Buffer.from(html.slice(0, offset) + script + relaxMeta(html.slice(offset), grant), 'latin1')
  }
  const output = Readable.from(
    (async function* () {
      if (head.length) yield head
      while (!isEnded) {
        const item = await pending
        if (item.done) return
        yield item.value
        pending = read()
      }
    })(),
    { objectMode: false }
  )
  output.once('close', () => {
    source.destroy()
    response.destroy()
  })
  return Object.assign(output, { headers })
}

/** 开发脚本单独打开时没有 HTML 可以插入，把同一份代码放进脚本开头。 */
const bootstrap = (tag: Tag) =>
  ';(' +
  client +
  ')(' +
  JSON.stringify({
    dataset: {
      endpoint: tag.endpoint,
      log: String(Number(tag.log)),
      inspect: String(Number(tag.inspect)),
      auto: '0'
    }
  }) +
  ');'

export type { Tag }
export { acceptEncoding, bootstrap, canDecode, injectPage, isPageRequest }
