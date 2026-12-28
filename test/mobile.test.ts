/** 只在回环地址解码、兑换、验证 Wi-Fi 代理的配对二维码，测试不会开放局域网端口。 */
import 'reflect-metadata'
import { SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509'
import { once } from 'node:events'
import { request } from 'node:http'
import { request as requestSecure } from 'node:https'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { chromium } from 'playwright-core'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import * as addresses from '@/main/module/mobile/address'
import { openLan } from '@/main/module/mobile/proxy'
import { openProxy } from '@/main/module/proxy'
import { server } from './fixtures/server'

const loopback = '127.0.0.1'

const readQr = (qr: string) => {
  const { data, width, height } = PNG.sync.read(Buffer.from(qr.split(',')[1], 'base64'))
  const value = jsQR(new Uint8ClampedArray(data), width, height)
  if (!value) throw new Error('二维码不可读')
  return new URL(value.data)
}

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }

const createIdentity = async (site: string, type: 'ip' | 'dns', value: string) => {
  const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])
  const cert = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=Test',
    keys,
    signingAlgorithm: algorithm,
    extensions: [new SubjectAlternativeNameExtension([{ type, value }])]
  })
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
  const key = Buffer.from(`-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`)
  return { site, cert: cert.toString('pem'), key }
}

const connect = async () => {
  let ca = ''
  const fake = vi.spyOn(addresses, 'getAddresses').mockReturnValue([{ name: 'loopback', ip: loopback }])
  const engine = createEngine()
  const capture = createCapture(vi.fn())
  const site = await server.listen(loopback, (req, res) => res.end('page ' + req.url))
  const lan = await openLan(
    loopback,
    {
      engine,
      capture,
      port: 0,
      isRecordingAll: () => true,
      getRules: () => [],
      getHttpsSites: () => [site.origin.replace('http:', 'https:')]
    },
    () => undefined,
    () => Buffer.from('public'),
    async (address) => {
      const identity = await createIdentity('', 'ip', address)
      ca = identity.cert
      return identity
    }
  )
  onTestFinished(() => {
    lan.close()
    site.close()
    engine.close()
    fake.mockRestore()
  })
  const link = readQr(lan.snapshot()!.qr)
  const redeem = (token: string) => fetch(link, { method: 'POST', headers: { 'x-wavelock-pair': token } })
  /** 按手机设置代理后的方式发送请求，localAddress 用来模拟另一台设备。 */
  const send = async (url: string, localAddress = loopback) => {
    const operation = request({
      host: loopback,
      port: link.port,
      path: url,
      headers: { host: new URL(url).host },
      localAddress,
      agent: false
    })
    operation.end()
    const [response] = await once(operation, 'response')
    let body = ''
    for await (const part of response) body += part
    return { status: response.statusCode as number, body }
  }
  return { lan, link, capture, site, redeem, send, getCa: () => ca }
}

