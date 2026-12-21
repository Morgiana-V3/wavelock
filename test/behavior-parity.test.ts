/** 同一台本地服务、同一批请求，核对代理真正发出和写入的内容。 */
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi, onTestFinished } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import { openProxy } from '@/main/module/proxy'

const temporary = async () => {
  const root = await mkdtemp(join(tmpdir(), 'wl-diff-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}
const exercise = async (reference: boolean) => {
  const output = await temporary()
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain')
    if (req.url?.startsWith('/files')) res.statusCode = 201
    if (req.url === '/empty') res.statusCode = 204
    if (req.url?.startsWith('/auth'))
      return res.end([req.headers.authorization, req.headers['x-forwarded-for']].join('|'))
    if (req.method === 'GET') return res.end('original')
    req.pipe(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => {
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('没有监听端口')
  const path = output.replaceAll('\\', '/')
  const rules = [
    'app.test 127.0.0.1:' + address.port,
    'app.test/auth1 auth://alice forwardedFor://192.0.2.1',
    'app.test/auth2 auth://username=dev&password=example',
    'app.test/auth3 auth://(username=dev&password=example)',
    'app.test/auth4 auth://{account}',
    '```account',
    '{"username":"bob","password":"demo"}',
    '```',
    'app.test/prefix reqWrite://' + path + '/literal.txt resWrite://' + path + '/fixed.out',
    'app.test/suffix/ resWrite://' + path + '/folder/',
    'app.test/dir/ resWrite://' + path + '/directory/',
    'app.test/jump locationHref://../a?x=1',
    'app.test/script locationHref://js:/home',
    'app.test/same locationHref://http://app.test/same',
    'app.test/files/ reqWrite://' +
      path +
      '/post/ reqWriteRaw://' +
      path +
      '/raw/ resWrite://' +
      path +
      '/reply/ resWriteRaw://' +
      path +
      '/http/',
    '$app.test/empty reqWrite://' +
      path +
      '/empty.req reqWriteRaw://' +
      path +
      '/empty.req.http resWrite://' +
      path +
      '/empty.res resWriteRaw://' +
      path +
      '/empty.res.http',
    '$app.test/repeat resWrite://' + path + '/repeat.txt enable://forceReqWrite'
  ].join('\n')
  let port: number
  const engine = createEngine()
  if (reference) {
    const home = await temporary()
    const child = fork(new URL('./behavior-reference.mjs', import.meta.url), [], {
      execArgv: [],
      cwd: home,
      silent: true
    })
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const ended = once(child, 'exit')
        child.kill()
        await ended
      }
    })
    child.stderr?.on('data', (data) => process.stderr.write(data))
    const ready = once(child, 'message', { signal: AbortSignal.timeout(9000) })
    child.send({ home, rules })
    port = (await ready)[0]
  } else {
    engine.setOutput(output, true)
    await engine.apply(rules)
    const capture = createCapture(vi.fn())
    const proxy = await openProxy({
      port: 0,
      engine,
      capture,
      getRules: () => [],
      isRecordingAll: () => true
    })
    port = proxy.port
    onTestFinished(() => {
      proxy.close()
      capture.clear()
      engine.close()
    })
  }
  const send = async (path: string, body?: string) => {
    const req = request({
      hostname: '127.0.0.1',
      port,
      path: 'http://app.test/' + path,
      method: body ? 'POST' : 'GET',
      headers: { Host: 'app.test', 'Content-Type': 'text/plain' },
      agent: false,
      signal: AbortSignal.timeout(3000)
    })
    req.end(body)
    const [res] = await once(req, 'response')
    let data = ''
    for await (const chunk of res) data += chunk
    await Promise.all(engine.output?.pending ?? [])
    return [res.statusCode, res.headers['content-type'], data.slice(0, 160)]
  }
  const results: Record<string, unknown> = {}
  for (const name of [
    'auth1',
    'auth2',
    'auth3',
    'auth4',
    'jump',
    'script',
    'same',
    'empty',
    'dir/',
    'suffix/a%20b.txt'
  ])
    results[name] = await send(name)
  await send('prefix/sub/foo.txt', 'test')
  await send('prefix', 'test')
  results.post = await send('files/nested/example.txt?x=42', 'payload')
  await send('repeat', 'first')
  await vi.waitFor(async () => expect(await readFile(join(output, 'repeat.txt'), 'utf8')).toBe('first'))
  await send('repeat', 'second')
  if (reference)
    await vi.waitFor(async () => expect(await readFile(join(output, 'repeat.txt'), 'utf8')).toBe('second'))
  for (const file of await readdir(output, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    const text = await readFile(join(file.parentPath, file.name), 'utf8')
    const key = join(file.parentPath, file.name)
      .slice(output.length + 1)
      .replaceAll('\\', '/')
    results[key] = text.includes('\r\n\r\n') ? [text.split('\r\n')[0], text.split('\r\n\r\n')[1]] : text
  }
  return results
}
it('实际转发和落盘与参考版本一致', async () => {
  const expected = process.env.WAVELOCK_WHISTLE_REF
    ? await exercise(true)
    : {
        auth1: [200, 'text/plain', 'Basic YWxpY2U=|192.0.2.1'],
        auth2: [200, 'text/plain', 'Basic dXNlcm5hbWU9ZGV2JnBhc3N3b3JkPWV4YW1wbGU=|'],
        auth3: [200, 'text/plain', 'Basic dXNlcm5hbWU9ZGV2JnBhc3N3b3JkPWV4YW1wbGU=|'],
        auth4: [200, 'text/plain', 'Basic eyJ1c2VybmFtZSI6ImJvYiIsInBhc3N3b3JkIjoiZGVtbyJ9|'],
        jump: [200, 'text/html; charset=utf-8', '<script>window.location.href = "../a?x=1";</script>'],
        script: [200, 'application/javascript; charset=utf-8', 'window.location.href = "/home";'],
        same: [200, 'text/plain', 'original'],
        empty: [204, 'text/plain', ''],
        'dir/': [200, 'text/plain', 'original'],
        'suffix/a%20b.txt': [200, 'text/plain', 'original'],
        post: [201, 'text/plain', 'payload'],
        'empty.req.http': ['GET /empty HTTP/1.1', ''],
        'empty.res.http.204': ['HTTP/1.1 204 No Content', ''],
        'repeat.txt': 'second',
        'reply/nested/example.txt.201': 'payload',
        'raw/nested/example.txt': ['POST /files/nested/example.txt?x=42 HTTP/1.1', 'payload'],
        'post/nested/example.txt': 'payload',
        'literal.txt/sub/foo.txt': 'test',
        'http/nested/example.txt.201': ['HTTP/1.1 201 Created', 'payload'],
        'folder/a b.txt': 'original',
        'fixed.out/sub/foo.txt': 'test',
        'directory/index.html': 'original'
      }
  const actual = await exercise(false)
  expect(actual).toEqual(expected)
}, 20000)
