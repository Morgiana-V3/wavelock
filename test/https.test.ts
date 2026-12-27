/** 使用临时站点证书和独立的 TLS 信任列表。测试不安装根证书，不改变系统或日常浏览器设置。 */
import { createSecureServer, connect as connectHttp2 } from 'node:http2'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer as createHttps, get as getHttps } from 'node:https'
import { createHash, createPrivateKey, randomUUID, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, request, type IncomingMessage } from 'node:http'
import { gzipSync, gunzipSync } from 'node:zlib'
import { connect as connectTls, getCACertificates, setDefaultCACertificates } from 'node:tls'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { connect, isIP, type Socket } from 'node:net'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { checkSite, localSite, parseProject, parseSites, httpsCommand, getRuleSites } from '@/module/https'
import { createEngine } from '@/main/module/engine'
import { createCapture } from '@/main/module/capture'
import { createRoot, addSites, issue, wipe } from '@/main/module/certificate/identity'
import { selectIdentity, tlsOptions } from '@/main/module/engine/tls-options'
import { createCertificateService, type CertificatePlatform } from '@/main/module/certificate/service'
import { openProxy } from '@/main/module/proxy'
import { server } from './fixtures/server'
import type { Rule } from '@/module/rule'

const checkHost = new URL(checkSite).host
const createFixture = async (sites = [checkSite], engine?: ReturnType<typeof createEngine>) => {
  const directory = await mkdtemp(join(tmpdir(), 'wavelock-cert-'))
  const data = new Map<string, string>()
  let trusted = false
  let root: Buffer | undefined
  const platform: CertificatePlatform = {
    path: join(directory, 'dev.json'),
    vault: {
      seal: (value) => {
        const key = createHash('sha256').update(value).digest('hex')
        data.set(key, value)
        return Buffer.from(key)
      },
      open: (key) => data.get(key.toString()) ?? ''
    },
    updateTrust: vi.fn<CertificatePlatform['updateTrust']>(async ({ isTrusted }) => {
      trusted = isTrusted
    }),
    isTrusted: async () => trusted,
    show: async (cert) => {
      root = cert.raw
    },
    exportRoot: async (cert) => {
      root = cert.raw
    },
    showManager: vi.fn(),
    publicPath: () => join(directory, 'local.cer')
  }
  const rules: Rule[] = []
  const capture = createCapture(vi.fn())
  const proxy = await openProxy({
    port: 0,
    engine,
    capture,
    getRules: () => rules,
    isRecordingAll: () => false
  })
  const options = {
    platform,
    activate: proxy.startHttps,
    onChange: vi.fn(),
    notify: vi.fn(),
    getRuleSites: () => getRuleSites(rules)
  }
  const cert = await createCertificateService(options)
  onTestFinished(async () => {
    cert.dispose()
    proxy.close()
    await rm(directory, { recursive: true, force: true })
  })
  const prepare = async () => {
    await cert.run({ kind: 'createRoot' })
    await cert.run({ kind: 'exportCertificate', destination: { folder: 'downloads', name: 'test' } })
  }
  const enable = async (clientTrust = true) => {
    await cert.run({
      kind: 'enableHttps',
      clientTrust,
      sites,
      fingerprint: cert.snapshot().certificate!.fingerprint
    })
  }
  const start = async () => {
    await prepare()
    await enable()
  }
  const tunnel = async (host = checkHost, port = 443, entry = proxy.port): Promise<Socket> => {
    const req = request({
      host: '127.0.0.1',
      port: entry,
      method: 'CONNECT',
      path: host + ':' + port,
      agent: false
    })
    const ready = once(req, 'connect')
    req.end()
    const [response, socket] = await ready
    expect(response.statusCode).toBe(200)
    return socket as Socket
  }
  const open = async (host = checkHost, ca: Buffer | undefined = root, port = 443) => {
    const socket = await tunnel(host, port)
    const client = connectTls({
      socket,
      host,
      servername: isIP(host) ? undefined : host,
      ca: ca?.length ? new X509Certificate(ca).toString() : [],
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: true
    })
    await once(client, 'secureConnect')
    expect(client.authorized).toBe(true)
    return client
  }
  const send = async (path: string, authority = checkHost, connect = checkHost, port = 443) => {
    const client = await open(connect, root, port)
    client.write(
      `GET ${path} HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\nAuthorization: Bearer example-private\r\nCookie: test=example-private\r\n\r\n`
    )
    let message = ''
    for await (const chunk of client) message += chunk.toString()
    return message
  }
  return {
    tunnel,
    platform,
    cert,
    options,
    capture,
    proxy,
    rules,
    open,
    send,
    start,
    enable,
    prepare,
    setTrust: (value: boolean) => (trusted = value),
    getRoot: () => root!
  }
}
const mock = (path: string): Rule => ({
  id: randomUUID(),
  site: checkSite,
  path,
  method: 'GET',
  isEnabled: true,
  action: { kind: 'mock', status: 203, json: '{"message":"从工作台修改"}', delayMs: 0 }
})

