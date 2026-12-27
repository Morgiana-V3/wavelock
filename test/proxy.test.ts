/** 所有请求只在本机回环测试服务之间流动。测试证书只传给单次测试连接。 */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import { createServer as createHttps } from 'node:https'
import { createServer as createTcp, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as connectTls } from 'node:tls'
import { runInNewContext } from 'node:vm'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocket } from 'ws'
import { limit } from '@/config/limit'
import { createEngine } from '@/main/module/engine'
import { filterHeaders } from '@/main/module/relay'
import { createCapture } from '@/main/module/capture'
import { createPac, openProxy, pickUpstream } from '@/main/module/proxy'
import { createForm, parseForm, inferMode, type Action, type Rule } from '@/module/rule'

const loopback = '127.0.0.1'
const listen = async (server: Server) => {
  server.listen(0, loopback)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法获取测试地址')
  onTestFinished(() => {
    server.close()
  })
  return address.port
}
const createRule = (source: string, action: Action): Rule => {
  const draft = createForm()
  const parsed = parseForm({ ...draft, source, mode: inferMode(source), action })
  if (!parsed.success) throw new Error(parsed.message)
  return parsed.rule
}

const createContext = async (rules: Rule[] = []) => {
  const capture = createCapture(vi.fn())
  const config = { all: false, rules }
  const setup = { port: 0, capture, getRules: () => config.rules, isRecordingAll: () => config.all }
  const proxy = await openProxy(setup)
  onTestFinished(() => proxy.close())
  const send = (url: string, body?: string, headers: IncomingHttpHeaders = {}) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const operation = request(
        { host: loopback, port: proxy.port, method: body ? 'POST' : 'GET', path: url, headers, agent: false },
        (response) => {
          const data: Buffer[] = []
          response.on('data', (chunk: Buffer) => data.push(chunk))
          response.on('error', reject)
          response.on('end', () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(data)
            })
          )
        }
      )
      operation.on('error', reject)
      operation.end(body)
    })
  const tunnel = async (destination: string) => {
    const operation = request({
      host: loopback,
      port: proxy.port,
      method: 'CONNECT',
      path: destination,
      agent: false
    })
    const ready = once(operation, 'connect')
    operation.end()
    const [response, socket] = await ready
    return { status: response.statusCode as number, socket: socket as import('node:net').Socket }
  }
  return { proxy, send, capture, config, setup, tunnel }
}

const upstream = async () => {
  const server = createServer(async (req, res) => {
    const data: Buffer[] = []
    for await (const chunk of req) data.push(Buffer.from(chunk))
    const body = Buffer.concat(data).toString()
    const url = new URL(req.url!, 'http://localhost')
    if (url.pathname === '/large') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('1'.repeat(limit.previewBytes + 10000))
      return
    }
    if (url.pathname === '/gzip') {
      res
        .writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
        .end(gzipSync('{"message":"压缩响应","password":"private-pwd"}'))
      return
    }
    if (url.pathname === '/empty') {
      res.writeHead(204).end()
      return
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': 'hidden=123',
      connection: 'close'
    })
    res.end(
      JSON.stringify({
        method: req.method,
        url: req.url,
        host: req.headers.host,
        body,
        hasAuth: Boolean(req.headers.authorization),
        hasCookie: Boolean(req.headers.cookie),
        hasProxyAuth: Boolean(req.headers['proxy-authorization'])
      })
    )
  })
  const port = await listen(server)
  return { address: loopback + ':' + port, origin: 'http://' + loopback + ':' + port }
}

