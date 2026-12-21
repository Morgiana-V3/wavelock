/** 经真实 HTTP 代理核对模拟响应和分块尾部字段，所有目标都在回环地址。 */
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createEngine } from '@/main/module/engine'
import { createCapture } from '@/main/module/capture'
import { archive, restore } from '@/main/module/debug/archive'
import { openProxy } from '@/main/module/proxy'

const setup = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'wl-replies-'))
  const engine = createEngine()
  const capture = createCapture(vi.fn())
  let count = 0
  const server = createServer(async (req, res) => {
    count++
    let body = ''
    for await (const chunk of req) body += chunk
    res.writeHead(201, { trailer: 'x-request-id, server-timing', 'content-type': 'text/plain' })
    res.write('origin:')
    res.addTrailers({ 'x-request-id': 'from-origin', 'server-timing': 'db;dur=10' })
    res.end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('端口未分配')
  const proxy = await openProxy({
    port: 0,
    engine,
    capture,
    getDirectory: () => folder,
    getRules: () => [],
    isRecordingAll: () => true
  })
  onTestFinished(async () => {
    proxy.close()
    server.close()
    capture.clear()
    engine.close()
    await rm(folder, { recursive: true, force: true })
  })
  const send = async (actions: string, path = '/api', method = 'GET') => {
    await engine.apply('app.test 127.0.0.1:' + address.port + '\napp.test ' + actions)
    const req = request({
      host: '127.0.0.1',
      port: proxy.port,
      path: 'http://app.test' + path,
      method,
      agent: false
    })
    req.end(method === 'POST' ? 'payload' : undefined)
    const [reply] = (await once(req, 'response')) as [IncomingMessage]
    const chunks: Buffer[] = []
    for await (const bytes of reply) chunks.push(bytes)
    return {
      status: reply.statusCode,
      headers: reply.headers,
      trailers: reply.trailers,
      data: Buffer.concat(chunks)
    }
  }
  return { folder, send, capture, count: () => count }
}

it('内嵌模板解码查询，保留未知参数，重复参数转数组，支持 URL 与方法变量', async () => {
  const { send, count } = await setup()
  const rules = [
    'tpl://{reply.js}',
    '```reply.js',
    '{cb}({{tag}}) {name} {unknown} $' + '{method} $' + '{url.pathname} $' + '{query.name}',
    '```'
  ].join('\n')
  const result = await send(rules, '/api?cb=done&name=%E5%8C%97+X&tag=a&tag=b')
  expect(result.data.toString()).toBe('done(["a","b"]) 北 X {unknown} GET /api 北 X')
  expect(result.headers['content-type']).toContain('javascript')
  expect(Number(result.headers['content-length'])).toBe(result.data.length)
  expect(count()).toBe(0)
})
it('模板目录与缺失回源，保留 POST，常规规则不回源', async () => {
  const { send, folder, count } = await setup()
  await writeFile(join(folder, 'reply.json'), '{"value":"{id}"}')
  expect((await send('xtpl://./reply.json', '/api?id=1')).data.toString()).toBe('{"value":"1"}')
  for (const type of ['tpl', 'rawfile']) {
    expect((await send(type + '://./missing.txt')).status).toBe(404)
    const upstream = await send('x' + type + '://./missing.txt', '/api', 'POST')
    expect(upstream.data.toString()).toBe('origin:payload')
    expect(upstream.status).toBe(201)
  }
  expect(count()).toBe(2)
})
it('原始响应保留重复字段、二进制和状态，丢弃错误长度和逐跳字段', async () => {
  const { send, folder, count } = await setup()
  const content = Buffer.from([0, 1, 0xff, 0x80, 7, 0])
  const head = [
    'HTTP/1.1 418 Teapot',
    'Content-Length: 5000',
    'Connection: x-local',
    'X-Local: ignore',
    'Content-Type: application/octet-stream',
    'Set-Cookie: a=1',
    'Set-Cookie: b=2',
    '',
    ''
  ].join('\r\n')
  await writeFile(join(folder, 'example.http'), Buffer.concat([Buffer.from(head), content]))
  const result = await send('xrawfile://./example.http')
  expect(result.status).toBe(418)
  expect(result.headers['content-length']).toBe('6')
  expect(result.headers['set-cookie']).toEqual(['a=1', 'b=2'])
  expect(result.headers['x-local']).toBeUndefined()
  expect(result.data).toEqual(content)
  await writeFile(join(folder, 'broken.raw'), 'HTTP/1.1 200 OK\r\ninvalid\r\n\r\npayload')
  expect((await send('xrawfile://./broken.raw')).status).toBe(502)
  expect(count()).toBe(0)
})
it('内嵌原始响应可继续命中状态过滤器，HEAD 与 204 无正文和尾部字段', async () => {
  const { send } = await setup()
  const rules = [
    'rawfile://{sample} trailers://x-request-id=end',
    'app.test resMerge://(flag=ok) includeFilter://s:409',
    '```sample',
    'HTTP/1.1 409 Conflict',
    'Content-Type: application/json',
    '',
    '{"status":"conflict"}',
    '```'
  ].join('\n')
  const result = await send(rules)
  expect(result.status).toBe(409)
  expect(JSON.parse(result.data.toString())).toEqual({ status: 'conflict', flag: 'ok' })
  expect(result.trailers['x-request-id']).toBe('end')
  for (const item of [
    await send(rules, '/api', 'HEAD'),
    await send(rules.replace('409 Conflict', '204 No Content'))
  ]) {
    expect(item.data.length).toBe(0)
    expect(item.headers.trailer).toBeUndefined()
  }
})
it('合并源站尾部字段并覆盖同名值，记录脱敏，暂停抓包不影响发送', async () => {
  const { send, capture } = await setup()
  const rules = [
    'trailers://{tail} trailers://x-request-id=ignored resSpeed://512',
    '```tail',
    'x-request-id: changed',
    'x-extra: example',
    'content-length: 20',
    '```'
  ].join('\n')
  const reply = await send(rules)
  expect(reply.data.toString()).toBe('origin:')
  expect(reply.trailers).toEqual({
    'x-request-id': 'changed',
    'server-timing': 'db;dur=10',
    'x-extra': 'example'
  })
  expect(reply.headers['transfer-encoding']).toBe('chunked')
  expect(reply.headers['content-length']).toBeUndefined()
  const detail = capture.getDetail(capture.getRequests()[0].id)
  expect(detail?.responseTrailers).toEqual({ 'x-request-id': 'changed', 'server-timing': 'db;dur=10' })
  expect(detail?.trailerOmitted).toContain('x-extra')
  const har = await archive(capture)
  expect(har.data).not.toContain('example')
  capture.clear()
  restore(capture, har.data)
  expect(capture.getDetail(capture.getRequests()[0].id)?.responseTrailers).toEqual(detail?.responseTrailers)
  capture.toggle()
  expect((await send('file://(hello) trailers://x-test=ok')).trailers['x-test']).toBe('ok')
})
it('按实际类型读取本地正文和尾部字段，未命中类型不读取文件', async () => {
  const { send, folder } = await setup()
  await writeFile(join(folder, 'tail.txt'), 'x-request-id: disk')
  await writeFile(join(folder, 'body.css'), '.card { color: blue }')
  const result = await send(
    'file://(original) resType://css cssBody://./body.css jsBody://./missing.js trailers://./tail.txt'
  )
  expect(result.data.toString()).toBe('.card { color: blue }')
  expect(result.trailers['x-request-id']).toBe('disk')
})
it('越界路径不能触发回源', async () => {
  const { send, count } = await setup()
  const result = await send('xtpl://../not-in-folder.tpl')
  expect(result.status).toBe(502)
  expect(count()).toBe(0)
})
it('响应来源标注只影响标头，不影响实际路由', async () => {
  const { send, count } = await setup()
  const response = await send('responseFor://192.0.2.1,192.0.2.2')
  expect(response.headers['x-whistle-response-for']).toBe('192.0.2.1,192.0.2.2')
  expect(response.data.toString()).toBe('origin:')
  expect(count()).toBe(1)
})
