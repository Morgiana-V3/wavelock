/** 只用本机回环服务验证 WAVELOCK 的实际处理链，不修改用户证书、规则和系统代理。 */
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import { connect as tcpConnect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { WebSocketServer } from 'ws'
import { createRoot, addSites, issue } from '@/main/module/certificate/identity'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { openProxy } from '@/main/module/proxy'
import { createRuleService } from '@/main/module/rule'

const fixture = async () => {
  const home = await mkdtemp(join(tmpdir(), 'wavelock-engine-test-'))
  const file = join(home, 'profiles-v3.json')
  const settings = await createRuleService(file)
  const engine = settings.engine
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({
    engine,
    getRules: settings.getRules,
    port: 0,
    capture,
    isRecordingAll: () => false
  })
  const origin = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        url: req.url,
        host: req.headers.host,
        tag: req.headers['x-tag'],
        bridge: req.headers['x-wavelock-bridge']
      })
    )
  })
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  onTestFinished(async () => {
    proxy.close()
    settings.close()
    origin.closeAllConnections()
    origin.close()
    await rm(home, { recursive: true, force: true })
  })
  const address = origin.address()
  if (!address || typeof address === 'string') throw new Error('测试服务未启动')
  const edit = (text: string) =>
    settings.update({
      kind: 'editRules',
      profileId: settings.activeId,
      revision: settings.ruleRevision,
      text
    })
  const send = (path = '/api/user', method = 'GET', host = 'demo.test') =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: proxy.port, method, path: 'http://' + host + path, agent: false },
        (res) => {
          const parts: Buffer[] = []
          res.on('data', (data) => parts.push(data))
          res.on('error', reject)
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(parts).toString()
            })
          )
        }
      )
      req.on('error', reject)
      req.end()
    })
  return { edit, settings, engine, send, capture, origin, proxy, file, port: address.port }
}