describe('按规则单独使用本机上游代理', () => {
  it('HTTP 发送目标 IP 和原 Host，隧道只转交目标地址，未选中的规则直连', async () => {
    const calls: unknown[] = []
    const viaServer = createServer((req, res) => {
      calls.push([req.url, req.headers.host, req.headers.cookie, req.headers['proxy-authorization']])
      res.end('ok')
    })
    viaServer.on('connect', (req, socket) => {
      calls.push([req.url, req.headers.host])
      socket.on('error', () => socket.destroy())
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(socket)
    })
    const via = '127.0.0.1:' + (await listen(viaServer))
    const { send, tunnel, config, proxy } = await createContext([
      createRule('assets.dev.test', { kind: 'host', address: '192.0.2.23', via })
    ])
    const result = await send('http://assets.dev.test/path?id=3', undefined, {
      cookie: 'session',
      'proxy-authorization': 'private'
    })
    expect(result.body.toString()).toBe('ok')
    expect(calls[0]).toEqual(['http://192.0.2.23:80/path?id=3', 'assets.dev.test', 'session', undefined])
    const { status, socket } = await tunnel('assets.dev.test:443')
    expect(status).toBe(200)
    expect(calls[1]).toEqual(['192.0.2.23:443', '192.0.2.23:443'])
    const read = once(socket, 'data')
    socket.write('echo')
    expect((await read)[0].toString()).toBe('echo')
    const closed = once(socket, 'close')
    config.rules.length = 0
    proxy.refresh()
    await closed
    const { origin } = await upstream()
    expect((await send(origin + '/')).status).toBe(200)
    expect(calls).toHaveLength(2)
    config.rules.push(
      createRule('loop.test', { kind: 'host', address: '192.0.2.5', via: '127.0.0.1:' + proxy.port })
    )
    expect((await send('http://loop.test/')).status).toBe(508)
    expect((await tunnel('loop.test:443')).status).toBe(508)
  })
  it('上游拒绝 CONNECT 时不直接访问目标，排除路径不改写也不记录', async () => {
    const viaServer = createServer()
    viaServer.on('connect', (_req, socket) =>
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
    )
    const via = '127.0.0.1:' + (await listen(viaServer))
    const { origin } = await upstream()
    const { send, tunnel, capture, config } = await createContext([
      createRule('assets.test', { kind: 'host', address: '192.0.2.11', via }),
      createRule(origin, { kind: 'host', address: '192.0.2.12', via, exclude: '/shared/' })
    ])
    config.all = true
    expect((await send(origin + '/shared/file.js')).status).toBe(200)
    expect(capture.getRequests()).toHaveLength(0)
    expect((await tunnel('assets.test:443')).status).toBe(502)
  })
})

describe('手机全部流量经过本机代理', () => {
  it('未命中规则的请求转给电脑的上游代理并记录，命中规则和例外地址不经过它', async () => {
    const calls: string[] = []
    const viaServer = createServer((req, res) => {
      calls.push(String(req.url))
      res.end('via')
    })
    viaServer.on('connect', (req, socket) => {
      calls.push(String(req.url))
      socket.on('error', () => socket.destroy())
      socket.end('HTTP/1.1 200 Connection Established\r\n\r\n')
    })
    const server = '127.0.0.1:' + (await listen(viaServer))
    const { address, origin } = await upstream()
    const capture = createCapture(vi.fn())
    const rules = [createRule('api.test', { kind: 'host', address })]
    let isAll = true
    const proxy = await openProxy({
      port: 0,
      capture,
      getRules: () => rules,
      isRecordingAll: () => isAll,
      pickUpstream: (host) => pickUpstream({ server, bypass: ['<local>', '*.skip.test'] }, host)
    })
    onTestFinished(() => proxy.close())
    const open = (method: string, path: string) =>
      new Promise<number>((resolve, reject) => {
        const operation = request({ host: loopback, port: proxy.port, method, path, agent: false })
        operation.on('response', (response) =>
          response.resume().on('end', () => resolve(response.statusCode ?? 0))
        )
        operation.on('connect', (response, socket) => {
          socket.destroy()
          resolve(response.statusCode ?? 0)
        })
        operation.on('error', reject)
        operation.end()
      })
    expect(await open('GET', 'http://other.test/a?b=1')).toBe(200)
    expect(await open('CONNECT', 'secure.test:443')).toBe(200)
    expect(calls).toEqual(['http://other.test:80/a?b=1', 'secure.test:443'])
    expect(await open('GET', 'http://api.test/ok')).toBe(200)
    expect(await open('GET', origin + '/local')).toBe(200)
    expect(await open('GET', 'http://name.skip.test/')).toBe(502)
    expect(calls).toHaveLength(2)
    expect(capture.getRequests()).toHaveLength(5)
    isAll = false
    expect(await open('GET', 'http://other.test/quiet')).toBe(200)
    expect(calls).toHaveLength(3)
    expect(capture.getRequests()).toHaveLength(5)
  })

  it('例外规则与电脑系统代理的写法一致', () => {
    const pick = (host: string) =>
      pickUpstream({ server: 'p:1', bypass: ['<local>', '10.*', '*.corp.test', 'a.b.test'] }, host)
    for (const host of ['localhost', '127.0.0.9', '[::1]', 'printer', '10.2.3.4', 'X.corp.test', 'a.b.test'])
      expect(pick(host)).toBeUndefined()
    for (const host of ['corp.test', 'a-b.test', 'aXb.test', '110.1.1.1', '[2001:db8::1]'])
      expect(pick(host)).toBe('p:1')
    expect(pickUpstream(undefined, 'x.test')).toBeUndefined()
  })
})

