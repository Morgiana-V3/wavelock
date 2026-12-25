/** 本地模拟项目、SSO 和公司上游，测试证书只在当前测试进程内信任。 */
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request, type IncomingMessage } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { connect, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tls, getCACertificates, setDefaultCACertificates } from 'node:tls'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { addSites, createRoot, issue, wipe } from '@/main/module/certificate/identity'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import { routeFor } from '@/main/module/engine/connection'
import { openProxy } from '@/main/module/proxy'

const listen = async (server: Server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => {
    server.close()
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('回环服务启动失败')
  return addr.port
}

const reference = async (rules: string) => {
  const home = await mkdtemp(join(tmpdir(), 'wl-routing-'))
  const child = fork(new URL('./behavior-reference.mjs', import.meta.url), [], {
    cwd: home,
    execArgv: [],
    silent: true
  })
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit')
      child.kill()
      await closed
    }
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const ready = once(child, 'message', { signal: AbortSignal.timeout(9000) })
  child.send({ home, rules, capture: true })
  return (await ready)[0] as { port: number; ca: string }
}

const upstreamRule = (port: number) =>
  '* proxy://127.0.0.1:' +
  port +
  ' lineProps://proxyHostOnly excludeFilter://127.0.0.1 excludeFilter://localhost'

it('普通过滤器检查来源，host=<local> 检查映射目标，排除后继续选择下一条上游', () => {
  const engine = createEngine()
  const check = (text: string, address = 'https://app.test/') => {
    const plan = engine.match({ url: address, text, method: 'GET' })
    return routeFor(new URL(address), plan)
  }
  const base = 'app.test 127.0.0.1:8099 enable://proxyHost\n192.0.2.17 auth.test enable://proxyHost\n'
  const filtered = base + upstreamRule(12639) + ' excludeFilter://host=<local>'
  expect(check(base + upstreamRule(12639))).toMatchObject({ via: { port: 12639 }, autoHttp: true })
  expect(check(filtered).via).toBeUndefined()
  expect(check(filtered, 'https://auth.test/').via?.port).toBe(12639)
  expect(check(filtered + '\n* proxy://127.0.0.1:9999 includeFilter://host=127.0.0.1').via?.port).toBe(9999)
  expect(
    check(
      'app.test/dir 127.0.0.1:8099/dir\n* proxy://127.0.0.1:8999 excludeFilter://127.0.0.1',
      'https://app.test/dir/a'
    ).via
  ).toBeUndefined()
  engine.close()
})

it('本机 URL 改写只在目标和实际直连地址均为回环时沿用会话', () => {
  const engine = createEngine()
  onTestFinished(() => engine.close())
  const url = 'https://app.test/api/user'
  const route = (target: string) => {
    const plan = engine.match({ url, text: 'app.test/api ' + target, method: 'POST' })
    const result = routeFor(new URL(url), plan)
    expect(result.url.origin).not.toBe(new URL(url).origin)
    return result
  }
  expect(route('http://localhost:36012').keepSession).toBe(true)
  expect(route('http://127.0.0.1:36012/new').keepSession).toBe(true)
  expect(route('https://[::1]:36012/new').keepSession).toBe(true)
  expect(route('http://localhost.other.test:36012/new').keepSession).toBe(false)
  expect(route('http://localhost:36012/new\nlocalhost host://192.0.2.17')).toMatchObject({
    hostname: '192.0.2.17',
    keepSession: false
  })
  expect(route('http://other.test:36012/new\nother.test host://127.0.0.1')).toMatchObject({
    hostname: '127.0.0.1',
    keepSession: false
  })
  expect(route('http://localhost:36012/new\nlocalhost proxy://127.0.0.1:12639')).toMatchObject({
    via: { port: 12639 },
    keepSession: false
  })
})

