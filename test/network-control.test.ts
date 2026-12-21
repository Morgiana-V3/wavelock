/** 只连接本机临时服务，覆盖 PAC 的实际去向、流式节流和双向消息控制。 */
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { connect, createServer as createTcpServer, type Server } from 'node:net'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocketServer, WebSocket } from 'ws'
import { it, expect, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import { inspectRequest } from '@/main/module/engine/inspect'
import { routeFor } from '@/main/module/engine/connection'
import { pace } from '@/main/module/engine/speed'
import { openProxy } from '@/main/module/proxy'
import { createFlow } from '@/main/module/proxy/ws-flow'

const listen = async (server: Server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => {
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无端口')
  return address.port
}
const setup = async () => {
  const engine = createEngine()
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({ port: 0, engine, capture, getRules: () => [], isRecordingAll: () => true })
  onTestFinished(() => {
    proxy.close()
    capture.clear()
    engine.close()
  })
  const send = async (body = '') => {
    const req = request({
      hostname: '127.0.0.1',
      port: proxy.port,
      method: 'POST',
      path: 'http://app.test/api',
      agent: false
    })
    req.end(body)
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res) text += chunk
    return { text, status: res.statusCode }
  }
  return { capture, engine, send, port: proxy.port }
}
const pac = (result: string) =>
  ['```router', 'function FindProxyForURL(url, host) { return ' + result + ' }', '```'].join('\n')
it('PAC 按改写目标选择上游，并防止回到本机监听端口', async () => {
  const { engine, send, port } = await setup()
  const via = await listen(
    createServer((req, res) => {
      req.resume()
      res.end(req.url)
    })
  )
  const rules = 'app.test http://later.test/mock/\nlater.test pac://{router}\n'
  await engine.apply(
    rules +
      pac(
        'dnsDomainIs(host, ".test") && shExpMatch(url,"*/mock/*") && typeof process === "undefined" ? "PROXY 127.0.0.1:' +
          via +
          '" : "INVALID"'
      )
  )
  expect(await send()).toEqual({ status: 200, text: 'http://later.test:80/mock/api' })
  await engine.apply(rules + pac('"PROXY 127.0.0.1:' + port + '"'))
  expect((await send()).status).toBe(508)
})
it('PAC 文件只从已选目录读取，明确代理优先，DIRECT 和建连回退分开处理', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wl-pac-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  await writeFile(
    join(directory, 'a.pac'),
    'function FindProxyForURL(url, host){return isPlainHostName(host) ? "DIRECT" : "SOCKS5 127.0.0.1:1080; DIRECT"}'
  )
  const engine = createEngine()
  const resolve = async (rules: string, address = 'http://app.test/') => {
    await engine.apply(rules)
    const url = new URL(address)
    return routeFor(url, await inspectRequest(engine, [], url, 'GET', {}, undefined, undefined, directory))
  }
  const rules = '* pac://./a.pac'
  expect(await resolve(rules)).toMatchObject({ upstream: 'socks', optionalProxy: true, via: { port: 1080 } })
  expect((await resolve(rules, 'http://local/')).via).toBeUndefined()
  expect((await resolve(rules + ' 127.0.0.1:8000')).via).toBeUndefined()
  expect((await resolve(rules + ' 127.0.0.1:8000 enable://proxyHost')).via?.port).toBe(1080)
  expect((await resolve('* proxy://127.0.0.1:8888 pac://./missing.pac')).via?.port).toBe(8888)
  await expect(resolve('* pac://{router}\n' + pac('"PROXY bad"'))).rejects.toThrow('PAC')
})
it('上传和下载分别限速，不改变正文或响应状态', async () => {
  const { engine, send } = await setup()
  let uploaded = 0
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const part of req) data += part
    uploaded = performance.now()
    res.writeHead(201, { 'content-length': data.length })
    res.end(data)
  })
  const origin = await listen(server)
  await engine.apply('app.test 127.0.0.1:' + origin + ' reqSpeed://40 resSpeed://40')
  const start = performance.now()
  const text = 'x'.repeat(1000)
  expect(await send(text)).toEqual({ status: 201, text })
  expect(uploaded - start).toBeGreaterThan(155)
  expect(performance.now() - uploaded).toBeGreaterThan(155)
  await engine.apply('app.test statusCode://200 resBody://(abc) resSpeed://0.16')
  const mock = performance.now()
  expect((await send()).text).toBe('abc')
  expect(performance.now() - mock).toBeGreaterThan(115)
})
it('取消慢速流立即停止计时', async () => {
  const controller = new AbortController()
  const stream = pace(Buffer.alloc(500), '0.008', controller.signal)
  stream.resume()
  const closed = new Promise<void>((resolve) => stream.once('close', resolve))
  stream.on('error', () => {})
  await delay(20)
  const start = performance.now()
  controller.abort()
  await closed
  expect(performance.now() - start).toBeLessThan(500)
})
it('消息跨分片时仅放行一条，保留控制帧并正确跳过带掩码的扩展长度帧', async () => {
  const flow = createFlow((name) => name === 'pauseSend', true, true)
  const parts: Buffer[] = []
  flow.send.on('data', (part) => parts.push(part))
  const frame = Buffer.from([1, 1, 65, 137, 0, 128, 1, 66])
  const drop = Buffer.concat([Buffer.from([130, 254, 0, 126, 1, 2, 3, 4]), Buffer.alloc(126)])
  const ping = Buffer.from([137, 0])
  flow.send.write(frame.subarray(0, 1))
  flow.send.write(Buffer.concat([frame.subarray(1), drop.subarray(0, 3)]))
  flow.send.end(Buffer.concat([drop.subarray(3), ping]))
  expect(parts).toHaveLength(0)
  flow.set('send', 'step')
  expect(Buffer.concat(parts)).toEqual(frame)
  expect(flow.state().send).toBe('pause')
  flow.set('send', 'ignore')
  await once(flow.send, 'end')
  expect(Buffer.concat(parts)).toEqual(Buffer.concat([frame, ping]))
  expect(() => createFlow(() => false, false, true).set('receive', 'ignore')).toThrow('压缩')
})
it('CONNECT 在握手之后按收发方向调用管道，不改动握手报文', async () => {
  const { engine, port } = await setup()
  const origin = await listen(createTcpServer((socket) => socket.pipe(socket)))
  await engine.apply(
    [
      'tunnel://app.test:443 127.0.0.1:' + origin + ' pipe://demo',
      '```demo',
      'return bytes.map(n=>n+(phase==="tunnelSend"?1:2))',
      '```'
    ].join('\n')
  )
  const req = request({ hostname: '127.0.0.1', port, agent: false, method: 'CONNECT', path: 'app.test:443' })
  const connected = once(req, 'connect')
  req.end()
  const [response, socket] = await connected
  onTestFinished(() => {
    socket.destroy()
  })
  expect(response.statusCode).toBe(200)
  const got = once(socket, 'data', { signal: AbortSignal.timeout(3000) })
  socket.write('a')
  expect((await got)[0].toString()).toBe('d')
})