describe('本机 HTTP 代理', () => {
  it('把域名指向测试服务，保留路径、原始 Host 和请求体，完整记录请求和响应', async () => {
    const { address } = await upstream()
    const rule = createRule('api.test', { kind: 'host', address })
    const { send, capture } = await createContext([rule])
    const payload = '{"message":"hello","token":"private-token"}'
    const result = await send('http://api.test:8088/profile?name=1', payload, {
      'content-type': 'application/json',
      authorization: 'secret',
      cookie: 'secret',
      'proxy-authorization': 'secret'
    })
    expect(result.status).toBe(200)
    expect(result.headers['set-cookie']).toEqual(['hidden=123'])
    expect(JSON.parse(result.body.toString())).toEqual({
      method: 'POST',
      host: 'api.test:8088',
      url: '/profile?name=1',
      body: payload,
      hasAuth: true,
      hasCookie: true,
      hasProxyAuth: false
    })
    const [row] = capture.getRequests()
    expect(row).toMatchObject({
      rule: 'host',
      ruleId: rule.id,
      status: 200,
      method: 'POST',
      source: 'proxy',
      resource: 'api'
    })
    const detail = capture.getDetail(row.id)!
    expect(detail.destination).toContain('Host api.test:8088')
    expect(detail.requestBody).toContain('private-token')
    expect(detail.responseBody).toContain('private-token')
    expect(detail.requestBody).toContain('hello')
    expect(detail.responseHeaders['set-cookie']).toBe('hidden=123')
    expect(detail.requestHeaders.authorization).toBe('secret')
  })
  it('目录替换、精确模拟与停用规则无需重启代理，暂停时仍执行规则', async () => {
    const { address, origin } = await upstream()
    const main = createRule('api.test', { kind: 'host', address })
    const directory = createRule('api.test/api/', {
      kind: 'forward',
      origin: origin + '/mock/',
      replacePrefix: true
    })
    const mock = createRule('api.test/api/account', {
      kind: 'mock',
      status: 503,
      json: '{"offline":true}',
      delayMs: 3
    })
    const { send, capture, config } = await createContext([main, directory, mock])
    const result = await send('http://api.test/api/user?q=%2B')
    expect(JSON.parse(result.body.toString())).toMatchObject({ host: address, url: '/mock/user?q=%2B' })
    // URL 转发和 statusCode 同属主操作，同类默认取先匹配项。resBody 仍会叠加。
    const merged = await send('http://api.test/api/account')
    expect(merged.status).toBe(200)
    expect(merged.body.toString()).toBe('{"offline":true}')
    config.rules = [mock, directory, main]
    const user = await send('http://api.test/api/account')
    expect(user.status).toBe(503)
    expect(user.body.toString()).toBe('{"offline":true}')
    capture.toggle()
    config.rules = [{ ...mock, isEnabled: false }, directory, main]
    const time = await send('http://api.test/api/account')
    expect(JSON.parse(time.body.toString()).url).toBe('/mock/account')
    expect(capture.getRequests()).toHaveLength(3)
    capture.toggle()
    config.rules = [main]
    expect(JSON.parse((await send('http://api.test/api/account')).body.toString()).url).toBe('/api/account')
  })
  it('未命中照常访问但不记录，显式忽略优先于全部记录，直连请求保留原站字段', async () => {
    const { origin } = await upstream()
    const { config, send, capture } = await createContext([createRule(origin + '/ignore', { kind: 'skip' })])
    const plain = await send(origin + '/original', undefined, {
      authorization: 'yes',
      cookie: 'yes',
      'proxy-authorization': 'no'
    })
    expect(JSON.parse(plain.body.toString())).toMatchObject({
      hasAuth: true,
      hasCookie: true,
      hasProxyAuth: false
    })
    expect(plain.headers['set-cookie']).toHaveLength(1)
    expect(capture.getRequests()).toHaveLength(0)
    config.all = true
    expect((await send(origin + '/ignore')).status).toBe(200)
    expect(capture.getRequests()).toHaveLength(0)
    const result = await send(origin + '/empty?token=hidden')
    expect(result.status).toBe(204)
    expect(capture.getRequests()).toHaveLength(1)
    expect(capture.getRequests().at(-1)!.url).toContain('token=hidden')
  })
  it('流式传递超过预览上限的正文并按上限解压文本', async () => {
    const { origin } = await upstream()
    const { send, capture } = await createContext([createRule(origin, { kind: 'observe' })])
    expect((await send(origin + '/large')).body.length).toBe(limit.previewBytes + 10000)
    const result = await send(origin + '/gzip')
    expect(result.headers['content-encoding']).toBe('gzip')
    const [large, gzip] = capture.getRequests()
    expect(capture.getDetail(large.id)?.responseBody).toContain('预览上限')
    expect(capture.getDetail(gzip.id)?.responseBody).toContain('压缩响应')
    expect(capture.getDetail(gzip.id)?.responseBody).toContain('private-pwd')
  })
  it('响应头到达后取消转发不会遗留异常', async () => {
    const controller = new AbortController()
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.write('start')
      setTimeout(() => controller.abort(), 20)
    })
    const port = await listen(server)
    const engine = createEngine()
    onTestFinished(engine.close)
    const url = new URL('http://127.0.0.1:' + port + '/page')
    const response = await engine.send(url, {
      method: 'GET',
      headers: {},
      body: Buffer.alloc(0),
      signal: controller.signal,
      plan: engine.match({ url: url.href, method: 'GET', headers: {} })
    })
    expect(response.statusCode).toBe(200)
    await expect(
      (async () => {
        for await (const part of response) expect(String(part)).toBe('start')
      })()
    ).rejects.toThrow()
  })
  it('本地项目预览不传递凭据和跨来源字段，普通代理保留端到端字段', () => {
    const fields = {
      cookie: 'private',
      authorization: 'private',
      connection: 'x-hop',
      'x-hop': '1',
      'content-type': 'application/json',
      'set-cookie': ['private']
    }
    expect(filterHeaders(fields, 'mappedRequest')).toEqual({ 'content-type': 'application/json' })
    expect(filterHeaders(fields, 'mappedResponse')).not.toHaveProperty('set-cookie')
    expect(filterHeaders(fields, 'pass')).toEqual({
      cookie: 'private',
      authorization: 'private',
      'content-type': 'application/json',
      'set-cookie': ['private']
    })
  })
  it('拒绝递归、非代理请求与错误的代理端口，关闭后释放端口', async () => {
    const { proxy, send, setup } = await createContext()
    await expect(openProxy({ ...setup, port: proxy.port })).rejects.toMatchObject({ code: 'PORT_USED' })
    expect((await send('http://127.0.0.1:' + proxy.port + '/self')).status).toBe(508)
    expect((await send('/')).status).toBe(400)
    expect((await send('http://alice:pw@127.0.0.1/')).status).toBe(400)
    expect((await send('/proxy.pac', undefined, { host: 'unrelated.test' })).status).toBe(400)
    proxy.close()
    const reopened = await openProxy({ ...setup, port: proxy.port })
    reopened.close()
  })
})