describe('规则原文与代理', () => {
  it('路径替换保留主机，头部替换区分首个匹配和全局替换', async () => {
    const { port, send, edit, origin } = await fixture()
    await edit(
      [
        'demo.test 127.0.0.1:' +
          port +
          ' pathReplace://123=abc ua://test-agent referer://https://app.test/start',
        'demo.test reqHeaders://{args} headerReplace://req.x-tag:test=new',
        'demo.test resHeaders://(x-list=test-test) headerReplace://res.X-list:/test/g=new cache://no-store',
        '``` args',
        'x-tag: test-test',
        'x-env: staging',
        '```'
      ].join('\n')
    )
    const received = once(origin, 'request')
    const result = await send('/123?value=123')
    expect(JSON.parse(result.body)).toMatchObject({
      url: '/abc?value=abc',
      host: 'demo.test',
      tag: 'new-test'
    })
    expect((await received)[0].headers).toMatchObject({
      'x-env': 'staging',
      'user-agent': 'test-agent',
      referer: 'https://app.test/start'
    })
    expect(result.headers).toMatchObject({
      'x-list': 'new-new',
      'cache-control': 'no-store',
      pragma: 'no-cache'
    })
    await edit('demo.test 127.0.0.1:' + port + ' pathReplace://({"/^old-([0-9]+)/":"new-$1"}) cache://60')
    const next = await send('/old-99?old-99')
    expect(JSON.parse(next.body).url).toBe('/new-99?old-99')
    expect(next.headers['cache-control']).toBe('max-age=60')
  })
  it('显式 x 规则建连失败后走原地址，普通规则失败不重试', async () => {
    const { port, send, edit, origin } = await fixture()
    const offline = createServer()
    offline.listen(0, '127.0.0.1')
    await once(offline, 'listening')
    const address = offline.address()
    if (!address || typeof address === 'string') throw new Error('临时端口无效')
    await new Promise<void>((resolve) => offline.close(() => resolve()))
    const host = '127.0.0.1:' + port
    const calls: string[] = []
    origin.on('request', (req) => calls.push(req.method + ' ' + req.url))
    for (const op of ['host', 'proxy', 'http-proxy', 'https-proxy', 'socks']) {
      const mapping = op + '://127.0.0.1:' + address.port
      await edit(host + ' ' + mapping)
      expect((await send('/submit', 'POST', host)).status).toBe(502)
      await edit(host + ' x' + mapping)
      expect((await send('/submit', 'POST', host)).status).toBe(200)
    }
    expect(calls).toEqual(Array(5).fill('POST /submit'))
  })
  it('xproxy 建连成功后沿用绝对路径，业务失败不重放', async () => {
    const { port, send, edit, origin } = await fixture()
    const requests: string[] = []
    const via = createServer((req, res) => {
      requests.push(req.url ?? '')
      res.writeHead(503).end('busy')
    })
    via.listen(0, '127.0.0.1')
    await once(via, 'listening')
    onTestFinished(() => {
      via.closeAllConnections()
      via.close()
    })
    const address = via.address()
    if (!address || typeof address === 'string') throw new Error('临时端口无效')
    const host = '127.0.0.1:' + port
    const sent = vi.fn()
    origin.on('request', sent)
    await edit(host + ' xproxy://127.0.0.1:' + address.port)
    expect((await send('/api?x=1', 'POST', host)).status).toBe(503)
    expect(requests).toEqual(['http://' + host + '/api?x=1'])
    expect(sent).not.toHaveBeenCalled()
  })
  it('协议继承和跳过首条操作实际转发到下一条规则', async () => {
    const { port, send, edit } = await fixture()
    await edit(
      [
        'demo.test http://127.0.0.1:1/',
        'demo.test //127.0.0.1:' + port + '/next/',
        'demo.test skip://operation=http://127.0.0.1:1/'
      ].join('\n')
    )
    const result = await send('/api?a=1')
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body).url).toBe('/next/api?a=1')
  })
  it('按原顺序执行同域名的多条操作，切换注释即时生效', async () => {
    const { edit, settings, send, port, file, capture } = await fixture()
    const text = [
      '## 环境',
      '',
      '  demo.test   127.0.0.1:' + port + '  # 保留备注',
      'demo.test reqHeaders://(x-tag=hello) resHeaders://(x-a=one)',
      'demo.test resHeaders://(x-b=two)',
      'demo.test statusCode://201 resBody://(first) includeFilter://m:POST',
      'demo.test/api statusCode://202 resBody://(second) includeFilter://m:POST',
      '# demo.test statusCode://203 resBody://(third) lineProps://important',
      ''
    ].join('\n')
    await edit(text)
    expect(settings.getRules()).toHaveLength(6)
    const first = await send('/api/user?x=1')
    expect(first.headers).toMatchObject({ 'x-a': 'one', 'x-b': 'two' })
    expect(JSON.parse(first.body)).toEqual({ url: '/api/user?x=1', host: 'demo.test', tag: 'hello' })
    expect(capture.getRequests()[0].ruleIds).toHaveLength(3)
    expect((await send('/api/user', 'POST')).status).toBe(201)
    const last = settings.getRules().at(-1)!
    await settings.update({ kind: 'toggle', id: last.id })
    expect((await send()).status).toBe(203)
    expect(settings.ruleText).toBe(text.replace('# demo.test statusCode', 'demo.test statusCode'))
    await settings.update({ kind: 'toggle', id: last.id })
    const stored = JSON.parse(await readFile(file, 'utf8'))
    expect(stored.profiles[0].ruleText).toBe(text)
    expect(stored.profiles[0].rules).toBeUndefined()
  }, 15000)

  it('保留反向写法、多模式、过滤器、内嵌 Values 和多行规则', async () => {
    const { settings, edit, send, port } = await fixture()
    const source = [
      '127.0.0.1:' + port + ' demo.test other.test',
      '``` data.json',
      '{"note":"a # b"}',
      '```',
      'demo.test/data file://{data.json} excludeFilter://*/data/skip/*',
      'line`',
      ' demo.test',
      ' resHeaders://(x-test=hot)',
      '`'
    ].join('\n')
    await edit(source)
    expect(settings.getRules()).toHaveLength(3)
    expect(settings.getRules()[0].row?.patterns).toEqual(['demo.test', 'other.test'])
    expect(JSON.parse((await send('/data')).body)).toEqual({ note: 'a # b' })
    const skipped = await send('/data/skip/x')
    expect(JSON.parse(skipped.body).url).toBe('/data/skip/x')
    expect(skipped.headers['x-test']).toBe('hot')
    const line = settings.getRules()[2]
    await settings.update({ kind: 'toggle', id: line.id })
    expect((await send()).headers['x-test']).toBeUndefined()
    await settings.update({ kind: 'toggle', id: line.id })
    expect(settings.ruleText).toBe(source)
  }, 15000)

  it('proxyHostOnly 与 host 跨行共同生效，未匹配 host 的请求不经过上游', async () => {
    const { edit, port, send } = await fixture()
    const connections: string[] = []
    const upstream = createServer()
    upstream.on('connect', (req, socket, head) => {
      connections.push(req.url ?? '')
      const target = tcpConnect(port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) target.write(head)
        target.pipe(socket).pipe(target)
      })
      socket.on('error', () => target.destroy())
      target.on('error', () => socket.destroy())
      socket.on('close', () => target.destroy())
      onTestFinished(() => {
        socket.destroy()
        target.destroy()
      })
    })
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    onTestFinished(() => {
      upstream.close()
    })
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('上游代理未启动')
    await edit(
      [
        'demo.test 127.0.0.1:' + port,
        '* proxy://127.0.0.1:' + address.port + ' lineProps://proxyHostOnly'
      ].join('\n')
    )
    expect(JSON.parse((await send()).body).host).toBe('demo.test')
    expect(connections).toEqual(['127.0.0.1:' + port])
    expect((await send('/direct', 'GET', '127.0.0.1:' + port)).status).toBe(200)
    expect(connections).toHaveLength(1)
  }, 15000)

  it('hide 保留代理行为且不写入请求记录，disable 可取消隐藏', async () => {
    const { edit, port, send, capture } = await fixture()
    const text = 'demo.test 127.0.0.1:' + port + ' enable://hide'
    await edit(text)
    expect((await send()).status).toBe(200)
    expect(capture.getRequests()).toHaveLength(0)
    await edit(text + '\ndemo.test disable://hide')
    expect((await send()).status).toBe(200)
    expect(capture.getRequests()).toHaveLength(1)
  }, 15000)

  it('预览草稿不改动当前规则，按协议、路径段、通配域名和行条件命中', async () => {
    const { edit, engine } = await fixture()
    const source = [
      '***.demo.test/api http://127.0.0.1:8080/mock/ excludeFilter://*/api/shared/*',
      '$demo.test/user statusCode://403 includeFilter://m:PUT includeFilter://m:POST',
      'disable://capture ***.demo.test:443',
      'https://demo.test resHeaders://(x-secure=true)',
      'wss://demo.test ws://127.0.0.1:8081'
    ].join('\n')
    await edit(source)
    const check = (url: string, method = 'GET', text?: string) => engine.inspect({ url, method, text })
    const version = engine.version
    expect((await check('http://demo.test/api', 'GET', 'demo.test statusCode://400'))[0].matcher).toBe(
      'statusCode://400'
    )
    expect((await check('http://a.b.demo.test/api/user?id=2'))[0].url).toBe(
      'http://127.0.0.1:8080/mock/user?id=2'
    )
    expect(await check('http://demo.test/apix')).toEqual([])
    expect(await check('http://demo.test/api/shared/a')).toEqual([])
    expect(await check('http://demo.test/user')).toEqual([])
    expect((await check('http://demo.test/user?a=1', 'POST'))[0].matcher).toBe('statusCode://403')
    expect((await check('wss://demo.test/socket')).map((item) => item.matcher)).toEqual([
      'disable://capture',
      'ws://127.0.0.1:8081'
    ])
    expect(engine.match({ url: 'tunnel://demo.test:443', method: 'CONNECT' }).tunnel).toBe(true)
    expect(engine.match({ url: 'tunnel://demo.test:8443', method: 'CONNECT' }).tunnel).toBe(false)
    expect(engine.version).toBe(version)
  })

  it('未知操作独立跳过，无法判断的过滤器不会放宽作用范围', async () => {
    const { edit, send, port, settings } = await fixture()
    const source = [
      'demo.test 127.0.0.1:' + port + ' unknownAction://test',
      'demo.test statusCode://409 excludeFilter://resH.x-ok=yes',
      'demo.test file://{missing}',
      'demo.test 127.0.0.1:1'
    ].join('\n')
    await edit(source)
    expect(settings.ruleText).toBe(source)
    expect(settings.getRules().map((rule) => rule.row?.unsupported)).toEqual([
      ['unknownAction'],
      ['excludeFilter'],
      ['file'],
      undefined
    ])
    expect((await send()).status).toBe(200)
  })

  it('内嵌请求字段和响应合并可随规则开关生效', async () => {
    const { edit, send, port } = await fixture()
    await edit(
      [
        'demo.test 127.0.0.1:' + port + ' urlParams://(mode=local) reqHeaders://(x-tag=edited)',
        'demo.test resMerge://({"mode":"dev"}) resHeaders://(x-from=app) replaceStatus://201'
      ].join('\n')
    )
    const result = await send('/api?a=1')
    expect(result.status).toBe(201)
    expect(result.headers['x-from']).toBe('app')
    expect(JSON.parse(result.body)).toEqual({
      url: '/api?a=1&mode=local',
      host: 'demo.test',
      tag: 'edited',
      mode: 'dev'
    })
  })

  it('目标拒绝连接时只返回本机提示，不暴露运行时版本、主机名和调用栈', async () => {
    const { edit, port, send, origin } = await fixture()
    await edit('demo.test 127.0.0.1:' + port)
    await new Promise<void>((resolve) => origin.close(() => resolve()))
    const result = await send()
    expect(result.status).toBe(502)
    expect(result.body).toContain('WAVELOCK')
    expect(result.body).toContain('拒绝连接')
    expect(result.body).not.toMatch(/whistle|node:|TCPConnectWrap|Host:|From:/i)
  })

  it('在已选 HTTPS 站点区分 HTTPS 和 WSS 操作，回环握手及子协议正常', async () => {
    const { edit, proxy, origin, port } = await fixture()
    const sites = ['https://demo.test']
    const vault = { seal: (value: string) => Buffer.from(value), open: (data: Buffer) => data.toString() }
    const bundle = addSites(await createRoot(vault), vault, sites)
    const identities = await issue({ bundle, sites, vault, signal: new AbortController().signal })
    await proxy.startHttps(identities, { onSecure: vi.fn(), onFailure: vi.fn() })
    const open = async () => {
      const req = request({
        host: '127.0.0.1',
        port: proxy.port,
        path: 'demo.test:443',
        method: 'CONNECT',
        agent: false
      })
      const ready = once(req, 'connect')
      req.end()
      const [response, socket] = await ready
      expect(response.statusCode).toBe(200)
      const client = tlsConnect({
        socket,
        servername: 'demo.test',
        ca: bundle.root,
        rejectUnauthorized: true
      })
      await once(client, 'secureConnect')
      onTestFinished(() => {
        client.destroy()
      })
      return client
    }
    await edit(
      [
        'https://demo.test 127.0.0.1:' + port + ' reqHeaders://(x-tag=secure)',
        'http://demo.test statusCode://403',
        'wss://demo.test ws://127.0.0.1:' + port
      ].join('\n')
    )
    const secure = await open()
    secure.write('GET /https?ok=1 HTTP/1.1\r\nHost: demo.test\r\nConnection: close\r\n\r\n')
    let message = ''
    for await (const chunk of secure) message += chunk
    expect(message).toContain('200 OK')
    expect(message).toContain('"host":"demo.test","tag":"secure"')
    const sockets = new WebSocketServer({ server: origin })
    onTestFinished(() => {
      for (const client of sockets.clients) client.terminate()
      sockets.close()
    })
    const handshake = async () => {
      const ws = await open()
      const reply = once(ws, 'data')
      ws.write(
        'GET /hmr?test=1 HTTP/1.1\r\nHost: demo.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n'
      )
      const result = (await reply)[0].toString()
      ws.destroy()
      return result
    }
    expect(await handshake()).toMatch(/101 Switching Protocols[\s\S]*sec-websocket-protocol: vite-hmr/i)

    const mapping = 'demo.test/ 127.0.0.1:' + port + ' enable://proxyHost excludeFilter://*/shared/*'
    const hmr = 'wss://demo.test wss://127.0.0.1:' + port + ' enable://proxyHost'
    await edit(mapping + '\n' + hmr)
    const login = await open()
    const received = once(origin, 'request')
    login.write(
      'POST /api/login HTTP/1.1\r\nHost: demo.test\r\nConnection: close\r\nContent-Length: 2\r\n' +
        'Cookie: csrf=test\r\nX-CSRF-Token: test\r\nAuthorization: Bearer test\r\n\r\n{}'
    )
    let reply = ''
    for await (const chunk of login) reply += chunk
    expect(reply).toContain('200 OK')
    expect((await received)[0].headers).toMatchObject({
      host: 'demo.test',
      cookie: 'csrf=test',
      'x-csrf-token': 'test',
      authorization: 'Bearer test'
    })

    const upgraded = once(origin, 'upgrade')
    expect(await handshake()).toMatch(/101 Switching Protocols[\s\S]*sec-websocket-protocol: vite-hmr/i)
    expect((await upgraded)[0].url).toBe('/hmr?test=1')

    await edit(mapping + '\n' + hmr + ' disable://auto2http')
    expect(await handshake()).toContain('502 Proxy Error')
  }, 15000)
})
