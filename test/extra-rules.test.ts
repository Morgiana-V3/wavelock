/** 只在回环地址验证规则实际转发、写盘以及同源页面回传。 */
import { once } from 'node:events'
import { gzipSync } from 'node:zlib'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { openProxy } from '@/main/module/proxy'
import { createEngine } from '@/main/module/engine'
import { rowStyle, locationPage } from '@/main/module/engine/presentation'
import { bytePipe } from '@/main/module/engine/stream-hook'
import { overlaps } from '@/main/module/engine/save'

const setup = async () => {
  let received: IncomingHttpHeaders = {}
  const origin = createServer((req, res) => {
    received = req.headers
    res.setHeader('content-type', req.url === '/page' ? 'text/html' : 'text/plain')
    if (req.url === '/binary') {
      res.writeHead(200, 'Custom', {
        'content-type': 'application/octet-stream',
        'content-encoding': 'gzip',
        'Set-Cookie': ['a=demo', 'b=demo']
      })
      res.end(gzipSync(Buffer.from([0, 255, 1, 128])))
    } else if (req.url === '/big') {
      res.setHeader('content-type', 'application/octet-stream')
      res.setHeader('content-encoding', 'gzip')
      res.end(gzipSync(Buffer.alloc(25 * 1024 * 1024, 88)))
    } else if (req.url === '/page') res.end('<html><head></head><body>hello</body></html>')
    else req.pipe(res)
  })
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const address = origin.address()
  if (!address || typeof address === 'string') throw new Error('无端口')
  const engine = createEngine()
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({ port: 0, engine, capture, getRules: () => [], isRecordingAll: () => true })
  const host = 'app.test 127.0.0.1:' + address.port + ' '
  const send = async (path: string, body = '', headers: IncomingHttpHeaders = {}) => {
    const req = request({
      hostname: '127.0.0.1',
      port: proxy.port,
      path: 'http://app.test' + path,
      agent: false,
      method: body ? 'POST' : 'GET',
      headers: { host: 'app.test', 'content-type': 'text/plain', ...headers },
      signal: AbortSignal.timeout(3500)
    })
    req.end(body)
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res) text += chunk
    await Promise.all(engine.output?.pending ?? [])
    return { status: res.statusCode, text }
  }
  onTestFinished(() => {
    proxy.close()
    origin.close()
    capture.clear()
    engine.close()
  })
  return { engine, send, host, capture, received: () => received }
}