/** 本机入口测试只使用临时配置和测试进程专用的 CA。 */
describe('项目调试与证书信任', () => {
  it('HTTPS 网页同样自动抓取日志，HTTP/2 下也能回传', async () => {
    const site = 'https://h5.test'
    const origin = createServer((_request, response) =>
      response
        .writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'" })
        .end('<html><head></head><body>ok</body></html>')
    )
    origin.listen(0, '127.0.0.2')
    await once(origin, 'listening')
    const address = origin.address()
    if (!address || typeof address === 'string') throw new Error('无端口')
    const engine = createEngine()
    onTestFinished(() => {
      origin.close()
      engine.close()
    })
    engine.pages.watch(true)
    await engine.apply('h5.test http://127.0.0.2:' + address.port)
    const { start, tunnel, getRoot } = await createFixture([site], engine)
    await start()
    const tls = connectTls({
      socket: await tunnel('h5.test'),
      servername: 'h5.test',
      ca: new X509Certificate(getRoot()).toString(),
      ALPNProtocols: ['h2']
    })
    await once(tls, 'secureConnect')
    const session = connectHttp2(site, { createConnection: () => tls })
    onTestFinished(() => session.destroy())
    const send = async (headers: Record<string, string>, body = '') => {
      const stream = session.request({ ':authority': 'h5.test', ...headers })
      if (body) stream.end(body)
      const [fields] = await once(stream, 'response')
      let text = ''
      for await (const chunk of stream) text += chunk
      return { status: fields[':status'], fields, text }
    }
    const page = await send({ ':path': '/', ':method': 'GET', accept: 'text/html' })
    expect(page.fields['content-security-policy']).toContain("script-src 'self' 'sha256-")
    const path = /data-endpoint="([^"]+)"/.exec(page.text)![1]
    const report = { path: '/', frame: false, nodes: [], entries: [{ level: 'log', text: 'over https' }] }
    const reply = await send(
      { ':path': path, ':method': 'POST', origin: site, 'content-type': 'application/json' },
      JSON.stringify(report)
    )
    expect(reply.status).toBe(200)
    expect(engine.pages.read().entries.map((item) => item.text)).toEqual([site + '/', 'over https'])
  })

  it('HTTP/2 经 CONNECT 读写路径与方法，并检查每个流的目标', async () => {
    const { start, tunnel, getRoot, rules } = await createFixture()
    rules.push(mock('/mock'))
    await start()
    const socket = await tunnel()
    const tls = connectTls({
      socket,
      servername: checkHost,
      ca: new X509Certificate(getRoot()).toString(),
      ALPNProtocols: ['h2']
    })
    await once(tls, 'secureConnect')
    expect(tls.alpnProtocol).toBe('h2')
    const session = connectHttp2(checkSite, { createConnection: () => tls })
    onTestFinished(() => session.destroy())
    for (const [host, expected] of [
      [checkHost, 203],
      ['other.test', 421]
    ] as const) {
      const stream = session.request({ ':authority': host, ':path': '/mock', ':method': 'GET' })
      const [headers] = await once(stream, 'response')
      expect(headers[':status']).toBe(expected)
      let text = ''
      for await (const part of stream) text += part
      if (expected === 203) expect(text).toContain('从工作台修改')
    }
    session.close()
  })
  it('手机入口的 HTTPS 请求带有手机标记，HTTP/1 与 HTTP/2 一致', async () => {
    const { start, tunnel, getRoot, proxy, capture } = await createFixture()
    await start()
    const entry = await proxy.openPhone()
    expect(entry).not.toBe(proxy.port)
    expect(await proxy.openPhone()).toBe(entry)
    const open = async (protocol: string, port: number) => {
      const tls = connectTls({
        socket: await tunnel(checkHost, 443, port),
        servername: checkHost,
        ca: new X509Certificate(getRoot()).toString(),
        ALPNProtocols: [protocol]
      })
      await once(tls, 'secureConnect')
      return tls
    }
    for (const port of [entry, proxy.port]) {
      const plain = await open('http/1.1', port)
      plain.end(`GET /one HTTP/1.1\r\nHost: ${checkHost}\r\nConnection: close\r\n\r\n`)
      for await (const _ of plain) void _
      const tls = await open('h2', port)
      const session = connectHttp2(checkSite, { createConnection: () => tls })
      const stream = session.request({ ':path': '/two' })
      for await (const _ of stream) void _
      session.close()
    }
    expect(capture.getRequests().map((row) => [new URL(row.url).pathname, row.source, row.isPhone])).toEqual([
      ['/one', 'proxy', true],
      ['/two', 'proxy', true],
      ['/one', 'proxy', undefined],
      ['/two', 'proxy', undefined]
    ])
  })
  it('区分本地项目与已有的 HTTPS 站点', () => {
    const input = parseProject('localhost:5173/app?key=42\nhttps://api.dev.test/v1')
    expect(input.local?.href).toBe('http://localhost:5173/app?key=42')
    expect(parseProject('localhost:5173/app?ids=1,2#route').local?.href).toBe(
      'http://localhost:5173/app?ids=1,2#route'
    )
    expect(input.sites).toEqual([localSite, 'https://api.dev.test'])
    expect(parseProject('http://127.0.0.1:3000 http://localhost:5173').error).toBeTruthy()
    expect(parseProject('http://internal.test').error).toBeTruthy()
  })
  it.each([
    'http://example.com',
    'file:///tmp/dev',
    'localhost:0',
    'http://127.1',
    'http://user@localhost:5173',
    'https://localhost:8443',
    'http://0x7f000001',
    'http://127.0.0.1.test:3000'
  ])('拒绝将 %s 设为本地 HTTP 项目', (project) => {
    expect(
      httpsCommand.safeParse({
        kind: 'enableHttps',
        project,
        sites: [localSite],
        fingerprint: 'x',
        clientTrust: false
      }).success
    ).toBe(false)
  })
  it('只允许指定已核验的当前指纹，复查通过后才能正常启用，运行时禁止移除', async () => {
    const { cert, platform, prepare, enable, getRoot } = await createFixture()
    await prepare()
    const { fingerprint } = cert.snapshot().certificate!
    expect(platform.updateTrust).not.toHaveBeenCalled()
    await expect(cert.run({ kind: 'installCertificate', fingerprint: 'old' })).rejects.toMatchObject({
      code: 'CERT_NOT_READY'
    })
    expect(
      httpsCommand.safeParse({ kind: 'installCertificate', fingerprint, path: 'arbitrary.cer' }).success
    ).toBe(false)
    await cert.run({ kind: 'installCertificate', fingerprint })
    expect(cert.snapshot().certificate!.isTrusted).toBe(true)
    await cert.run({ kind: 'installCertificate', fingerprint })
    expect(platform.updateTrust).toHaveBeenCalledTimes(1)
    expect(vi.mocked(platform.updateTrust).mock.calls[0][0].root.raw).toEqual(getRoot())
    await enable(false)
    await expect(cert.run({ kind: 'removeTrust', fingerprint })).rejects.toMatchObject({
      code: 'HTTPS_RUNNING'
    })
    cert.disable()
    await cert.run({ kind: 'removeTrust', fingerprint })
    expect(cert.snapshot().certificate!.isTrusted).toBe(false)
    expect(cert.snapshot().isEnabled).toBe(false)
    await expect(enable(false)).rejects.toMatchObject({ code: 'NOT_TRUSTED' })
  })
  it('取消或信任库复查失败不会显示已经安装', async () => {
    const { cert, platform, prepare } = await createFixture()
    await prepare()
    const { fingerprint } = cert.snapshot().certificate!
    vi.mocked(platform.updateTrust).mockResolvedValueOnce(undefined)
    await expect(cert.run({ kind: 'installCertificate', fingerprint })).rejects.toMatchObject({
      code: 'TRUST_DECLINED'
    })
    expect(cert.snapshot().certificate!.isTrusted).toBe(false)
    expect(cert.snapshot().isEnabled).toBe(false)
    vi.mocked(platform.updateTrust).mockRejectedValueOnce(new Error('cancel'))
    await expect(cert.run({ kind: 'installCertificate', fingerprint })).rejects.toMatchObject({
      code: 'TRUST_DECLINED'
    })
    expect(cert.snapshot().certificate!.isTrusted).toBe(false)
  })
  it('通过浏览器可直接打开本地 HTTP 项目的 HTTPS 入口，校验来源、记录请求、修改字段、关闭端口', async () => {
    const backend = await server.listen('127.0.0.1', (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          name: 'dev',
          url: req.url,
          auth: req.headers.authorization,
          cookie: req.headers.cookie
        })
      )
    })
    onTestFinished(backend.close)
    const { cert, platform, prepare, proxy, capture, getRoot, send, rules } = await createFixture([
      localSite,
      checkSite
    ])
    await prepare()
    const { fingerprint } = cert.snapshot().certificate!
    const start = (project: string) =>
      cert.run({
        kind: 'enableHttps',
        clientTrust: true,
        fingerprint,
        sites: [localSite, checkSite],
        project
      })
    await expect(start('http://127.0.0.1:' + proxy.port)).rejects.toMatchObject({ code: 'PROJECT_LOOP' })
    expect(cert.snapshot().isEnabled).toBe(false)
    await start(backend.origin + '/app?token=private-secret#/start')
    expect(platform.updateTrust).not.toHaveBeenCalled()
    const local = cert.snapshot().preview!
    expect(local.origin).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/)
    expect(local.target).toBe(backend.origin)
    expect(local.url).toBe(local.origin + '/app?token=private-secret#/start')
    expect(cert.getProjectUrl()).toBe(local.origin + '/app?token=private-secret#/start')
    expect(cert.snapshot().activeSites).toContain(local.origin)
    const ca = new X509Certificate(getRoot()).toString()
    const read = (headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = getHttps(local.origin + '/api/test?value=hi', { agent: false, ca, headers }, (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => (body += chunk))
          res.once('end', () => resolve({ status: res.statusCode!, body }))
          res.on('error', reject)
        })
        req.on('error', reject)
      })
    const client = connectTls({ host: '127.0.0.1', port: Number(new URL(local.origin).port), ca })
    await once(client, 'secureConnect')
    client.write('GET / HTTP/1.1\r\nHost: other.test\r\nConnection: close\r\n\r\n')
    let denied = ''
    for await (const chunk of client) denied += chunk.toString()
    expect(denied).toContain('HTTP/1.1 421')
    expect((await read({ origin: 'https://other.test' })).status).toBe(421)
    const first = await read({ authorization: 'fake', cookie: 'sid=test' })
    expect(first.status).toBe(200)
    expect(JSON.parse(first.body)).toEqual({ name: 'dev', url: '/api/test?value=hi' })
    const entry = capture.getRequests().find((item) => item.url.startsWith(local.origin))!
    expect(entry.status).toBe(200)
    proxy.edits.run({ kind: 'saveFields', id: entry.id, fields: [{ path: ['name'], value: 'updated' }] })
    expect(JSON.parse((await read()).body).name).toBe('updated')
    rules.push({ ...mock('/api/test'), site: local.origin })
    expect((await read()).status).toBe(203)
    expect(await send('/api/status')).toContain('HTTPS 已连接')
    cert.disable()
    expect(proxy.edits.snapshot()).toHaveLength(0)
    expect(cert.getProjectUrl()).toBeUndefined()
    await expect(read()).rejects.toThrow()
  })
})