it('Node 管道收发真实 WebSocket 文本、二进制消息和隧道数据', async () => {
  const { engine, port } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'wl-connect-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  await writeFile(join(root, 'package.json'), '{"name":"whistle.flow","main":"index.cjs"}')
  await writeFile(
    join(root, 'index.cjs'),
    [
      'for(const type of ["ws","tunnel"])for(const key of ["ReqRead","ReqWrite","ResRead","ResWrite"]){',
      'exports[type+key]=server=>server.on("connect",(req,socket)=>socket.on("data",(data,opts)=>{',
      'const out=Buffer.from(data);out[0]++;socket.write(out,opts)',
      '}))}'
    ].join('\n')
  )
  await engine.loadPlugin(root)
  const server = createServer()
  const ws = new WebSocketServer({ server })
  ws.on('connection', (peer) => peer.on('message', (data, binary) => peer.send(data, { binary })))
  const http = await listen(server)
  const tcp = await listen(createTcpServer((socket) => socket.pipe(socket)))
  await engine.apply(
    'ws://app.test 127.0.0.1:' +
      http +
      ' pipe://flow\ntunnel://app.test:443 127.0.0.1:' +
      tcp +
      ' pipe://flow'
  )
  const client = new WebSocket('ws://app.test/', {
    createConnection: () => connect(port, '127.0.0.1'),
    finishRequest(req) {
      req.path = 'ws://app.test/'
      req.end()
    }
  })
  onTestFinished(() => {
    client.terminate()
    ws.close()
  })
  await once(client, 'open')
  for (const binary of [false, true]) {
    const message = once(client, 'message', { signal: AbortSignal.timeout(2500) })
    client.send('abc', { binary })
    const [data, flag] = await message
    expect(flag).toBe(binary)
    expect(data.toString()).toBe('ebc')
  }
  const req = request({ hostname: '127.0.0.1', port, agent: false, method: 'CONNECT', path: 'app.test:443' })
  const connected = once(req, 'connect')
  req.end()
  const [, socket] = await connected
  onTestFinished(() => {
    socket.destroy()
  })
  const got = once(socket, 'data', { signal: AbortSignal.timeout(2500) })
  socket.write('a')
  expect((await got)[0].toString()).toBe('e')
})