it('转发客户端地址、Basic 认证，限定行样式并保存完整报文文件', async () => {
  const { engine, send, host, received, capture } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'wl-output-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  engine.setOutput(root)
  const read = (path: string) => readFile(join(root, path), 'utf8')
  await engine.apply(
    host +
      'auth://dev:sample forwardedFor://`${clientIp}` style://color=@fff&bgColor=red&fontStyle=italic ' +
      'reqWrite://./post.txt reqWriteRaw://./req.http resWrite://./copies/ resWriteRaw://./res.http'
  )
  expect(rowStyle(engine.match({ url: 'http://app.test/echo', method: 'POST' }))).toEqual({
    color: '#fff',
    backgroundColor: 'red',
    fontStyle: 'italic'
  })
  expect(await send('/echo?token=private', 'hello', { cookie: 'session=private' })).toEqual({
    status: 200,
    text: 'hello'
  })
  expect(received().authorization).toBe('Basic ' + Buffer.from('dev:sample').toString('base64'))
  expect(received()['x-forwarded-for']).toBe('127.0.0.1')
  expect(capture.getRequests()[0].style?.backgroundColor).toBe('red')
  expect(await read('post.txt/echo')).toBe('hello')
  expect(await read('copies/echo')).toBe('hello')
  expect(await overlaps(root, join(root, 'copies'))).toBe(true)
  const raw = await read('req.http/echo')
  expect(raw).toContain('POST /echo?token=private HTTP/1.1')
  expect(raw).toContain('cookie: session=private')
  expect(raw).toContain('authorization: Basic ' + Buffer.from('dev:sample').toString('base64'))
  expect(await read('res.http/echo')).toMatch(/^HTTP\/1.1 200 OK[\s\S]*\r\n\r\nhello$/)
  await engine.apply(
    'app.test/echo statusCode://201 reqWrite://./post.txt/echo reqWriteRaw://./local.http resWrite://./bad.cmd'
  )
  expect((await send('/echo', 'other')).status).toBe(201)
  expect(await read('post.txt/echo')).toBe('hello')
  expect(await read('local.http')).toContain('other')
  await expect(read('bad.cmd.201')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('认证配置从资源目录读取，规则切换后优先使用新的账号', async () => {
  const { engine, received, host, send } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'wl-config-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'dev.json'), '{"username":"local","password":"demo"}')
  await engine.apply(host + 'auth://./dev.json')
  const url = new URL('http://app.test/echo')
  const res = await engine.send(url, {
    directory: root,
    plan: engine.match({ url: url.href, method: 'POST' }),
    method: 'POST',
    headers: {},
    body: Buffer.from('ok'),
    signal: AbortSignal.timeout(3000)
  })
  res.resume()
  await once(res, 'end')
  expect(received().authorization).toBe('Basic ' + Buffer.from('local:demo').toString('base64'))
  await engine.apply(host + 'auth://dev:new forwardedFor://192.0.2.5')
  await send('/echo', 'ok')
  expect(received().authorization).toBe('Basic ' + Buffer.from('dev:new').toString('base64'))
  expect(received()['x-forwarded-for']).toBe('192.0.2.5')
})

it('原文模式写出解压后的二进制内容、原始查询及自定义字段，切换目录后保留完整内容', async () => {
  const { engine, host, send } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'wl-original-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  engine.setOutput(root, true)
  await engine.apply(
    host + 'reqWriteRaw://' + root.replaceAll('\\', '/') + '/req/ resWrite://./body/ resWriteRaw://./raw/'
  )
  await send('/binary')
  const bytes = Buffer.from([0, 255, 1, 128])
  expect(await readFile(join(root, 'body/binary'))).toEqual(bytes)
  const raw = await readFile(join(root, 'raw/binary'))
  expect(raw.subarray(-bytes.length)).toEqual(bytes)
  expect(raw.toString()).toContain('HTTP/1.1 200 Custom')
  expect(raw.toString()).toMatch(/Set-Cookie: a=demo\r\nSet-Cookie: b=demo/)
  await send('/big')
  expect((await stat(join(root, 'body/big'))).size).toBe(25 * 1024 * 1024)
  expect((await stat(join(root, 'raw/big'))).size).toBeGreaterThan(25 * 1024 * 1024)
  expect(engine.output?.failed).toBe(0)
  await send('/demo?token=fixture', 'hello', { 'x-demo': 'sent' })
  const text = await readFile(join(root, 'req/demo'), 'utf8')
  expect(text).toContain('POST /demo?token=fixture HTTP/1.1')
  expect(text).toContain('x-demo: sent')
  engine.setOutput(root)
  await send('/masked?token=fixture', 'hello')
  expect(await readFile(join(root, 'req/masked'), 'utf8')).toContain('POST /masked?token=fixture HTTP/1.1')
})

it('本地 Node 包执行动态规则、四个二进制管道阶段并支持热卸载', async () => {
  const { engine, host, send, received } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'wl-plugin-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'package.json'), '{"name":"whistle.demo","main":"index.cjs"}')
  await writeFile(
    join(root, 'index.cjs'),
    [
      'exports.rulesServer=server=>server.on("request",(req,res)=>res.end("* reqHeaders://x-token-test="+req.originalReq.ruleValue))',
      'exports.resRulesServer=server=>server.on("request",(req,res)=>res.end("* resAppend://(!)"))',
      'for(const name of ["reqRead","reqWrite","resRead","resWrite"]){',
      'exports[name]=server=>server.on("request",(req,res)=>{',
      'req.on("data",data=>res.write(data));req.on("end",()=>res.end(":"+name+":"+req.originalReq.pipeValue+req.originalReq.pluginVars[0]+req.originalReq.globalPluginVars[0]))',
      '})}'
    ].join('\n')
  )
  await engine.apply('%demo=g\n' + host + '%demo=l pipe://demo(p) plugin://demo(r) reqAppend://(+)')
  await engine.loadPlugin(root)
  const reply = await send('/echo', 'abc', { 'content-type': 'application/octet-stream' })
  expect(received()['x-token-test']).toBe('r')
  expect(reply.text).toBe('abc:reqRead:plg+:reqWrite:plg:resRead:plg!:resWrite:plg')
  engine.unload('demo')
  expect((await send('/echo', 'abc')).text).toBe('abc+')
  expect(received()['x-token-test']).toBeUndefined()
})

it('全局和按请求变量按插件名隔离，文本管道双向生效，字节管道保留原始顺序', async () => {
  const { engine, send, host } = await setup()
  await engine.apply(
    [
      '%format=global',
      '%other=hidden',
      host + '%format=local pipe://format(test)',
      '```format',
      'if (phase === "wsSend") return bytes.concat(42)',
      'return phase === "req" ? body + pipeValue : body + globalPluginVars.join() + pluginVars.join()',
      '```'
    ].join('\n')
  )
  expect(await send('/echo', 'start')).toEqual({ status: 200, text: 'starttestgloballocal' })
  const stream = bytePipe(engine.match({ url: 'http://app.test/echo', method: 'POST' }), 'wsSend')!
  stream.write(Buffer.from([0, 255]))
  stream.end(Buffer.from([1, 2]))
  const parts: Buffer[] = []
  for await (const chunk of stream) parts.push(chunk)
  expect([...Buffer.concat(parts)]).toEqual([0, 255, 42, 1, 2, 42])
})

it('locationHref 解析相对地址、脚本请求，拒绝非网页跳转', async () => {
  const { engine, send } = await setup()
  await engine.apply('app.test/from/ locationHref://../login')
  expect((await send('/from/start')).text).toContain('<script>window.location.href = "../login"')
  expect((await send('/from/start', '', { 'sec-fetch-dest': 'script' })).text).toBe(
    'window.location.href = "../login";'
  )
  expect(() => locationPage('javascript:void(0)', new URL('https://app.test/'), false)).toThrow()
  await engine.apply('app.test locationHref://replace:../back')
  expect((await send('/from/start')).text).toContain('window.location.replace("../back")')
})

it('本地页面仅允许同源日志和元素回传，规则切换后回传地址失效', async () => {
  const { engine, send, host } = await setup()
  await engine.apply(host + 'log://demo weinre://demo')
  const html = (await send('/page')).text
  const path = html.match(/data-endpoint="([^"]+)"/)?.[1]
  expect(path).toBeTruthy()
  if (!path) return
  // 图标请求拿到首页时不能算作一个页面
  expect((await send('/page', '', { accept: 'image/*,*/*;q=0.8' })).text).not.toContain('data-endpoint')
  expect(engine.pages.inspect()).toHaveLength(1)
  // 注入内容不换行，页面报错的行号才与源文件一致
  expect(html).not.toContain('\n')
  const report = JSON.stringify({
    path: '/page',
    frame: false,
    entries: [{ level: 'warn', text: 'ready' }],
    nodes: [{ tag: 'body', box: '10x20', css: 'block', depth: 1 }]
  })
  const headers = { origin: 'http://app.test', 'content-type': 'application/json' }
  expect((await send(path, report, { ...headers, origin: 'http://other.test' })).status).toBe(403)
  expect((await send(path, report, headers)).status).toBe(200)
  const [page] = engine.pages.inspect()
  expect(page.entries[0].text).toBe('ready')
  expect([page.path, page.frame]).toEqual(['/page', false])
  expect(page.nodes[0].tag).toBe('body')
  engine.pages.inspect(page.id, 0)
  expect(JSON.parse((await send(path, report, headers)).text)).toEqual({ highlight: 0 })
  expect(engine.pages.inspect(page.id, -1, true)[0].entries).toEqual([])
  await engine.apply('')
  expect((await send(path, report, headers)).status).toBe(404)
})