describe('浏览器扩展规则同步', () => {
  it('扩展连接只收到版本号，不包含规则内容，断开后释放状态', async () => {
    const { proxy, config, capture } = await createContext()
    const address = 'ws://127.0.0.1:' + proxy.port + '/wavelock/sync/rules'
    const socket = new WebSocket(address, { origin: 'chrome-extension://' + 'a'.repeat(32) })
    const receive = async () => String((await once(socket, 'message'))[0])
    const initial = await receive()
    expect(initial).toMatch(/^v\d+$/)
    expect(proxy.getExtension()).toBe('rules')
    const update = receive()
    config.rules.push(createRule('api.wavelock.test', { kind: 'observe' }))
    proxy.refresh()
    const next = await update
    expect(next).toMatch(/^v\d+$/)
    expect(next).not.toEqual(initial)
    expect(capture.getRequests()).toEqual([])
    const closed = once(socket, 'close')
    socket.close()
    await closed
    await vi.waitFor(() => expect(proxy.getExtension()).toBeNull())
  })

  it('网页和其他非扩展来源无法建立同步连接', async () => {
    const { proxy, capture } = await createContext()
    for (const origin of ['https://page.example', 'chrome-extension://bad-id', 'null']) {
      const socket = new WebSocket('ws://127.0.0.1:' + proxy.port + '/wavelock/sync/https', { origin })
      const [error] = await once(socket, 'error')
      expect(error.message).toContain('403')
      expect(proxy.getExtension()).toBeNull()
    }
    expect(capture.getRequests()).toEqual([])
  })
})