describe('本机调试范围与证书', () => {
  it('精确域名和端口会规范化，拒绝通配符、HTTP、账号与越界输入', () => {
    expect(parseSites('DEV.test\nhttps://dev.test:443/a?id=1 api.test:8443').sites).toEqual([
      'https://dev.test',
      'https://api.test:8443'
    ])
    for (const entry of [
      '*.example.test',
      'http://example.test',
      'https://a:b@test.test',
      '127.1',
      'data:hello',
      'https://dev.test:0'
    ]) {
      expect(parseSites(entry).error).toBeTruthy()
    }
    const command = { kind: 'enableHttps', fingerprint: 'current', clientTrust: false }
    for (const site of [
      'https://*.test',
      'https://a:b@test.test',
      'https://dev.test:0',
      'http://api.test',
      'https://api.test/path',
      'https://api.test/?secret=x'
    ]) {
      expect(httpsCommand.safeParse({ ...command, sites: [site] }).success).toBe(false)
    }
    expect(httpsCommand.safeParse({ ...command, sites: [checkSite, checkSite] }).success).toBe(false)
    expect(
      httpsCommand.safeParse({
        ...command,
        sites: Array.from({ length: 17 }, (_, i) => 'https://api' + i + '.example')
      }).success
    ).toBe(false)
    expect(httpsCommand.safeParse({ ...command, sites: [checkSite], key: 'external' }).success).toBe(false)
    expect(httpsCommand.safeParse({ kind: 'prepareCertificate', sites: [checkSite] }).success).toBe(false)
  })
  it('规则只回填启用的具体来源并去重，不包含转发目标、跳过规则和通配符', () => {
    const base = mock('/api')
    const rules: Rule[] = [
      { ...base, site: 'app.example' },
      { ...base, site: 'https://app.example:443' },
      {
        ...base,
        site: 'https://api.example:8443',
        action: { kind: 'forward', origin: 'http://localhost:5173' }
      },
      { ...base, site: '*.wild.example' },
      { ...base, site: '**.another.example' },
      { ...base, site: 'http://plain.example' },
      { ...base, site: 'skipped.example', action: { kind: 'skip' } },
      { ...base, site: 'inactive.example', isEnabled: false }
    ]
    expect(getRuleSites(rules)).toEqual(['https://app.example', 'https://api.example:8443'])
  })
  it('跟随已启用的规则，增删站点与环境切换不影响额外站点', async () => {
    const { cert, prepare, send, rules, platform, proxy } = await createFixture()
    await prepare()
    const fingerprint = cert.snapshot().certificate!.fingerprint
    const command = {
      kind: 'enableHttps' as const,
      fingerprint,
      clientTrust: true,
      sites: [checkSite],
      followRules: true
    }
    await cert.run(command)
    const startedAt = cert.snapshot().startedAt
    const api = { ...mock('/api'), site: 'https://api.example:8443' }
    rules.push(api, { ...api, id: randomUUID(), path: '/other' })
    await cert.syncRules()
    expect(cert.snapshot()).toMatchObject({
      followsRules: true,
      manualSites: [checkSite],
      activeSites: [checkSite, api.site]
    })
    expect(await send('/api', 'api.example:8443', 'api.example', 8443)).toContain('从工作台修改')
    api.isEnabled = false
    await cert.syncRules()
    expect(cert.snapshot().activeSites).toContain(api.site)
    rules.splice(1)
    await cert.syncRules()
    expect(cert.snapshot().activeSites).toEqual([checkSite])
    rules.splice(0, rules.length, { ...mock('/api'), site: 'https://new.example' })
    await cert.syncRules()
    expect(cert.snapshot().activeSites).toEqual([checkSite, 'https://new.example'])
    const pac = await (await fetch('http://127.0.0.1:' + proxy.port + '/https.pac')).text()
    expect(pac).not.toContain('api.example')
    expect(cert.snapshot().startedAt).toBe(startedAt)
    expect(cert.snapshot().certificate?.fingerprint).toBe(fingerprint)
    expect(platform.updateTrust).not.toHaveBeenCalled()
    await cert.run({ ...command, followRules: false })
    rules.push(api)
    await cert.syncRules()
    expect(cert.snapshot().activeSites).toEqual([checkSite])
    expect(await send('/api/status')).toContain('HTTPS 已连接')
  })

  it('自动跟随不超过范围上限，无法更新时停止解密旧环境', async () => {
    const { cert, rules, prepare, options } = await createFixture()
    await prepare()
    const fingerprint = cert.snapshot().certificate!.fingerprint
    const command = {
      kind: 'enableHttps' as const,
      fingerprint,
      clientTrust: true,
      sites: [],
      followRules: true
    }
    rules.push(mock('/*'))
    await cert.run(command)
    expect(cert.snapshot().activeSites).toEqual([checkSite])
    rules.push(
      ...Array.from({ length: 16 }, (_, i) => ({ ...mock('/api'), site: 'https://app' + i + '.example' }))
    )
    await cert.syncRules()
    expect(cert.snapshot().isEnabled).toBe(false)
    expect(cert.snapshot().activeSites).toEqual([])
    expect(options.notify).toHaveBeenCalledWith(expect.stringContaining('超过 16 个'))
    await expect(cert.run(command)).rejects.toMatchObject({ code: 'TOO_MANY_SITES' })
    await cert.run({ ...command, followRules: false, sites: [checkSite] })
    await cert.syncRules()
    expect(cert.snapshot().activeSites).toEqual([checkSite])
  })

  it('按工作台选择的域名直接调试，未信任时不写入，停用后不扩大范围', async () => {
    const site = 'https://api.project.example:8443'
    const { cert, prepare, enable, send, rules, platform, options } = await createFixture([site])
    await prepare()
    const original = await readFile(platform.path, 'utf8')
    await expect(enable(false)).rejects.toMatchObject({ code: 'NOT_TRUSTED' })
    expect(await readFile(platform.path, 'utf8')).toBe(original)
    const { fingerprint } = cert.snapshot().certificate!
    await cert.run({ kind: 'installCertificate', fingerprint })
    rules.push({ ...mock('/api'), site })
    await enable(false)
    expect(cert.snapshot().activeSites).toEqual([site])
    expect(cert.snapshot()).not.toHaveProperty('pending')
    expect(await send('/api', 'api.project.example:8443', 'api.project.example', 8443)).toContain(
      '从工作台修改'
    )
    expect(cert.snapshot().certificate?.fingerprint).toBe(fingerprint)
    expect(await readFile(platform.path, 'utf8')).not.toContain('api.project.example')
    cert.disable()
    const restored = await createCertificateService(options)
    try {
      expect(restored.snapshot().certificate?.sites).toEqual([site])
      expect(restored.snapshot().activeSites).toEqual([])
      expect(restored.snapshot().isEnabled).toBe(false)
      expect(platform.updateTrust).toHaveBeenCalledTimes(1)
    } finally {
      restored.dispose()
    }
  })
  it('电脑只安装一张根证书。空范围启用、增加域名、切换范围和重启都复用该指纹', async () => {
    const { cert, options, proxy, platform, send, getRoot, rules, capture } = await createFixture()
    expect(httpsCommand.safeParse({ kind: 'createRoot', sites: [checkSite] }).success).toBe(false)
    await cert.run({ kind: 'createRoot' })
    const { fingerprint, expiresAt, sites } = cert.snapshot().certificate!
    expect(sites).toEqual([])
    expect(expiresAt - Date.now()).toBeGreaterThan(3650 * 86_400_000 - 3000)
    expect(expiresAt - Date.now()).toBeLessThan(3654 * 86_400_000)
    await expect(cert.run({ kind: 'createRoot' })).rejects.toMatchObject({ code: 'ALREADY_ISSUED' })
    await cert.run({ kind: 'installCertificate', fingerprint })
    const apply = (sites: string[]) =>
      cert.run({ kind: 'enableHttps', sites, fingerprint, clientTrust: false })
    await apply([])
    expect(cert.snapshot().isEnabled).toBe(true)
    expect(cert.snapshot().activeSites).toEqual([])
    const pac = await (await fetch('http://127.0.0.1:' + proxy.port + '/https.pac')).text()
    expect(pac).not.toContain(checkSite)
    await cert.run({ kind: 'exportCertificate', destination: { folder: 'downloads', name: 'root' } })
    expect(new X509Certificate(getRoot()).fingerprint256).toBe(fingerprint)
    await apply([checkSite])
    expect(await send('/api/status')).toContain('HTTPS 已连接')
    const entry = capture.getRequests()[0]
    proxy.edits.run({
      kind: 'saveFields',
      id: entry.id,
      fields: [{ path: ['message'], value: 'still-active' }]
    })
    const second = 'https://next.dev.test'
    await apply([checkSite, second])
    rules.push({ ...mock('/next'), site: second })
    expect(await send('/next', 'next.dev.test', 'next.dev.test')).toContain('从工作台修改')
    expect(await send('/api/status')).toContain('still-active')
    expect(cert.snapshot().connections).toBeGreaterThan(0)
    await apply([second])
    expect(cert.snapshot().connections).toBe(0)
    expect(proxy.edits.snapshot()).toEqual([])
    expect(cert.snapshot().activeSites).toEqual([second])
    expect(cert.snapshot().certificate?.fingerprint).toBe(fingerprint)
    expect(cert.snapshot().certificate?.isTrusted).toBe(true)
    await expect(
      cert.run({
        kind: 'enableHttps',
        sites: ['https://unknown.test'],
        fingerprint: 'stale',
        clientTrust: false
      })
    ).rejects.toMatchObject({ code: 'CERT_NOT_READY' })
    expect(cert.snapshot().activeSites).toEqual([second])
    cert.dispose()
    const restored = await createCertificateService(options)
    try {
      expect(restored.snapshot().isEnabled).toBe(false)
      expect(restored.snapshot().certificate?.sites).toEqual([checkSite, second])
      await restored.run({ kind: 'enableHttps', fingerprint, sites: [second], clientTrust: false })
      expect(await send('/next', 'next.dev.test', 'next.dev.test')).toContain('从工作台修改')
      expect(platform.updateTrust).toHaveBeenCalledTimes(1)
    } finally {
      restored.dispose()
    }
  })
  it('恢复 HTTPS 只沿用手动来源，跟随规则时重新计算当前范围，显式关闭会清除偏好', async () => {
    const { cert, options, prepare, setTrust, rules, platform } = await createFixture()
    await prepare()
    setTrust(true)
    rules.push({ ...mock('/a'), site: 'https://first.example' })
    await cert.run({
      kind: 'enableHttps',
      fingerprint: cert.snapshot().certificate!.fingerprint,
      remember: true,
      clientTrust: false,
      sites: [checkSite],
      followRules: true
    })
    cert.dispose()
    expect(await readFile(platform.path + '.https', 'utf8')).not.toContain(checkSite)
    rules[0].site = 'https://second.example'
    const next = await createCertificateService(options)
    onTestFinished(() => next.dispose())
    expect(next.restoreOnLaunch).toBe(true)
    await next.resume()
    expect(next.snapshot().activeSites).toEqual([checkSite, 'https://second.example'])
    await next.suspend()
    expect(next.snapshot()).toMatchObject({ isStandby: true, isEnabled: false, activeSites: [] })
    next.dispose()
    const stopped = await createCertificateService(options)
    onTestFinished(() => stopped.dispose())
    expect(stopped.restoreOnLaunch).toBe(false)
    expect(stopped.snapshot()).toMatchObject({
      isStandby: true,
      manualSites: [checkSite],
      followsRules: true
    })
    await stopped.run({ kind: 'disableHttps' })
    expect(stopped.snapshot().isStandby).toBe(false)
    await expect(readFile(platform.path + '.https')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('恢复 HTTPS 前复查信任，失去信任后停止自动恢复', async () => {
    const { cert, options, prepare, setTrust } = await createFixture()
    await prepare()
    setTrust(true)
    await cert.run({
      kind: 'enableHttps',
      fingerprint: cert.snapshot().certificate!.fingerprint,
      remember: true,
      clientTrust: false,
      sites: [checkSite]
    })
    cert.dispose()
    setTrust(false)
    const next = await createCertificateService(options)
    onTestFinished(() => next.dispose())
    await expect(next.resume()).rejects.toMatchObject({ code: 'NOT_TRUSTED' })
    expect(next.snapshot()).toMatchObject({ isStandby: false, isEnabled: false })
    const final = await createCertificateService(options)
    expect(final.restoreOnLaunch).toBe(false)
    final.dispose()
  })

  it('单独信任客户端和 Agent 单次授权不保存为启动偏好', async () => {
    const { cert, options, prepare, setTrust, enable } = await createFixture()
    await prepare()
    await cert.run({
      kind: 'enableHttps',
      fingerprint: cert.snapshot().certificate!.fingerprint,
      remember: true,
      clientTrust: true,
      sites: [checkSite]
    })
    setTrust(true)
    await enable(false)
    await cert.suspend()
    expect(cert.snapshot().isStandby).toBe(false)
    cert.dispose()
    const next = await createCertificateService(options)
    expect(next.restoreOnLaunch).toBe(false)
    expect(next.snapshot().isStandby).toBe(false)
    next.dispose()
  })

  it('导出仅包含公有根证书，随配置重启不自动开启，清理前检查信任', async () => {
    const { cert, options, platform, prepare, enable, getRoot, setTrust } = await createFixture()
    await prepare()
    const stored = await readFile(platform.path, 'utf8')
    expect(stored).not.toContain('PRIVATE KEY')
    expect(Object.keys(JSON.parse(stored))).toEqual(['version', 'root', 'signer'])
    const published = new X509Certificate(getRoot())
    const { fingerprint } = cert.snapshot().certificate!
    expect(published.fingerprint256).toBe(fingerprint)
    expect(published.ca).toBe(true)
    expect(JSON.stringify(cert.snapshot())).not.toContain('encrypted')
    await expect(enable(false)).rejects.toMatchObject({ code: 'NOT_TRUSTED' })
    setTrust(true)
    await enable(false)
    expect(cert.snapshot().isEnabled).toBe(true)
    cert.disable()
    const next = await createCertificateService(options)
    expect(next.snapshot().isEnabled).toBe(false)
    expect(next.snapshot().certificate?.fingerprint).toBe(fingerprint)
    await expect(next.run({ kind: 'removeCertificate', fingerprint })).rejects.toMatchObject({
      code: 'STILL_TRUSTED'
    })
    setTrust(false)
    await next.run({ kind: 'removeCertificate', fingerprint })
    expect(next.snapshot().certificate).toBeNull()
    await expect(readFile(platform.path)).rejects.toMatchObject({ code: 'ENOENT' })
    next.dispose()
  })
  it('持续调试时自动续签短期站点证书，代理端口、已建立连接和根证书保持不变', async () => {
    const { cert, platform, prepare, enable, open, getRoot } = await createFixture()
    const day = 86_400_000
    // 将初始签发安排在 24 天前，续签前后的两张证书都能通过 TLS 客户端的实际时钟检查。
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.setSystemTime(Date.now() - 24 * day - 60_000)
      await prepare()
      const root = new X509Certificate(getRoot())
      const fingerprint = root.fingerprint256
      await cert.run({ kind: 'installCertificate', fingerprint })
      await enable(false)
      const startedAt = cert.snapshot().startedAt
      const first = await open()
      const original = first.getPeerX509Certificate()!
      expect(Date.parse(original.validTo) - Date.now()).toBeCloseTo(30 * day, -4)
      vi.setSystemTime(Date.now() + 23 * day)
      await vi.advanceTimersByTimeAsync(day)
      await vi.waitFor(
        async () => {
          const next = await open()
          const renewed = next.getPeerX509Certificate()!
          next.destroy()
          expect(renewed.fingerprint256).not.toBe(original.fingerprint256)
          expect(renewed.verify(root.publicKey)).toBe(true)
          expect(Date.parse(renewed.validTo)).toBeGreaterThan(Date.parse(original.validTo) + 20 * day)
        },
        { timeout: 3000 }
      )
      expect(first.destroyed).toBe(false)
      first.destroy()
      expect(cert.snapshot().startedAt).toBe(startedAt)
      expect(cert.snapshot().certificate?.fingerprint).toBe(fingerprint)
      expect(platform.updateTrust).toHaveBeenCalledTimes(1)
      cert.disable()
    } finally {
      vi.useRealTimers()
    }
  })
  it('旧版证书仍可调试已有项目，撤销旧信任后才允许一次性更换', async () => {
    const { cert, platform, options, setTrust, open } = await createFixture()
    cert.dispose()
    const { vault } = platform
    const authority = addSites(await createRoot(vault), vault, [checkSite])
    const fingerprint = new X509Certificate(authority.root).fingerprint256
    const identities = await issue({
      bundle: authority,
      sites: [checkSite],
      vault,
      signal: new AbortController().signal
    })
    const [identity] = identities
    const der = createPrivateKey(identity.key).export({ type: 'pkcs8', format: 'der' })
    const encrypted = vault
      .seal(
        JSON.stringify({
          root: fingerprint,
          site: checkSite,
          leaf: new X509Certificate(identity.cert).fingerprint256,
          pem: der.toString('base64')
        })
      )
      .toString('base64')
    der.fill(0)
    wipe(identities)
    await writeFile(
      platform.path,
      JSON.stringify({
        version: 1,
        root: authority.root,
        leaves: [{ site: checkSite, cert: identity.cert, encrypted }]
      })
    )
    setTrust(true)
    const legacy = await createCertificateService(options)
    try {
      expect(legacy.snapshot().certificate?.isLegacy).toBe(true)
      await legacy.run({ kind: 'enableHttps', sites: [checkSite], clientTrust: false, fingerprint })
      const client = await open(checkHost, new X509Certificate(authority.root).raw)
      client.destroy()
      await expect(
        legacy.run({ kind: 'enableHttps', sites: ['https://new.test'], fingerprint, clientTrust: false })
      ).rejects.toMatchObject({ code: 'LEGACY_ROOT' })
      await expect(legacy.run({ kind: 'replaceRoot', fingerprint })).rejects.toMatchObject({
        code: 'HTTPS_RUNNING'
      })
      legacy.disable()
      await expect(legacy.run({ kind: 'replaceRoot', fingerprint })).rejects.toMatchObject({
        code: 'STILL_TRUSTED'
      })
      await legacy.run({ kind: 'removeTrust', fingerprint })
      await legacy.run({ kind: 'replaceRoot', fingerprint })
      const next = legacy.snapshot().certificate!
      expect(next.isLegacy).toBe(false)
      expect(next.isTrusted).toBe(false)
      expect(next.sites).toEqual([checkSite])
      expect(next.fingerprint).not.toBe(fingerprint)
      await expect(legacy.run({ kind: 'installCertificate', fingerprint })).rejects.toMatchObject({
        code: 'CERT_NOT_READY'
      })
      await expect(legacy.run({ kind: 'replaceRoot', fingerprint: next.fingerprint })).rejects.toMatchObject({
        code: 'ROOT_CURRENT'
      })
      expect(platform.updateTrust).toHaveBeenCalledTimes(1)
      await legacy.run({ kind: 'installCertificate', fingerprint: next.fingerprint })
      await legacy.run({
        kind: 'enableHttps',
        sites: ['https://new.test'],
        fingerprint: next.fingerprint,
        clientTrust: false
      })
      expect(legacy.snapshot().certificate?.fingerprint).toBe(next.fingerprint)
      expect(platform.updateTrust).toHaveBeenCalledTimes(2)
    } finally {
      legacy.dispose()
    }
  })
  it('过期后立即停止调试，旧指纹不能重新开启', async () => {
    const { cert, start, enable } = await createFixture()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      await start()
      const lifetime = cert.snapshot().certificate!.expiresAt - Date.now()
      vi.setSystemTime(Date.now() + lifetime - 60_000)
      await vi.advanceTimersByTimeAsync(86_400_010)
      expect(cert.snapshot().isEnabled).toBe(false)
      expect(cert.snapshot().warning).toContain('过期')
      await expect(enable()).rejects.toMatchObject({ code: 'CERT_EXPIRED' })
    } finally {
      vi.useRealTimers()
    }
  })
  it('本地文件被篡改时拒绝加载，原文件保留', async () => {
    const { platform, options, prepare } = await createFixture()
    await prepare()
    const saved = JSON.parse(await readFile(platform.path, 'utf8'))
    saved.signer = Buffer.from('damaged').toString('base64')
    await writeFile(platform.path, JSON.stringify(saved))
    const next = await createCertificateService(options)
    expect(next.snapshot().certificate).toBeNull()
    expect(next.snapshot().warning).toContain('保留')
    await expect(next.run({ kind: 'createRoot' })).rejects.toMatchObject({
      code: 'ALREADY_ISSUED'
    })
    expect(next.snapshot().isDamaged).toBe(true)
    await next.run({ kind: 'archiveDamagedCertificate' })
    expect(next.snapshot().isDamaged).toBe(false)
    const directory = dirname(platform.path)
    const archive = (await readdir(directory)).find((entry) => entry.endsWith('.bak'))
    expect(archive).toBeTruthy()
    expect(await readFile(join(directory, archive!), 'utf8')).toBe(JSON.stringify(saved))
    await next.run({ kind: 'createRoot' })
    await next.run({
      kind: 'enableHttps',
      sites: [checkSite],
      fingerprint: next.snapshot().certificate!.fingerprint,
      clientTrust: true
    })
    expect(next.snapshot().certificate?.sites).toEqual([checkSite])
    await expect(next.run({ kind: 'archiveDamagedCertificate' })).rejects.toMatchObject({
      code: 'CANNOT_ARCHIVE'
    })
    next.dispose()
  })
})

describe('当前客户端通过本机代理调试已选择的 HTTPS 站点', () => {
  it('显示完整路径与凭据，修改、停用、忽略即时生效', async () => {
    const { capture, cert, start, rules, send } = await createFixture()
    await start()
    const path = '/api/status?token=example-private'
    const first = await send(path)
    expect(first).toContain('HTTP/1.1 200')
    expect(first).toContain('HTTPS 已连接')
    const [row] = capture.getRequests()
    expect(row).toMatchObject({ method: 'GET', status: 200, source: 'proxy' })
    const detail = capture.getDetail(row.id)
    expect(detail?.responseBody).toContain('/api/status')
    expect(row.url).toContain('token=example-private')
    expect(detail?.requestHeaders.authorization).toBe('Bearer example-private')
    rules.push(mock('/api/status'))
    const second = await send(path)
    expect(second).toContain('HTTP/1.1 203')
    expect(second).toContain('从工作台修改')
    expect(capture.getRequests().at(-1)).toMatchObject({ rule: 'mock', ruleId: rules[0].id })
    rules[0].isEnabled = false
    expect(await send(path)).toContain('HTTPS 已连接')
    rules[0] = { ...mock('/api/status'), action: { kind: 'skip' } }
    expect(await send(path)).toContain('HTTPS 已连接')
    expect(capture.getRequests()).toHaveLength(3)
    expect(cert.snapshot().connections).toBe(4)
  })
  it('拒绝未信任、跨站点、端口不符、绝对网址和双斜线请求', async () => {
    const { capture, start, send, open } = await createFixture()
    await start()
    await expect(open(checkHost, Buffer.alloc(0))).rejects.toThrow()
    expect(await send('/', 'unselected.test')).toContain('HTTP/1.1 421')
    expect(await send('/', checkHost + ':8443')).toContain('HTTP/1.1 421')
    expect(await send('//else.test/hello')).toContain('HTTP/1.1 421')
    expect(await send('https://else.test/hello')).toContain('HTTP/1.1 421')
    expect(capture.getRequests()).toHaveLength(0)
  })
  it.each([
    { target: '127.0.0.1', bind: '127.0.0.1', explicitWss: false },
    { target: '127.0.0.1', bind: '::1', explicitWss: true },
    { target: '[::1]', bind: '127.0.0.1', explicitWss: true }
  ])(
    '同域 HTTPS 与 WSS 保留 Host 和热更新协议，排除路径不记录（规则 $target，监听 $bind）',
    async ({ target, bind, explicitWss }) => {
      const { start, rules, send, capture, open } = await createFixture()
      const received: unknown[] = []
      const local = createServer((req, res) => {
        received.push([req.headers.host, req.url, req.headers.authorization, req.headers.cookie])
        res.end('local')
      })
      local.on('upgrade', (req, socket) => {
        received.push([req.headers.host, req.url, req.headers['sec-websocket-protocol']])
        socket.on('error', () => socket.destroy())
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n'
        )
        socket.pipe(socket)
      })
      local.listen(0, bind)
      await once(local, 'listening')
      onTestFinished(() => {
        local.close()
      })
      const address = local.address()
      if (!address || typeof address === 'string') throw new Error('测试服务未启动')
      const addressText = target + ':' + address.port
      rules.push({
        ...mock('/*'),
        method: '*',
        action: { kind: 'host', address: addressText, localHttp: true, exclude: '/shared/' }
      })
      if (explicitWss) {
        rules.push({
          ...mock('/*'),
          site: 'wss://' + checkHost,
          method: '*',
          action: { kind: 'native', text: 'wss://' + addressText + ' enable://proxyHost' }
        })
      }
      await start()
      expect(await send('/shared/asset.js')).toContain('HTTPS 已连接')
      expect(capture.getRequests()).toHaveLength(0)
      expect(await send('/dev/?hot=1')).toContain('local')
      expect(received[0]).toEqual([
        checkHost,
        '/dev/?hot=1',
        'Bearer example-private',
        'test=example-private'
      ])
      const client = await open()
      const handshake = once(client, 'data')
      client.write(
        'GET /hmr?token=demo HTTP/1.1\r\nHost: ' +
          checkHost +
          '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n'
      )
      expect((await handshake)[0].toString()).toContain('101 Switching Protocols')
      expect(received[1]).toEqual([explicitWss ? addressText : checkHost, '/hmr?token=demo', 'vite-hmr'])
      const echo = once(client, 'data')
      client.write('ping')
      expect((await echo)[0].toString()).toBe('ping')
      client.destroy()
      expect(capture.getRequests().map((r) => r.status)).toEqual([200, 101])
    }
  )
  it('证书插件检查域名，TLS 参数从选定目录加载并保留验证', async () => {
    const {
      platform: { vault }
    } = await createFixture()
    const authority = addSites(await createRoot(vault), vault, [checkSite])
    const [identity] = await issue({
      bundle: authority,
      sites: [checkSite],
      vault,
      signal: AbortSignal.timeout(5000)
    })
    const dir = await mkdtemp(join(tmpdir(), 'wl-certs-'))
    const engine = createEngine()
    onTestFinished(() => {
      engine.close()
      wipe([identity])
      return rm(dir, { recursive: true, force: true })
    })
    await writeFile(join(dir, 'site.crt'), identity.cert)
    await writeFile(join(dir, 'site.key'), identity.key)
    await engine.apply(
      [
        checkHost + ' sniCallback://choose(dev)',
        '```choose',
        'return sniValue === "dev" ? {cert:"site.crt",key:"site.key"} : null',
        '```'
      ].join('\n')
    )
    const plan = engine.match({ url: checkSite, method: 'CONNECT' })
    expect(await selectIdentity(plan, checkHost, dir)).toBeDefined()
    await expect(selectIdentity(plan, 'unrelated.invalid', dir)).rejects.toThrow(/不匹配/)
    await writeFile(join(dir, 'package.json'), '{"name":"whistle.choose","main":"main.cjs"}')
    await writeFile(
      join(dir, 'main.cjs'),
      [
        'const read=name=>require("node:fs").readFileSync(require("node:path").join(__dirname,name),"utf8")',
        'exports.sniCallback=req=>req.originalReq.sniValue==="dev"?{cert:read("site.crt"),key:read("site.key")}:null'
      ].join('\n')
    )
    await engine.loadPlugin(dir)
    const native = engine.match({ url: checkSite, method: 'CONNECT' })
    expect(await selectIdentity(native, checkHost)).toBeDefined()
    await expect(selectIdentity(native, 'unrelated.invalid')).rejects.toThrow(/不匹配/)
    const options = await tlsOptions(['cert=site.crt&key=site.key', 'minVersion=TLSv1.2'], dir)
    expect(options.minVersion).toBe('TLSv1.2')
    expect(options.cert).toBeTruthy()
    await expect(tlsOptions(['rejectUnauthorized=false'])).rejects.toThrow()
  })
  it('上游启用 HTTP/2 时保留原始主机、路径与响应体', async () => {
    const {
      platform: { vault }
    } = await createFixture()
    const authority = addSites(await createRoot(vault), vault, [checkSite])
    const [identity] = await issue({
      bundle: authority,
      sites: [checkSite],
      vault,
      signal: new AbortController().signal
    })
    const old = getCACertificates()
    const backend = createSecureServer({ key: identity.key, cert: identity.cert }, (req, res) => {
      if (req.method === 'POST') {
        req.pipe(res)
        return
      }
      res.end([req.httpVersion, req.headers[':authority'], req.url].join('|'))
    })
    const negotiated = once(backend, 'secureConnection')
    const engine = createEngine()
    onTestFinished(() => {
      setDefaultCACertificates(old)
      engine.close()
      backend.close()
      wipe([identity])
    })
    backend.listen(0, '127.0.0.1')
    await once(backend, 'listening')
    const address = backend.address()
    if (!address || typeof address === 'string') throw new Error('端口错误')
    setDefaultCACertificates([...old, authority.root])
    await engine.apply(
      checkHost +
        ' 127.0.0.1:' +
        address.port +
        ' enable://http2 tlsOptions://minVersion=TLSv1.2&maxVersion=TLSv1.2'
    )
    const url = new URL('/api?x=1', checkSite)
    const plan = engine.match({ url: url.href, method: 'GET' })
    const reply = await engine.send(url, {
      plan,
      headers: {},
      method: 'GET',
      body: Buffer.alloc(0),
      signal: AbortSignal.timeout(3000)
    })
    let text = ''
    for await (const chunk of reply) text += chunk
    expect(text).toBe('2.0|' + checkHost + '|/api?x=1')
    expect((await negotiated)[0].getProtocol()).toBe('TLSv1.2')
    await engine.apply(
      checkHost + ' 127.0.0.1:' + address.port + ' enable://http2 reqSpeed://80 resSpeed://80'
    )
    const bytes = Buffer.alloc(1000, 42)
    const paced = await engine.send(url, {
      plan: engine.match({ url: url.href, method: 'POST' }),
      headers: {},
      method: 'POST',
      body: bytes,
      signal: AbortSignal.timeout(3000)
    })
    const chunks: Buffer[] = []
    for await (const chunk of paced) chunks.push(chunk)
    expect(Buffer.concat(chunks)).toEqual(bytes)
  })
  it('上游 CONNECT 不接收登录字段，原站通过 TLS 校验后能收到完整会话', async () => {
    const {
      platform: { vault },
      rules,
      start,
      send
    } = await createFixture()
    const authority = addSites(await createRoot(vault), vault, [checkSite])
    const [identity] = await issue({
      bundle: authority,
      sites: [checkSite],
      vault,
      signal: new AbortController().signal
    })
    const old = getCACertificates()
    const seen: unknown[] = []
    const backend = createHttps({ key: identity.key, cert: identity.cert }, (req, res) => {
      seen.push([req.headers.host, req.url, req.headers.cookie, req.headers.authorization])
      res.end('secure')
    })
    backend.on('secureConnection', (socket) => seen.push(Reflect.get(socket, 'servername')))
    backend.listen(0, '127.0.0.1')
    await once(backend, 'listening')
    const address = backend.address()
    if (!address || typeof address === 'string') throw new Error('测试 HTTPS 服务未启动')
    const via = createServer()
    via.on('connect', (req, socket) => {
      seen.push([req.url, req.headers.cookie, req.headers.authorization])
      const target = connect(address.port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        socket.pipe(target).pipe(socket)
      })
      target.on('error', () => socket.destroy())
      socket.on('error', () => target.destroy())
      socket.on('close', () => target.destroy())
    })
    via.listen(0, '127.0.0.1')
    await once(via, 'listening')
    onTestFinished(() => {
      setDefaultCACertificates(old)
      backend.close()
      via.close()
      wipe([identity])
    })
    const proxy = via.address()
    if (!proxy || typeof proxy === 'string') throw new Error('测试代理未启动')
    rules.push({
      ...mock('/*'),
      method: '*',
      action: { kind: 'host', address: '192.0.2.17', via: '127.0.0.1:' + proxy.port }
    })
    await start()
    setDefaultCACertificates([...old, authority.root])
    expect(await send('/asset.js?a=1')).toContain('secure')
    expect(seen).toEqual([
      ['192.0.2.17:443', undefined, undefined],
      checkHost,
      [checkHost, '/asset.js?a=1', 'test=example-private', 'Bearer example-private']
    ])
    setDefaultCACertificates(old)
    expect(await send('/asset.js?a=2')).toContain('证书校验失败')
    expect(seen.filter((item) => Array.isArray(item) && item[0] === checkHost)).toHaveLength(1)
  })
  it.each(['localhost', '127.0.0.1'])(
    'HTTPS 改写到本机 HTTP 服务 %s 时保留登录字段及改写后的路径',
    async (host) => {
      const site = 'https://api.dev.test:8443'
      const { start, rules, send, capture } = await createFixture([checkSite, site])
      const received: unknown[] = []
      const target = await server.listen('127.0.0.1', (req, res) => {
        received.push([req.headers.host, req.url, req.headers.authorization, req.headers.cookie])
        res.end('ok')
      })
      onTestFinished(() => target.close())
      const address = host + ':' + new URL(target.origin).port
      rules.push({
        ...mock('/api/*'),
        site,
        action: { kind: 'forward', origin: 'http://' + address + '/local/', replacePrefix: true }
      })
      await start()
      expect(await send('/api/status')).toContain('HTTPS 已连接')
      const result = await send('/api/status?ok=1', 'api.dev.test:8443', 'api.dev.test', 8443)
      expect(result).toContain('HTTP/1.1 200')
      expect(received).toEqual([
        [address, '/local/status?ok=1', 'Bearer example-private', 'test=example-private']
      ])
      expect(capture.getRequests().at(-1)).toMatchObject({ rule: 'forward', status: 200 })
      expect(capture.getDetail(capture.getRequests().at(-1)!.id)?.requestHeaders.authorization).toBe(
        'Bearer example-private'
      )
    }
  )
  it('新增 HTTPS 范围时使对应的旧隧道重连，保留同一主机其他端口的连接', async () => {
    const selected = await server.listen('127.0.0.1', (_req, res) => res.end('selected'))
    const other = await server.listen('127.0.0.1', (_req, res) => res.end('unaffected'))
    onTestFinished(() => {
      selected.close()
      other.close()
    })
    const site = selected.origin.replace('http:', 'https:')
    const { prepare, enable, tunnel, open } = await createFixture([site])
    await prepare()
    const port = Number(new URL(site).port)
    const previous = await tunnel('127.0.0.1', port)
    const untouched = await tunnel('127.0.0.1', Number(new URL(other.origin).port))
    const closed = once(previous, 'close')
    previous.resume()
    await enable()
    await closed
    const tls = await open('127.0.0.1', undefined, port)
    expect(tls.authorized).toBe(true)
    tls.destroy()
    untouched.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    let data = ''
    for await (const chunk of untouched) data += chunk.toString()
    expect(data).toContain('unaffected')
  })

  it('选择 443 端口不会影响其他端口的普通 TCP 隧道，关闭调试时切断已有调试连接', async () => {
    const { start, cert, open, tunnel, capture } = await createFixture([checkSite, 'https://127.0.0.1'])
    const target = await server.listen('127.0.0.1', (_req, res) => res.end('opaque test'))
    onTestFinished(() => target.close())
    await start()
    const untouched = await tunnel('127.0.0.1', Number(new URL(target.origin).port))
    untouched.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    let data = ''
    for await (const chunk of untouched) data += chunk.toString()
    expect(data).toContain('opaque test')
    expect(cert.snapshot().connections).toBe(0)
    expect(capture.getRequests()).toHaveLength(0)
    const client = await open()
    client.resume()
    const closed = new Promise<void>((resolve, reject) => {
      client.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ECONNRESET') reject(error)
      })
      client.once('close', () => resolve())
    })
    await cert.run({ kind: 'disableHttps' })
    await closed
    expect(cert.snapshot().isEnabled).toBe(false)
    expect(client.destroyed).toBe(true)
  })
})

