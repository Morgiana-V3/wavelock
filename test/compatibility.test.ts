/** 协议兼容回归只使用虚构域名、临时目录及本机回环服务。 */
import { createServer as createTcp } from 'node:net'
import { runInNewContext } from 'node:vm'
import * as addresses from '@/main/module/mobile/address'
import QRCode from 'qrcode'
import { openLan } from '@/main/module/mobile/proxy'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, onTestFinished } from 'vitest'
import { createEngine } from '@/main/module/engine'
import { createCapture } from '@/main/module/capture'
import { observeFrames } from '@/main/module/capture/frames'
import { createBreaks } from '@/main/module/debug/break'
import { archive, restore } from '@/main/module/debug/archive'
import { compose, replay } from '@/main/module/debug/compose'
import { openProxy } from '@/main/module/proxy'
import type { Frame } from '@/module/debug'

const url = 'http://app.test/api'
const setup = async () => {
  const engine = createEngine()
  const capture = createCapture(vi.fn())
  const breaks = createBreaks()
  const server = createServer(async (req, res) => {
    let value = ''
    for await (const part of req) value += part
    res.writeHead(201, { 'content-type': 'application/json', 'x-mock': 'yes' })
    res.end(
      JSON.stringify({ value, host: req.headers.host, tag: req.headers['x-tag'], cookie: req.headers.cookie })
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = server.address()
  if (!endpoint || typeof endpoint === 'string') throw new Error('端口无效')
  const base = 'app.test 127.0.0.1:' + endpoint.port
  const proxy = await openProxy({
    port: 0,
    capture,
    engine,
    getRules: () => [],
    breaks,
    isRecordingAll: () => true
  })
  const send = async (body: string) => {
    const req = request({
      host: '127.0.0.1',
      port: proxy.port,
      path: url,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      agent: false
    })
    req.end(body)
    const [res] = await once(req, 'response')
    let response = ''
    for await (const part of res) response += part
    return { status: res.statusCode, headers: res.headers, response }
  }
  onTestFinished(() => {
    breaks.clear()
    proxy.close()
    server.close()
    capture.clear()
    engine.close()
  })
  return { engine, capture, base, send, breaks }
}
it('匹配最终目标的 host，单星号不跨段，目标只包含指定捕获内容', async () => {
  const engine = createEngine()
  const text = '^app.test/a/*/b http://backend.test/$1\nbackend.test 127.0.0.1:8080'
  const hits = await engine.inspect({ url: 'https://app.test/a/one/b?x=1', method: 'GET', text })
  expect(hits.map((h) => h.name)).toEqual(['rule', 'host'])
  expect(hits[0].url).toBe('http://backend.test/one')
  expect(hits[1].port).toBe('8080')
  expect(await engine.inspect({ url: 'https://app.test/a/one/two/b', method: 'GET', text })).toEqual([])
  expect(
    (
      await engine.inspect({
        url: 'https://app.test/a/one/two/b',
        method: 'GET',
        text: text.replace('/*/', '/**/')
      })
    )[0]?.url
  ).toBe('http://backend.test/one/two')
})
it('请求体、请求头和响应过滤各自在报文到达时执行', async () => {
  const { engine, base, send } = await setup()
  await engine.apply(
    [
      base,
      'app.test reqMerge://({"a":1}) includeFilter://b:hello',
      'app.test reqHeaders://(x-tag=ok) includeFilter://reqH.content-type:json',
      'app.test resHeaders://(x-match=ok) includeFilter://s:201',
      'app.test resHeaders://(x-no=no) includeFilter://s:200',
      'app.test resMerge://({"matched":true}) includeFilter://resH.x-mock:yes',
      'app.test resCors://* reqCookies://(mode=dev) resCookies://(session=example)'
    ].join('\n')
  )
  const r = await send('{"key":"hello"}')
  expect(r.headers['x-match']).toBe('ok')
  expect(r.headers['x-no']).toBeUndefined()
  expect(r.headers['access-control-allow-origin']).toBe('*')
  expect(r.headers['set-cookie']).toEqual(['session=example'])
  const data = JSON.parse(r.response)
  expect(data).toMatchObject({ matched: true, tag: 'ok', cookie: 'mode=dev' })
  expect(JSON.parse(data.value)).toEqual({ key: 'hello', a: 1 })
  expect(JSON.parse(JSON.parse((await send('{}')).response).value)).toEqual({})
})
it('外部规则快照、脚本和文本替换在同一环境生效', async () => {
  const { engine, send } = await setup()
  await engine.apply(
    [
      '@{mock}',
      '```mock',
      'app.test file://(hello) resReplace://(hello=world) plugin://{tag}',
      '```',
      '```tag',
      'if (phase === "res") rules.push("resHeaders://(x-plugin=yes)")',
      '```'
    ].join('\n')
  )
  const r = await send('')
  expect(r.response).toBe('world')
  expect(r.headers['x-plugin']).toBe('yes')
})
it('请求规则集按外层和内层条件匹配，支持多组引用与共享值', async () => {
  const { engine, send, base } = await setup()
  const text = [
    'app.test/api reqRules://{mock} reqRules://{tail} includeFilter://m:POST',
    base,
    '```mock',
    'app.test/else file://(wrong)',
    '* file://{page} resType://text',
    '```',
    '```page',
    'hello',
    '```',
    '```tail',
    '* resAppend://(test)',
    '```'
  ].join('\n')
  await engine.apply(text)
  expect((await send('')).response).toBe('hellotest')
  expect((await engine.inspect({ url, method: 'GET' })).map((hit) => hit.name)).toEqual(['host'])
  expect(engine.project('app.test reqRules://{a}\n```a\n* reqRules://{a}\n```')[0].inactive).toBe(true)
})
it('响应规则集只在收到响应后执行，保留请求目标与上传内容', async () => {
  const { engine, send, base } = await setup()
  await engine.apply(
    [
      base,
      'app.test resRules://{post}',
      '```post',
      '* file://(bad) reqBody://(changed)',
      '* resHeaders://(x-dev=yes) includeFilter://s:201',
      '* resBody://(wrong) includeFilter://s:404',
      '* attachment://季度.csv',
      '```'
    ].join('\n')
  )
  const result = await send('real')
  expect(result.status).toBe(201)
  expect(JSON.parse(result.response).value).toBe('real')
  expect(result.headers['x-dev']).toBe('yes')
  expect(result.headers['content-disposition']).toBe('attachment; filename="%E5%AD%A3%E5%BA%A6.csv"')
})
it('按最终响应类型选择正文，HTML 按样式、标记和脚本顺序组合，204 保持空响应', async () => {
  const { engine, send } = await setup()
  const rules = 'app.test file://(original) htmlBody://(view) cssBody://(style) jsBody://(script)'
  for (const [extra, result] of [
    ['', '<style>style</style>\r\nview\r\n<script>script</script>'],
    [' resType://css', 'style'],
    [' resType://js', 'script'],
    [' resType://json', 'original'],
    [' replaceStatus://204', '']
  ]) {
    await engine.apply(rules + extra)
    expect((await send('')).response).toBe(result)
  }
})
it('资源目录按剩余路径映射，越界访问失败', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wl-static-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'example.json'), '{"ok":true}')
  const { engine, capture, base } = await setup()
  const draft = { url: url + '/example.json', method: 'GET' as const, headers: {}, body: '' }
  await engine.apply('app.test/api/ file://./')
  expect((await compose(draft, capture, engine, [], 0, root)).data).toBe('{"ok":true}')
  await engine.apply('app.test/api/ file://../')
  expect((await compose(draft, capture, engine, [], 0, root)).status).toBe(404)
  await engine.apply(base + '\napp.test/api/ xfile://./')
  expect((await compose(draft, capture, engine, [], 0, root)).data).toBe('{"ok":true}')
  const missing = { ...draft, url: url + '/missing.json', method: 'POST' as const, body: 'hello' }
  const forwarded = await compose(missing, capture, engine, [], 0, root)
  expect(forwarded.status).toBe(201)
  expect(JSON.parse(forwarded.data).value).toBe('hello')
  await engine.apply(base + '\napp.test/api/ file://./')
  expect((await compose(missing, capture, engine, [], 0, root)).status).toBe(404)
})
it('构造、完整重放和 HAR 往返', async () => {
  const { capture, engine, base } = await setup()
  await engine.apply(base)
  const result = await compose(
    { url, method: 'POST', headers: { authorization: 'Bearer test-secret' }, body: '{}' },
    capture,
    engine,
    [],
    0
  )
  expect(result.status).toBe(201)
  const draft = await replay(capture, result.id)
  expect(draft.headers.authorization).toBe('Bearer test-secret')
  expect((await compose(draft, capture, engine, [], 0)).status).toBe(201)
  const { data } = await archive(capture)
  expect(data).toContain('test-secret')
  capture.clear()
  expect(restore(capture, data).count).toBe(2)
  expect(capture.getRequests()[0].status).toBe(201)
})
it('请求断点改写和响应断点终止', async () => {
  const { breaks, send, engine, base } = await setup()
  await engine.apply(base)
  breaks.set({ kind: 'break', stage: 'request', match: '/api' })
  const pending = send('before')
  await vi.waitFor(() => expect(breaks.state().pending).toHaveLength(1))
  breaks.release({ kind: 'release', id: breaks.state().pending[0].id, abort: false, body: 'after' })
  expect(JSON.parse((await pending).response).value).toBe('after')
  breaks.set({ kind: 'break', stage: 'response', match: '/api' })
  const response = send('hello')
  await vi.waitFor(() => expect(breaks.state().pending).toHaveLength(1))
  breaks.release({ kind: 'release', id: breaks.state().pending[0].id, abort: true })
  expect((await response).status).toBe(403)
})
it('仅在旁路解码分片和掩码，不改动连接字节', () => {
  const items: Frame[] = []
  const push = observeFrames('send', (f) => items.push(f))
  const data = Buffer.from([1, 130, 1, 2, 3, 4, 105, 103, 128, 3, 108, 108, 111])
  const copy = Buffer.from(data)
  push(data.subarray(0, 6))
  push(data.subarray(6))
  expect(items[0].text).toBe('hello')
  expect(data).toEqual(copy)
})