describe('Wi-Fi 代理配对', () => {
  it('只能绑定当前的局域网网卡', async () => {
    await expect(
      openLan(
        '203.0.113.9',
        {
          engine: createEngine(),
          capture: createCapture(vi.fn()),
          port: 0,
          isRecordingAll: () => true,
          getRules: () => []
        },
        () => undefined,
        () => Buffer.alloc(0)
      )
    ).rejects.toMatchObject({ code: 'ADDRESS' })
  })

  it('拒绝未配对、错误凭据、重复配对和其他设备，关闭后不再监听', async () => {
    const { lan, link, capture, site, redeem, send } = await connect()
    const page = site.origin + '/list?secret=private'
    const token = link.hash.slice(1)
    expect((await fetch(link.origin)).status).toBe(403)
    expect((await send(page)).status).toBe(403)
    expect((await redeem('wrong')).status).toBe(403)
    expect(lan.snapshot()?.isPaired).toBe(false)
    expect(capture.getRequests()).toHaveLength(0)

    expect((await redeem(token)).status).toBe(200)
    expect(lan.snapshot()).toMatchObject({ isPaired: true, qr: '' })
    expect((await redeem(token)).status).toBe(403)

    expect(await send(page)).toEqual({ status: 200, body: 'page /list?secret=private' })
    expect(capture.getRequests()).toHaveLength(1)
    expect(capture.getRequests()[0]).toMatchObject({ source: 'phone', url: page, status: 200 })
    expect((await send(page, '127.0.0.2')).status).toBe(403)
    expect((await send('http://other.test/')).status).toBe(403)
    expect(capture.getRequests()).toHaveLength(1)

    lan.close()
    expect(lan.snapshot()).toBeNull()
    await expect(fetch(link.origin)).rejects.toThrow()
  })

  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'

  it('iPhone 看到完整步骤，不在 Safari 里时提示换浏览器，换浏览器后不用重新配对', async () => {
    const { link, redeem } = await connect()
    const open = async (path: string, agent: string) =>
      (await fetch(link.origin + path, { headers: { 'user-agent': agent } })).text()
    expect((await fetch(link.origin + '/ca.cer')).status).toBe(403)
    expect((await fetch(link.origin + '/check')).status).toBe(403)
    await redeem(link.hash.slice(1))
    const wechat = await open('/', iphone + ' MicroMessenger/8.0')
    expect(wechat).toContain('用 Safari 打开')
    const safari = await open('/', iphone + ' Version/18.5 Mobile/15E148 Safari/604.1')
    expect(safari).not.toContain('用 Safari 打开')
    expect(safari).toContain('证书信任设置')
    expect(safari).toContain(link.origin + '/proxy.pac')
    expect(await open('/', 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile')).not.toContain('证书信任设置')
    const cert = await fetch(link.origin + '/ca.cer')
    expect(cert.headers.get('content-type')).toBe('application/x-x509-ca-cert')
    expect(await cert.text()).toBe('public')
  })

  it('证书检查以电脑收到的请求为准，按 App 分开显示，其他设备不能访问检测地址', async () => {
    const { lan, link, redeem, getCa } = await connect()
    await redeem(link.hash.slice(1))
    const visit = async (agent: string, trusted: boolean, localAddress = loopback) => {
      const html = await (await fetch(link.origin + '/check')).text()
      const address = /fetch\('(https:[^']+)'/.exec(html)![1]
      const isReached = await new Promise<boolean>((resolve) => {
        requestSecure(
          address + '1' + agent.length,
          { ca: trusted ? getCa() : undefined, localAddress },
          (res) => res.resume().on('end', () => resolve(true))
        )
          .on('error', () => resolve(false))
          .end()
      })
      await fetch(link.origin + '/check/result?id=1' + agent.length, {
        method: 'POST',
        headers: { 'user-agent': agent }
      })
      return isReached
    }
    expect(await visit(iphone + ' Version/18.5 Mobile/15E148 Safari/604.1', true)).toBe(true)
    expect(await visit(iphone + ' MicroMessenger/8.0', false)).toBe(false)
    expect(lan.snapshot()?.checks.map(({ app, status }) => [app, status])).toEqual([
      ['微信', 'untrusted'],
      ['Safari', 'trusted']
    ])
    expect(await visit(iphone + ' CriOS/140 Mobile Safari/604.1', true, '127.0.0.2')).toBe(false)
  })

  it('HTTPS 打开后私钥已被调用方清空，之后仍能开始配对', async () => {
    const fake = vi.spyOn(addresses, 'getAddresses').mockReturnValue([{ name: 'loopback', ip: loopback }])
    const proxy = await openProxy({
      port: 0,
      getRules: () => [],
      isRecordingAll: () => false,
      capture: createCapture(vi.fn())
    })
    onTestFinished(() => {
      proxy.close()
      fake.mockRestore()
    })
    const identity = await createIdentity('https://app.test', 'dns', 'app.test')
    await proxy.startHttps([identity], { onSecure: vi.fn(), onFailure: vi.fn() })
    identity.key.fill(0)
    await proxy.startLan(loopback, () => Buffer.from('public'))
    expect(proxy.lanState()).toMatchObject({ isPaired: false })
  })

  it.runIf(process.platform === 'win32')(
    '在 Edge 模拟手机扫码，页面给出 PAC 地址，网址里不留配对密钥',
    async () => {
      const { lan, link } = await connect()
      const browser = await chromium.launch({ channel: 'msedge', headless: true })
      try {
        const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true })
        page.setDefaultTimeout(6000)
        await page.goto(link.href)
        await page.getByText(link.origin + '/proxy.pac', { exact: true }).waitFor()
        expect(page.url()).toBe(link.origin + '/')
        expect(lan.snapshot()?.isPaired).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      } finally {
        await browser.close()
      }
    },
    23000
  )
})