describe('通过真实上游保留未修改的数据', () => {
  it('压缩 JSON 可按路径临时修改，未编辑字段、响应码和跨域许可原样保留', async () => {
    const { start, capture, proxy, rules, open, cert } = await createFixture()
    let n = 0
    const target = await server.listen('127.0.0.1', (req, res) => {
      const json = `{"item":{"title":"节目","rating":8.1},"ok":true,"counter":${++n},"id":90071992547409939,"token":"example-private"}`
      res.writeHead(201, {
        'content-type': 'application/json;charset=utf-8',
        'content-encoding': 'gzip',
        'access-control-allow-origin': 'https://client.test',
        etag: 'test'
      })
      res.end(gzipSync(req.url?.includes('changed') ? '{"item":null}' : json))
    })
    onTestFinished(() => target.close())
    rules.push({ ...mock('/live'), action: { kind: 'forward', origin: target.origin, replacePrefix: false } })
    await start()
    const query = async (suffix = '') => {
      const client = await open()
      const operation = request({
        hostname: checkHost,
        path: '/live' + suffix,
        createConnection: () => client,
        headers: { host: checkHost, connection: 'close' }
      })
      const received = once(operation, 'response')
      operation.end()
      const [response] = (await received) as [IncomingMessage]
      expect(response.statusCode).toBe(201)
      const chunks: Buffer[] = []
      for await (const item of response) chunks.push(Buffer.from(item))
      const data = Buffer.concat(chunks)
      return {
        text: response.headers['content-encoding'] === 'gzip' ? gunzipSync(data).toString() : data.toString(),
        status: response.statusCode,
        headers: response.headers
      }
    }
    expect((await query('?first')).text).toContain('"counter":1')
    const original = capture.getRequests()[0]
    expect(capture.getDetail(original.id)?.responseBody).toContain('example-private')
    expect(() =>
      proxy.edits.run({
        kind: 'saveFields',
        id: original.id,
        fields: [{ path: ['item', 'title'], value: 5 }]
      })
    ).toThrow()
    proxy.edits.run({
      kind: 'saveFields',
      id: original.id,
      fields: [
        { path: ['item', 'title'], value: '更新后的标题' },
        { path: ['ok'], value: false }
      ]
    })
    const updated = await query('?next')
    expect(updated.text).toBe(
      '{"item":{"title":"更新后的标题","rating":8.1},"ok":false,"counter":2,"id":90071992547409939,"token":"example-private"}'
    )
    expect(updated.status).toBe(201)
    expect(updated.headers['content-encoding']).toBeUndefined()
    expect(updated.headers.etag).toBeUndefined()
    expect(updated.headers['content-length']).toBe(String(Buffer.byteLength(updated.text)))
    expect(updated.headers['access-control-allow-origin']).toBe('https://client.test')
    const current = capture.getRequests().at(-1)!
    expect(current.changes).toBe(2)
    expect(capture.getDetail(current.id)?.responseBody).toContain('example-private')
    const changed = await query('?changed')
    expect(changed.text).toBe('{"item":null}')
    expect(changed.headers['content-encoding']).toBe('gzip')
    expect(capture.getDetail(capture.getRequests().at(-1)!.id)?.changeNote).toContain('字段')
    cert.disable()
    expect(proxy.edits.snapshot()).toHaveLength(0)
  })
  it('超限分块和有完整性签名的内容原样送达，停止后不再使用本轮改动', async () => {
    const { start, capture, proxy, rules, open, send, cert, enable } = await createFixture()
    const large = JSON.stringify({ name: '保留', payload: '1234567890'.repeat(30000) })
    const target = await server.listen('127.0.0.1', (req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url?.includes('large')) {
        res.write(large.slice(0, 32000))
        res.write(large.slice(32000, 96000))
        res.end(large.slice(96000))
        return
      }
      if (req.url?.includes('signed')) res.setHeader('signature', 'example')
      res.end('{"name":"保留"}')
    })
    onTestFinished(() => target.close())
    rules.push({ ...mock('/size'), action: { kind: 'forward', origin: target.origin, replacePrefix: false } })
    await start()
    await send('/size')
    const id = capture.getRequests()[0].id
    proxy.edits.run({ kind: 'saveFields', id, fields: [{ path: ['name'], value: '替换' }] })
    expect(await send('/size')).toContain('替换')
    expect(await send('/size?signed')).toContain('保留')
    const socket = await open()
    const operation = request({
      hostname: checkHost,
      path: '/size?large',
      createConnection: () => socket,
      headers: { host: checkHost, connection: 'close' }
    })
    const received = once(operation, 'response')
    operation.end()
    const [response] = (await received) as [IncomingMessage]
    expect(response.statusCode).toBe(200)
    const data: Buffer[] = []
    for await (const chunk of response) data.push(chunk)
    expect(Buffer.concat(data).length).toBe(Buffer.byteLength(large))
    expect(Buffer.concat(data).equals(Buffer.from(large))).toBe(true)
    expect(capture.getDetail(capture.getRequests().at(-1)!.id)?.changeNote).toContain('原始响应')
    cert.disable()
    await enable()
    expect(await send('/size')).toContain('保留')
  })
})

