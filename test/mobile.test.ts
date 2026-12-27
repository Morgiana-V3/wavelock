/** 只在回环地址解码、兑换、验证 Wi-Fi 代理的配对二维码，测试不会开放局域网端口。 */
import { once } from 'node:events'
import { request } from 'node:http'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { chromium } from 'playwright-core'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createEngine } from '@/main/module/engine'
import * as addresses from '@/main/module/mobile/address'
import { openLan } from '@/main/module/mobile/proxy'
import { server } from './fixtures/server'

const loopback = '127.0.0.1'

const readQr = (qr: string) => {
  const { data, width, height } = PNG.sync.read(Buffer.from(qr.split(',')[1], 'base64'))
  const value = jsQR(new Uint8ClampedArray(data), width, height)
  if (!value) throw new Error('二维码不可读')
  return new URL(value.data)
}

const connect = async () => {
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
    () => Buffer.from('public')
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
  return { lan, link, capture, site, redeem, send }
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