it('回环映射只在建连失败时换地址，双栈同端口优先原地址，POST 不重复提交', async () => {
  const engine = createEngine()
  onTestFinished(() => engine.close())
  const received: unknown[] = []
  const serve = (family: string) =>
    createServer(async (req, res) => {
      let data = ''
      for await (const chunk of req) data += chunk
      received.push([family, req.headers.host, req.url, data])
      res.writeHead(family === 'v4' ? 503 : 200).end()
    })
  const v6 = serve('v6')
  v6.listen(0, '::1')
  await once(v6, 'listening')
  onTestFinished(() => {
    v6.close()
  })
  const address = v6.address()
  if (!address || typeof address === 'string') throw new Error('缺少测试端口')
  const port = address.port
  const send = async (host: string) => {
    const url = new URL('https://app.test/api/edit?x=1')
    const text = 'app.test/api http://' + host + ':' + port + '/local'
    const response = await engine.send(url, {
      plan: engine.match({ url: url.href, text, method: 'POST' }),
      method: 'POST',
      headers: {},
      body: Buffer.from('demo'),
      signal: AbortSignal.timeout(4000)
    })
    response.resume()
    await once(response, 'end')
    return response.statusCode
  }
  expect(await send('127.0.0.1')).toBe(200)
  const v4 = serve('v4')
  v4.listen(port, '127.0.0.1')
  await once(v4, 'listening')
  onTestFinished(() => {
    v4.close()
  })
  expect(await send('127.0.0.1')).toBe(503)
  expect(await send('[::1]')).toBe(200)
  expect(received).toEqual([
    ['v6', '127.0.0.1:' + port, '/local/edit?x=1', 'demo'],
    ['v4', '127.0.0.1:' + port, '/local/edit?x=1', 'demo'],
    ['v6', '[::1]:' + port, '/local/edit?x=1', 'demo']
  ])
})