it('真实 WebSocket 双向独立控制，清除记录自动恢复', async () => {
  const { capture, engine, port } = await setup()
  const server = createServer()
  const ws = new WebSocketServer({ server })
  const origin = await listen(server)
  await engine.apply('app.test 127.0.0.1:' + origin + ' enable://pauseReceive|ignoreSend')
  const connected = once(ws, 'connection')
  const client = new WebSocket('ws://app.test/', {
    createConnection: () => connect(port, '127.0.0.1'),
    finishRequest(req) {
      req.path = 'ws://app.test/'
      req.end()
    }
  })
  onTestFinished(() => {
    client.terminate()
    ws.close()
  })
  await once(client, 'open')
  const [peer] = await connected
  const id = capture.getRequests()[0].id
  const received: string[] = []
  const sent: string[] = []
  client.on('message', (chunk) => received.push(chunk.toString()))
  peer.on('message', (chunk: Buffer) => sent.push(chunk.toString()))
  peer.send('A')
  peer.send('B')
  client.send('skip')
  await vi.waitFor(() => expect(capture.getFrames(id)).toHaveLength(3))
  expect([received, sent]).toEqual([[], []])
  capture.controlFlow(id, 'receive', 'step')
  capture.controlFlow(id, 'send', 'pass')
  client.send('ok')
  await vi.waitFor(() => expect([received, sent]).toEqual([['A'], ['ok']]))
  capture.clear()
  expect(capture.getFlow(id)).toBeUndefined()
  await vi.waitFor(() => expect(received).toEqual(['A', 'B']))
})

it('WebSocket 手动发往两端，暂停时可发送，记录脱敏并能独立清空', async () => {
  const { capture, engine, port } = await setup()
  const server = createServer()
  const ws = new WebSocketServer({ server, perMessageDeflate: true })
  const origin = await listen(server)
  await engine.apply('app.test 127.0.0.1:' + origin)
  const ready = once(ws, 'connection')
  const client = new WebSocket('ws://app.test/', {
    createConnection: () => connect(port, '127.0.0.1'),
    finishRequest(req) {
      req.path = 'ws://app.test/'
      req.end()
    }
  })
  onTestFinished(() => {
    client.terminate()
    ws.close()
  })
  await once(client, 'open')
  const [peer] = await ready
  const id = capture.getRequests()[0].id
  expect(capture.getFlow(id)?.canIgnore).toBe(false)
  expect(capture.getRequests()[0].resource).toBe('ws')
  capture.controlFlow(id, 'send', 'pause')
  client.send('original')
  await vi.waitFor(() => expect(capture.getFrames(id)[0].text).toBe('original'))
  const received = once(peer, 'message')
  capture.sendFrame(id, { direction: 'send', format: 'text', content: '{"token":"example-secret","n":1}' })
  const [body, binary] = await received
  expect(binary).toBe(false)
  expect(body.toString()).toContain('example-secret')
  const sent = capture.getFrames(id).at(-1)!
  expect(sent.manual).toBe(true)
  expect(sent.limited).toBe('redacted')
  expect(sent.text).not.toContain('example-secret')
  const reply = once(client, 'message')
  capture.sendFrame(id, { direction: 'receive', format: 'hex', content: '00 01 FF' })
  expect(await reply).toEqual([Buffer.from([0, 1, 255]), true])
  expect(capture.getFrames(id).at(-1)?.hex).toBe('0001ff')
  const ping = once(peer, 'ping')
  capture.sendFrame(id, { direction: 'send', format: 'ping', content: 'probe' })
  expect((await ping)[0].toString()).toBe('probe')
  const original = once(peer, 'message')
  capture.controlFlow(id, 'send', 'pass')
  expect((await original)[0].toString()).toBe('original')
  await vi.waitFor(() => expect(capture.getFrames(id).some((f) => f.type === 'pong')).toBe(true))
  capture.clearFrames(id)
  expect(capture.getFrames(id)).toEqual([])
  expect(capture.getFlow(id)).toBeDefined()
  const closed = once(client, 'close')
  peer.close(1000, 'finished')
  await closed
  await vi.waitFor(() => expect(capture.getFlow(id)).toBeUndefined())
  expect(capture.getFrames(id).some((f) => f.text === '1000 finished')).toBe(true)
  expect(() => capture.sendFrame(id, { direction: 'send', format: 'text', content: 'x' })).toThrow('已关闭')
}, 8000)

it('WebSocket 手动发送拒绝损坏的 Hex、超长 Ping 和未结束的分片', () => {
  const flow = createFlow(() => false, true, true)
  const send = (content: string) => flow.inject({ direction: 'send', format: 'hex', content })
  expect(() => send('abc')).toThrow('Hex')
  expect(() => send('zz')).toThrow('Hex')
  expect(() => flow.inject({ direction: 'receive', format: 'ping', content: 'a'.repeat(126) })).toThrow('125')
  flow.send.write(Buffer.from([1, 1, 65]))
  expect(() => send('01')).toThrow('分片')
  flow.send.write(Buffer.from([128, 1, 66]))
  expect(send('aa'.repeat(126)).readUInt16BE(2)).toBe(126)
  expect(send('aa'.repeat(65536)).readBigUInt64BE(2)).toBe(65536n)
  flow.send.destroy()
  flow.receive.destroy()
})
