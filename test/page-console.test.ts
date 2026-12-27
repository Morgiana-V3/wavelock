/** 默认抓取命中规则的网页日志：匹配范围、安全策略、编码、流式插入和规则切换。 */
import { once } from 'node:events'
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { brotliCompressSync, gzipSync, deflateSync } from 'node:zlib'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import { relaxMeta, relaxPolicy } from '@/main/module/engine/policy'
import { openProxy } from '@/main/module/proxy'

const html = '<!doctype html><html><head><title>页面</title></head><body>内容</body></html>'
const browser = { accept: 'text/html,application/xhtml+xml', 'accept-encoding': 'gzip, deflate, br, zstd' }

const setup = async (answer: (response: ServerResponse) => void) => {
  let received: IncomingHttpHeaders = {}
  const origin = createServer((req, res) => {
    received = req.headers
    answer(res)
  })
  // 127.0.0.2 不算本机页面，用来代表远程服务器。
  origin.listen(0, '127.0.0.2')
  await once(origin, 'listening')
  const address = origin.address()
  if (!address || typeof address === 'string') throw new Error('无端口')
  const engine = createEngine()
  engine.pages.watch(true)
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({ port: 0, engine, capture, getRules: () => [], isRecordingAll: () => true })
  onTestFinished(() => {
    proxy.close()
    origin.close()
    capture.clear()
    engine.close()
  })
  const open = async (path = '/', headers: IncomingHttpHeaders = browser, body = '') => {
    const req = request({
      hostname: '127.0.0.1',
      port: proxy.port,
      path: 'http://app.test' + path,
      agent: false,
      method: body ? 'POST' : 'GET',
      headers: { host: 'app.test', ...headers },
      signal: AbortSignal.timeout(4000)
    })
    req.end(body)
    const [res] = await once(req, 'response')
    return res
  }
  const send = async (...input: Parameters<typeof open>) => {
    const res = await open(...input)
    const chunks: Buffer[] = []
    for await (const chunk of res) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    return { status: res.statusCode, headers: res.headers, bytes, text: bytes.toString() }
  }
  const report = (page: string, data: object) =>
    send(
      /data-endpoint="([^"]+)"/.exec(page)![1],
      { origin: 'http://app.test', 'content-type': 'application/json' },
      JSON.stringify({ path: '/', frame: false, nodes: [], entries: [], ...data })
    )
  const rule = 'app.test 127.0.0.2:' + address.port
  return { engine, send, open, report, rule, received: () => received }
}
const page = (extra: Record<string, string> = {}, body: Buffer | string = html) =>
  setup((res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...extra }).end(body))

it('远程网页命中规则就插入，内容其余部分不变', async () => {
  const { engine, send, rule, received } = await page({ etag: '"1"' })
  await engine.apply(rule)
  const reply = await send('/', { ...browser, 'if-none-match': '"1"' })
  expect(reply.text).toContain('<head><script data-endpoint=')
  expect(reply.text.replace(/<script.*?<\/script>/, '')).toBe(html)
  expect(reply.text).not.toContain('\n')
  expect(reply.headers['cache-control']).toBe('no-store')
  expect(reply.headers.etag).toBeUndefined()
  expect(received()['if-none-match']).toBeUndefined()
  expect(received()['accept-encoding']).toBe('gzip, br')
})

it('全局规则、接口请求和关闭开关时都不插入', async () => {
  const { engine, send, rule } = await page()
  const has = async (headers?: IncomingHttpHeaders) =>
    (await send('/', headers)).text.includes('data-endpoint')
  const target = rule.split(' ')[1]
  for (const text of ['* ', '/.*/ ', 'http://* ', '^** ']) {
    await engine.apply(text + target)
    expect([text, await has()]).toEqual([text, false])
  }
  await engine.apply('* resHeaders://x-test=1\n' + rule)
  expect(await has()).toBe(true)
  await engine.apply('* ' + target + ' includeFilter://app.test')
  expect(await has()).toBe(true)
  await engine.apply(rule)
  expect(await has({ accept: '*/*' })).toBe(false)
  expect(await has({ ...browser, 'x-requested-with': 'XMLHttpRequest' })).toBe(false)
  expect(await has({ ...browser, 'sec-fetch-dest': 'empty' })).toBe(false)
  // 安卓 WebView 会在这个字段里带上包名
  expect(await has({ ...browser, 'x-requested-with': 'com.demo.game' })).toBe(true)
  engine.pages.watch(false)
  expect(await has()).toBe(false)
  await engine.apply(rule + ' log://demo')
  expect(await has()).toBe(true)
})