describe('HTTPS 本机接入与上游校验', () => {
  const openssl =
    process.platform === 'win32'
      ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe')
      : '/usr/bin/openssl'
  it.runIf(existsSync(openssl))(
    '模拟普通 HTTPS 站点，应用范围时不探测服务器，实际请求仍严格检查上游证书',
    async () => {
      const original = getCACertificates()
      const directory = await mkdtemp(join(tmpdir(), 'wavelock-site-'))
      onTestFinished(async () => {
        setDefaultCACertificates(original)
        await rm(directory, { recursive: true, force: true })
      })
      const host = '127.0.0.2'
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
          '/CN=local-test',
          '-addext',
          'subjectAltName=IP:' + host,
          '-keyout',
          'key.pem',
          '-out',
          'test.pem'
        ],
        { cwd: directory, windowsHide: true, stdio: 'ignore' }
      )
      const key = await readFile(join(directory, 'key.pem'))
      const cert = await readFile(join(directory, 'test.pem'), 'utf8')
      const paths: string[] = []
      let connections = 0
      const backend = createHttps({ cert, key }, (req, res) => {
        paths.push(req.url ?? '')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ source: '测试服务', path: req.url }))
      })
      backend.on('connection', () => {
        connections++
      })
      backend.listen(0, host)
      await once(backend, 'listening')
      onTestFinished(() => {
        backend.close()
        backend.closeAllConnections()
      })
      const endpoint = backend.address()
      if (!endpoint || typeof endpoint === 'string') throw new Error('未能启动临时 HTTPS 服务')
      const port = endpoint.port
      const authority = host + ':' + port
      const site = 'https://' + authority
      const fixture = await createFixture([site])
      const { cert: service, capture, enable, send, proxy, platform, options } = fixture
      await service.run({ kind: 'createRoot' })
      const { fingerprint } = service.snapshot().certificate!
      await service.run({ kind: 'installCertificate', fingerprint })
      // 仅为本次隔离测试信任自建的回环服务。
      setDefaultCACertificates([...original, cert])
      await service.run({ kind: 'exportCertificate', destination: { folder: 'downloads', name: 'test' } })
      await enable(false)
      expect(connections).toBe(0)
      expect(paths).toEqual([])
      expect(service.snapshot().certificate?.fingerprint).toBe(fingerprint)
      const first = await send('/real?a=1', authority, host, port)
      expect(first).toContain('"source":"测试服务"')
      const [row] = capture.getRequests()
      expect(row).toMatchObject({ method: 'GET', url: site + '/real?a=1', status: 200 })
      proxy.edits.run({ kind: 'saveFields', id: row.id, fields: [{ path: ['source'], value: '已替换' }] })
      const updated = await send('/real?a=2', authority, host, port)
      expect(updated).toContain('{"source":"已替换","path":"/real?a=2"}')
      expect(paths).toEqual(['/real?a=1', '/real?a=2'])
      service.disable()
      const restored = await createCertificateService(options)
      try {
        await restored.run({ kind: 'enableHttps', fingerprint, clientTrust: false, sites: [site] })
        expect(await send('/restored', authority, host, port)).toContain('测试服务')
        expect(paths).toEqual(['/real?a=1', '/real?a=2', '/restored'])
        expect(platform.updateTrust).toHaveBeenCalledTimes(1)
      } finally {
        restored.dispose()
      }
      await enable(false)
      setDefaultCACertificates(original)
      const failed = await send('/real?a=3', authority, host, port)
      expect(failed).toContain('HTTP/1.1 502')
      expect(failed).toContain('证书校验失败')
      expect(failed).not.toContain('测试服务')
    }
  )
})
describe('浏览器仅接入本次 HTTPS 调试站点', () => {
  it('已保存的其他代理规则、同名不同端口和相似域名都不进入专用 PAC', async () => {
    const selected = 'https://app.dev.test:8443'
    const { cert, rules, proxy, prepare } = await createFixture([checkSite, selected])
    await prepare()
    rules.push({ ...mock('/api'), site: 'unrelated.test' })
    const fingerprint = cert.snapshot().certificate!.fingerprint
    const enable = (sites: string[]) =>
      cert.run({ kind: 'enableHttps', fingerprint, sites, clientTrust: true })
    expect(cert.snapshot().activeSites).toEqual([])
    await enable([selected])
    const get = async (name: string) =>
      await (await fetch(`http://127.0.0.1:${proxy.port}/${name}.pac?v=10`)).text()
    expect(await get('proxy')).toContain('unrelated.test')
    const pac = await get('https')
    expect(pac).not.toContain('unrelated.test')
    expect(pac).not.toContain(checkSite)
    const resolve = runInNewContext(pac + '\nFindProxyForURL') as (url: string, host: string) => string
    for (const url of [selected, selected + '/a/?b=3'])
      expect(resolve(url, new URL(url).hostname)).toContain('PROXY 127.0.0.1:')
    for (const url of [
      'https://app.dev.test/',
      'https://app.dev.test:8444/',
      'http://app.dev.test:8443/',
      'https://a.app.dev.test:8443/',
      'https://unrelated.test/api',
      'https://check.wavelock.test/'
    ]) {
      expect(resolve(url, new URL(url).hostname)).toBe('DIRECT')
    }
    cert.disable()
    expect(await get('https')).not.toContain(selected)
  })
})