it('与 Whistle 2.9.85 的地址过滤对照，域名与路径分开匹配', async () => {
  const engine = createEngine()
  onTestFinished(() => engine.close())
  const check = async (path: string, pattern = '*/shared/*') =>
    (
      await engine.inspect({
        method: 'GET',
        url: 'http://app.test/' + path,
        text: 'app.test 127.0.0.1:8080 excludeFilter://' + pattern
      })
    ).length
  expect(await check('shared/a/b')).toBe(0)
  expect(await check('sub/shared/file')).toBe(1)
  expect(await check('app.js')).toBe(1)
  expect(await check('comm-htdocs/file', 'comm-htdocs')).toBe(1)
  expect(await check('comm-htdocs/file', '*/comm-htdocs')).toBe(0)
})

it('请求与响应支持正则捕获组替换', async () => {
  const { engine, base, send } = await setup()
  await engine.apply(
    [
      base,
      'app.test reqReplace://({"/item-([0-9]+)/g":"id-$1"})',
      'app.test resReplace://({"/id-(3)/":"number-$1"})'
    ].join('\n')
  )
  const response = await send('item-1 item-3')
  expect(JSON.parse(response.response).value).toBe('id-1 number-3')
})
it('SOCKS5 使用域名握手并在同一连接中发送 HTTP', async () => {
  const { engine, send } = await setup()
  const received: string[] = []
  const socks = createTcp((socket) => {
    socket.once('data', (greeting) => {
      received.push(greeting.toString('hex'))
      socket.write(Buffer.from([5, 0]))
      socket.once('data', (address) => {
        received.push(address.subarray(5, -2).toString(), String(address.readUInt16BE(address.length - 2)))
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]))
        socket.once('data', (data) => {
          received.push(data.toString().split('\r\n')[0])
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nyes')
        })
      })
    })
  })
  socks.listen(0, '127.0.0.1')
  await once(socks, 'listening')
  onTestFinished(() => {
    socks.close()
  })
  const target = socks.address()
  if (!target || typeof target === 'string') throw new Error('端口错误')
  await engine.apply('app.test socks://127.0.0.1:' + target.port)
  expect((await send('{}')).response).toBe('yes')
  expect(received).toEqual(['050100', 'app.test', '80', 'POST /api HTTP/1.1'])
})
it('手机代理先配对，再读取限定域名的 PAC 与公钥', async () => {
  const { engine, capture } = await setup()
  const fake = vi.spyOn(addresses, 'getAddresses').mockReturnValue([{ name: 'loopback', ip: '127.0.0.1' }])
  const qr = vi.spyOn(QRCode, 'toDataURL')
  onTestFinished(() => {
    fake.mockRestore()
    qr.mockRestore()
  })
  const lan = await openLan(
    '127.0.0.1',
    {
      engine,
      capture,
      port: 0,
      isRecordingAll: () => true,
      getRules: () => [],
      getHttpsSites: () => ['https://app.test']
    },
    () => undefined,
    () => Buffer.from('public')
  )
  onTestFinished(() => lan.close())
  const origin = lan.snapshot()!.origin
  const token = new URL(String(qr.mock.calls[0][0])).hash.slice(1)
  expect((await fetch(origin + '/proxy.pac')).status).toBe(403)
  const pair = await fetch(origin + '/__wavelock__/pair', {
    method: 'POST',
    headers: { 'x-wavelock-pair': token }
  })
  expect(pair.status).toBe(200)
  expect(lan.snapshot()?.isPaired).toBe(true)
  const pac = await (await fetch(origin + '/proxy.pac')).text()
  expect(runInNewContext(pac + ';FindProxyForURL("https://app.test/","app.test")')).toContain(
    new URL(origin).host
  )
  expect(runInNewContext(pac + ';FindProxyForURL("https://other.test/","other.test")')).toBe('DIRECT')
  expect((await fetch(origin + '/ca.cer')).status).toBe(403)
  const cookie = pair.headers.get('set-cookie')!.split(';')[0]
  expect(await (await fetch(origin + '/ca.cer', { headers: { cookie } })).text()).toBe('public')
})