it('压缩和 GBK 页面不会乱码，无法识别的内容原样返回', async () => {
  const gbk = Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"><title>'),
    Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
    Buffer.from('</title></head><body></body></html>')
  ])
  let body = gzipSync(gbk)
  let encoding = 'gzip'
  const { engine, send, rule } = await setup((res) =>
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding }).end(body)
  )
  await engine.apply(rule)
  for (const [name, zip] of [
    ['gzip', gzipSync],
    ['br', brotliCompressSync]
  ] as const) {
    encoding = name
    body = zip(gbk)
    const reply = await send()
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.headers['content-type']).toBe('text/html; charset=gbk')
    expect(reply.bytes.includes(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))).toBe(true)
    expect(reply.text).toContain('data-endpoint')
  }
  encoding = 'deflate'
  body = deflateSync(gbk)
  expect((await send()).bytes.equals(body)).toBe(true)
  encoding = 'identity'
  body = Buffer.from('<li>片段</li>')
  expect((await send()).text).toBe('<li>片段</li>')
})

it('网页分段输出时先发送已收到的部分', async () => {
  let finish = () => {}
  const { engine, open, rule } = await setup((res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.write('<html><head></head><body>first')
    finish = () => res.end('last</body></html>')
  })
  await engine.apply(rule)
  const res = await open()
  let text = ''
  for await (const chunk of res) {
    text += chunk
    if (text.includes('first') && !text.includes('last')) finish()
  }
  expect(text).toMatch(/first.*last<\/body><\/html>$/)
})

it('只放行日志脚本和回传地址，其余安全策略保留', async () => {
  const grant = { hash: "'sha256-x'", endpoint: 'http://a.test/log' }
  const relax = (policy: string) => relaxPolicy(policy, grant)
  expect(relax("default-src 'self'; img-src *")).toBe(
    "default-src 'self'; img-src *; script-src 'self' 'sha256-x'"
  )
  expect(relax("default-src 'none'")).toBe(
    "default-src 'none'; script-src 'sha256-x'; connect-src http://a.test/log"
  )
  // 加入哈希会让 unsafe-inline 失效，已经允许内联时不能再加。
  expect(relax("script-src 'self' 'unsafe-inline'; connect-src api.test")).toBe(
    "script-src 'self' 'unsafe-inline'; connect-src api.test http://a.test/log"
  )
  expect(relax("script-src 'nonce-1' 'unsafe-inline' 'strict-dynamic'")).toContain(
    "'strict-dynamic' 'sha256-x'"
  )
  expect(relax('frame-ancestors none')).toBe('frame-ancestors none')
  expect(relaxMeta(`<meta http-equiv="Content-Security-Policy" content="connect-src 'none'">`, grant)).toBe(
    '<meta http-equiv="Content-Security-Policy" content="connect-src http://a.test/log">'
  )
  const { engine, send, rule } = await page({
    'content-security-policy': "default-src 'self', script-src a.test"
  })
  await engine.apply(rule + ' weinre://demo')
  const reply = await send()
  expect(reply.headers['content-security-policy']).toMatch(
    /^default-src 'self'; script-src 'self' 'sha256-[^']+', script-src a\.test 'sha256-[^']+'$/
  )
  expect(reply.text).toContain('data-inspect="0"')
})

it('日志汇总到控制台，改规则后仍命中的网页继续记录', async () => {
  const { engine, send, report, rule } = await page()
  await engine.apply(rule)
  const { text } = await send('/shop?token=secret')
  const value = {
    kind: 'object',
    text: '{a: 1}',
    items: [{ name: 'a', value: { kind: 'number', text: '1' } }]
  }
  const entry = { level: 'log', text: '{"a":1}', parts: [value], source: 'http://app.test/a.js:1:2' }
  expect((await report(text, { entries: [entry] })).status).toBe(200)
  const first = engine.pages.read()
  expect(first.live).toBe(1)
  expect(first.entries.map(({ level, text, name }) => [level, text, name])).toEqual([
    ['open', 'http://app.test/shop', 'app.test/shop'],
    ['log', '{"a":1}', 'app.test/shop']
  ])
  expect(first.entries[1].parts).toEqual([value])
  expect(engine.pages.read(first.entries[1].seq).entries).toEqual([])

  await engine.apply(rule + ' resHeaders://x-test=1')
  expect((await report(text, { entries: [{ level: 'warn', text: 'again' }] })).status).toBe(200)
  engine.pages.clearLogs()
  expect(engine.pages.read()).toMatchObject({ floor: 3, entries: [] })
  expect((await report(text, { closing: true })).status).toBe(200)
  expect(engine.pages.read().live).toBe(0)
  await engine.apply('other.test 127.0.0.1:1')
  expect((await report(text, {})).status).toBe(404)
})