describe('按域名接入与长连接', () => {
  it('PAC 只路由匹配的域名，规则目标和正文不会写入配置', async () => {
    const rules = [
      createRule('api.test', { kind: 'host', address: 'secret.test:8088' }),
      createRule('*.photo.test', { kind: 'observe' }),
      createRule('**.media.test', { kind: 'observe' }),
      createRule('skip.test', { kind: 'skip' }),
      { ...createRule('old.test', { kind: 'observe' }), isEnabled: false },
      {
        ...createRule('site.test/user', {
          kind: 'mock',
          status: 200,
          json: '{"message":"private"}',
          delayMs: 0
        }),
        includeChildren: true
      }
    ]
    const { proxy, send, config } = await createContext(rules)
    const response = await send('/proxy.pac')
    const text = response.body.toString()
    expect(text).toBe(createPac(proxy.port, rules))
    expect(text).not.toContain('secret')
    expect(text).not.toContain('private')
    const getProxy = runInNewContext(text + '\nFindProxyForURL') as (url: string, host: string) => string
    for (const host of ['api.test', 'a.photo.test', 'a.b.media.test', 'site.test', 'a.b.site.test']) {
      expect(getProxy('https://' + host + '/', host)).toBe(`PROXY 127.0.0.1:${proxy.port}; DIRECT`)
    }
    for (const host of [
      'notapi.test',
      'example.test',
      'a.b.photo.test',
      'photo.test',
      'media.test',
      'skip.test',
      'old.test'
    ]) {
      expect(getProxy('https://' + host + '/', host)).toBe('DIRECT')
    }
    config.rules = []
    expect((await send('/proxy.pac')).body.toString()).not.toContain('api.test')
  })

  it('CONNECT 按主机转发原始流，忽略不可见的路径规则，停止时关闭在途连接', async () => {
    const endpoint = createTcp((socket) => {
      socket.on('error', () => socket.destroy())
      socket.pipe(socket)
    })
    const port = await listen(endpoint)
    const { proxy, tunnel, capture } = await createContext([
      createRule('service.test', { kind: 'host', address: loopback + ':' + port }),
      createRule('https://service.test/', { kind: 'mock', status: 503, json: '{}', delayMs: 0 })
    ])
    const { status, socket } = await tunnel('service.test:443')
    expect(status).toBe(200)
    const message = Buffer.from('local sample content')
    socket.write(message)
    expect((await once(socket, 'data'))[0]).toEqual(message)
    const [row] = capture.getRequests()
    expect(row).toMatchObject({ method: 'CONNECT', rule: 'host', url: 'https://service.test/', status: 200 })
    expect(capture.getDetail(row.id)?.responseBody).toBe('')
    expect((await tunnel(loopback + ':' + proxy.port)).status).toBe(508)
    const closed = once(socket, 'close')
    proxy.close()
    await closed
  })

  it('修改主机规则后只要求目标改变的旧隧道重连', async () => {
    const port = await listen(
      createTcp((socket) => {
        socket.on('error', () => socket.destroy())
        socket.pipe(socket)
      })
    )
    const next = await listen(
      createTcp((socket) => {
        socket.on('error', () => socket.destroy())
        socket.end('updated')
      })
    )
    const route = createRule('service.test', { kind: 'host', address: loopback + ':' + port })
    const other = createRule('other.test', { kind: 'host', address: loopback + ':' + port })
    const { proxy, tunnel } = await createContext([route, other])
    const { socket } = await tunnel('service.test:443')
    const { socket: untouched } = await tunnel('other.test:443')
    const close = once(socket, 'close')
    socket.resume()
    route.action = { kind: 'host', address: loopback + ':' + next }
    proxy.refresh()
    await close
    untouched.write('old')
    expect((await once(untouched, 'data'))[0].toString()).toBe('old')
    untouched.destroy()
    const updated = await tunnel('service.test:443')
    expect(updated.status).toBe(200)
    updated.socket.destroy()
  })

  const openssl =
    process.platform === 'win32'
      ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe')
      : '/usr/bin/openssl'
  it.runIf(existsSync(openssl))('真实 TLS 由客户端验证原域名，代理不保存路径、正文或证书', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wavelock-tls-'))
    onTestFinished(async () => {
      await rm(root, { recursive: true, force: true })
    })
    execFileSync(
      openssl,
      [
        'req',
        '-new',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=secure.test',
        '-addext',
        'subjectAltName=DNS:secure.test',
        '-keyout',
        'private.pem',
        '-out',
        'test.pem'
      ],
      { cwd: root, windowsHide: true, stdio: 'ignore' }
    )
    const key = await readFile(join(root, 'private.pem'))
    const cert = await readFile(join(root, 'test.pem'))
    const server = createHttps({ key, cert }, (req, res) =>
      res.writeHead(200, { 'content-type': 'text/plain' }).end('tls-response ' + req.url)
    )
    const port = await listen(server)
    const { capture, tunnel } = await createContext([
      createRule('secure.test', { kind: 'host', address: loopback + ':' + port })
    ])
    const { socket } = await tunnel('secure.test:443')
    const client = connectTls({ socket, servername: 'secure.test', ca: cert })
    await once(client, 'secureConnect')
    expect(client.authorized).toBe(true)
    client.write('GET /private-path HTTP/1.1\r\nHost: secure.test\r\nConnection: close\r\n\r\n')
    let response = ''
    for await (const data of client) response += data.toString()
    expect(response).toContain('tls-response /private-path')
    const [row] = capture.getRequests()
    expect(row.method).toBe('CONNECT')
    const summary = JSON.stringify([row, capture.getDetail(row.id)])
    expect(summary).not.toContain('private-path')
    expect(summary).not.toContain('tls-response')
  })

  it('WebSocket 升级成功后仅记录握手，不截取消息内容', async () => {
    const server = createServer()
    server.on('upgrade', (_request, client) => {
      client.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
      client.on('error', () => client.destroy())
      client.pipe(client)
    })
    const port = await listen(server)
    const { proxy, capture } = await createContext([
      createRule('socket.test', { kind: 'host', address: loopback + ':' + port })
    ])
    const operation = request({
      host: loopback,
      port: proxy.port,
      path: 'http://socket.test/live',
      headers: { connection: 'Upgrade', upgrade: 'websocket' },
      agent: false
    })
    const ready = once(operation, 'upgrade')
    operation.end()
    const [response, socket] = await ready
    expect(response.statusCode).toBe(101)
    const content = Buffer.from([0x81, 0x02, 0x48, 0x69])
    socket.write(content)
    expect((await once(socket, 'data'))[0]).toEqual(content)
    const [row] = capture.getRequests()
    expect(row.status).toBe(101)
    expect(capture.getDetail(row.id)?.responseBody).toBe('')
    socket.destroy()
  })
})