it('引用处决定优先级，列表开关指向资源内的对应行', async () => {
  const engine = createEngine()
  const text = [
    '@{rules}',
    'app.test 127.0.0.1:9000',
    '```rules',
    'app.test 127.0.0.1:8000',
    '# other.test 127.0.0.1:8001',
    '```'
  ].join('\n')
  expect(engine.project(text).map((r) => [r.start, r.enabled])).toEqual([
    [4, true],
    [5, false],
    [2, true]
  ])
  expect((await engine.inspect({ url, method: 'GET', text }))[0].port).toBe('8000')
  expect((await engine.inspect({ url, method: 'GET', text: '# ' + text }))[0].port).toBe('9000')
  engine.close()
})
it('HAR 图片往返校验图片格式并保持预览', async () => {
  const { capture } = await setup()
  const image = 'data:image/png;base64,iVBORw0KGgo='
  const id = capture.start({ url: new URL(url), method: 'GET', source: 'proxy', headers: {}, type: 'image' })
  capture.finish(id, { status: 200, headers: { 'content-type': 'image/png' }, body: { image }, sizeBytes: 8 })
  const a = await archive(capture)
  capture.clear()
  restore(capture, a.data)
  expect((await capture.loadDetail(capture.getRequests()[0].id))?.responsePreview).toEqual({ image })
})