it('公共路径、固定 IP 登录、上游隧道和 Vite 热更新与参考代理的真实报文一致', async () => {
  const sites = ['https://app.test', 'https://auth.test', 'https://127.0.0.1']
  const vault = { seal: (data: string) => Buffer.from(data), open: (data: Buffer) => data.toString() }
  const bundle = addSites(await createRoot(vault), vault, sites)
  const identities = await issue({ bundle, sites, vault, signal: new AbortController().signal })
  const previous = getCACertificates()
  setDefaultCACertificates([...previous, bundle.root])
  onTestFinished(() => {
    setDefaultCACertificates(previous)
    wipe(identities)
  })
  const seen: unknown[] = []
  const record = (req: IncomingMessage) => {
    seen.push([
      req.method,
      req.headers.host,
      req.url,
      req.headers.cookie,
      req.headers.authorization,
      req.headers['x-csrf-token']
    ])
  }
  const app = createServer((req, res) => {
    record(req)
    res.end('app')
  })
  const ws = new WebSocketServer({ server: app })
  ws.on('connection', (client, req) => {
    record(req)
    client.send('ready')
  })
  onTestFinished(() => {
    for (const client of ws.clients) client.terminate()
    ws.close()
  })
  const appPort = await listen(app)
  const assets = httpsServer(identities[2], (req, res) => {
    record(req)
    res.end('shared')
  })
  const assetPort = await listen(assets)
  const cookies = ['session=demo; Path=/; Secure; HttpOnly', 'state=ok; Path=/; SameSite=Lax']
  const location = 'https://app.test/callback?code=fixture&state=ok'
  const login = httpsServer(identities[1], (req, res) => {
    record(req)
    res.writeHead(302, { location, 'set-cookie': cookies })
    res.end()
  })
  login.on('secureConnection', (socket) => seen.push(Reflect.get(socket, 'servername')))
  const loginPort = await listen(login)
  const via = createServer()
  const connections = new Set<string>()
  via.on('connect', (req, socket, head) => {
    connections.add(req.url ?? '')
    if (req.headers.cookie || req.headers.authorization) seen.push('隧道握手携带了业务字段')
    const dest = req.url === '192.0.2.17:443' ? loginPort : appPort
    const peer = connect(dest, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) peer.write(head)
      peer.pipe(socket).pipe(peer)
    })
    socket.on('error', () => peer.destroy())
    socket.on('close', () => peer.destroy())
    peer.on('error', () => socket.destroy())
    peer.on('close', () => socket.destroy())
  })
  const viaPort = await listen(via)
  const rules = [
    'app.test/api http://localhost:' + appPort + '/local',
    'app.test/comm-htdocs 127.0.0.1:' + assetPort + '/comm-htdocs',
    'app.test 127.0.0.1:' + appPort + ' enable://proxyHost',
    'wss://app.test wss://127.0.0.1:' + appPort + ' enable://proxyHost',
    '192.0.2.17 auth.test enable://proxyHost',
    '192.0.2.17 auth.test',
    upstreamRule(viaPort)
  ].join('\n')
  const engine = createEngine()
  await engine.apply(rules)
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({ engine, port: 0, capture, getRules: () => [], isRecordingAll: () => true })
  onTestFinished(() => {
    proxy.close()
    capture.clear()
    engine.close()
  })
  await proxy.startHttps(identities.slice(0, 2), { onSecure: vi.fn(), onFailure: vi.fn() })
  const exercise = async ({ port, ca }: { port: number; ca: string }, bypassLocal: boolean) => {
    seen.length = 0
    connections.clear()
    const send = async (host: string, path: string, upgrade = false) => {
      const signal = AbortSignal.timeout(5000)
      const tunnel = request({
        hostname: '127.0.0.1',
        port,
        method: 'CONNECT',
        path: host + ':443',
        headers: { host: host + ':443' },
        agent: false,
        signal
      })
      const ready = once(tunnel, 'connect', { signal })
      tunnel.end()
      const [, socket] = await ready
      const client = tls({ socket, servername: host, ca })
      try {
        await once(client, 'secureConnect', { signal })
        const headers = {
          host,
          cookie: 'session=demo',
          authorization: 'Bearer demo',
          'x-csrf-token': 'ok',
          ...(upgrade
            ? {
                connection: 'Upgrade',
                upgrade: 'websocket',
                'sec-websocket-protocol': 'vite-hmr',
                'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
                'sec-websocket-version': '13'
              }
            : { connection: 'close' })
        }
        const req = request({
          method: host === 'auth.test' || path.startsWith('/api/') ? 'POST' : 'GET',
          hostname: host,
          path,
          headers,
          createConnection: () => client,
          signal
        })
        const replied = once(req, upgrade ? 'upgrade' : 'response', { signal })
        req.end()
        const [res, , head] = await replied
        if (upgrade) {
          expect(res.headers['sec-websocket-protocol']).toBe('vite-hmr')
          let frame: Buffer = head
          while (frame.length < 7) frame = Buffer.concat([frame, (await once(client, 'data', { signal }))[0]])
          expect(frame.subarray(2, 7).toString()).toBe('ready')
        } else {
          res.resume()
          await once(res, 'end', { signal })
        }
        return res as IncomingMessage
      } finally {
        client.destroy()
      }
    }
    expect((await send('app.test', '/api/session?id=1')).statusCode).toBe(200)
    expect((await send('app.test', '/comm-htdocs/a.js?v=2')).statusCode).toBe(200)
    const redirect = await send('auth.test', '/login')
    expect(redirect.statusCode).toBe(302)
    expect(redirect.headers['set-cookie']).toEqual(cookies)
    expect(redirect.headers.location).toBe(location)
    const next = new URL(redirect.headers.location!)
    expect((await send(next.host, next.pathname + next.search)).statusCode).toBe(200)
    expect((await send('app.test', '/?token=demo', true)).statusCode).toBe(101)
    expect([...connections].sort()).toEqual(
      bypassLocal ? ['192.0.2.17:443'] : ['127.0.0.1:' + appPort, '192.0.2.17:443']
    )
    return [...seen]
  }
  const fields = ['session=demo', 'Bearer demo', 'ok']
  const expected = [
    ['POST', 'localhost:' + appPort, '/local/session?id=1', ...fields],
    ['GET', '127.0.0.1:' + assetPort, '/comm-htdocs/a.js?v=2', ...fields],
    'auth.test',
    ['POST', 'auth.test', '/login', ...fields],
    ['GET', 'app.test', '/callback?code=fixture&state=ok', ...fields],
    ['GET', '127.0.0.1:' + appPort, '/?token=demo', ...fields]
  ]
  for (const bypassLocal of [false, true]) {
    const text = rules + (bypassLocal ? ' excludeFilter://host=<local>' : '')
    if (process.env.WAVELOCK_WHISTLE_REF)
      expect(await exercise(await reference(text), bypassLocal)).toEqual(expected)
    await engine.apply(text)
    expect(await exercise({ port: proxy.port, ca: bundle.root }, bypassLocal)).toEqual(expected)
  }
}, 25000)
