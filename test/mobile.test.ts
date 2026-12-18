/** 只在回环地址解码、兑换、验证配对二维码，测试不会开放局域网端口。 */
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { chromium } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { openDemo } from '@/main/module/demo'
import { openMobile } from '@/main/module/mobile'
import { relay } from '@/main/module/relay'
import { server } from '@/main/lib/server'
import { runtime } from '@/config/runtime'
import type { Rule } from '@/module/rule'

vi.mock('@/assets/image/logo--wave.png?asset', () => ({
  default: resolve('src/assets/image/logo--wave.png')
}))

const readQr = (qr: string) => {
  const { data, width, height } = PNG.sync.read(Buffer.from(qr.split(',')[1], 'base64'))
  const value = jsQR(new Uint8ClampedArray(data), width, height)
  if (!value) throw new Error('二维码不可读')
  return new URL(value.data)
}

const connect = async () => {
  const demo = await openDemo()
  const capture = createCapture(vi.fn())
  const rules: Rule[] = []
  const mobile = await openMobile({
    address: runtime.loopback,
    url: new URL(demo.origin),
    isDemo: true,
    capture,
    getRules: () => rules,
    onChange: vi.fn()
  })
  const link = readQr(mobile.snapshot().qr)
  const dispose = () => {
    mobile.close()
    demo.close()
  }
  return { link, mobile, capture, rules, dispose }
}

describe('单站点手机调试', () => {
  it('远程来源不能对外共享', async () => {
    await expect(
      openMobile({
        address: runtime.loopback,
        url: new URL('https://example.com'),
        getRules: () => [],
        capture: createCapture(vi.fn()),
        onChange: vi.fn()
      })
    ).rejects.toMatchObject({ code: 'LOCAL_ONLY' })
  })

  it('拒绝未配对、无效凭据、跨站、重复配对；连接关闭后不再监听', async () => {
    const { link, capture, mobile, dispose } = await connect()
    const redeem = (token: string) => fetch(link, { method: 'POST', headers: { 'x-wavelock-pair': token } })
    try {
      expect((await fetch(link.origin)).status).toBe(403)
      expect((await redeem('wrong')).status).toBe(403)
      expect(capture.getRequests()).toHaveLength(0)
      const response = await redeem(link.hash.slice(1))
      expect(response.status).toBe(200)
      expect(mobile.snapshot().isPaired).toBe(true)
      expect(mobile.snapshot().qr).toBe('')
      expect((await redeem(link.hash.slice(1))).status).toBe(403)
      expect((await fetch(link.origin)).status).toBe(403)

      const cookie = response.headers.get('set-cookie')!.split(';')[0]
      expect((await fetch(link.origin, { headers: { cookie, origin: 'https://example.com' } })).status).toBe(
        403
      )
      const result = await fetch(link.origin + '/api/program?secret=private', { headers: { cookie } })
      expect((await result.json()).title).toBe('午夜鲸声')
      expect(capture.getRequests()).toHaveLength(1)
      expect(capture.getRequests()[0].source).toBe('phone')
      expect(JSON.stringify(capture.getRequests())).not.toContain('private')
      expect(JSON.stringify(capture.getDetail(capture.getRequests()[0].id))).not.toContain(cookie)
    } finally {
      dispose()
    }
    await expect(fetch(link.origin)).rejects.toThrow()
  })

  it.runIf(process.platform === 'win32')(
    '在 Edge 模拟手机视口，通过实际二维码打开、操作、模拟并旋转 H5',
    async () => {
      const { link, capture, mobile, rules, dispose } = await connect()
      try {
        const browser = await chromium.launch({ channel: 'msedge', headless: true })
        try {
          await mkdir('.artifact/phone', { recursive: true })
          const page = await browser.newPage({
            viewport: { width: 375, height: 812 },
            isMobile: true,
            hasTouch: true
          })
          page.setDefaultTimeout(6000)
          await page.goto(link.href)
          await page.getByText('午夜鲸声', { exact: true }).waitFor()
          expect(mobile.snapshot().isPaired).toBe(true)
          expect(page.url()).toBe(link.origin + '/')
          expect(
            capture.getRequests().find((row) => row.url.endsWith('/radio.css'))?.sizeBytes
          ).toBeGreaterThan(300)
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          await page.screenshot({ path: '.artifact/phone/portrait.png', fullPage: true })
          await page.getByText('喜欢 7').tap()
          await page.getByText('喜欢 8').waitFor()
          const like = capture.getRequests().find((row) => row.method === 'POST')
          expect(like?.source).toBe('phone')
          expect(JSON.parse(capture.getDetail(like!.id)!.requestBody)).toEqual({ station: 986 })
          rules.push({
            id: randomUUID(),
            site: '@demo',
            isEnabled: true,
            method: 'GET',
            path: '/api/program',
            action: { kind: 'mock', status: 200, json: '{"title":"移动调试中","likes":86}', delayMs: 10 }
          })
          await page.getByText('刷新节目').tap()
          await page.getByText('移动调试中').waitFor()
          expect(capture.getRequests().some((row) => row.rule === 'mock')).toBe(true)
          await page.setViewportSize({ width: 812, height: 375 })
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          await page.screenshot({ path: '.artifact/phone/landscape.png', fullPage: true })
          await page.getByText('模拟 503').tap()
          await page.getByText(/503 ·/).waitFor()
          expect(capture.getRequests().some((row) => row.status === 503)).toBe(true)
        } finally {
          await browser.close()
        }
      } finally {
        dispose()
      }
    },
    23000
  )
})

describe('本机转发边界', () => {
  it('转发保留方法和正文，忽略认证头和跨源重定向', async () => {
    const target = await server.listen(runtime.loopback, async (request, response) => {
      if (request.url === '/redirect') {
        response.writeHead(302, { location: 'https://example.com/' }).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk))
      }
      response.writeHead(201, { 'content-type': 'application/json', 'set-cookie': 'private' }).end(
        JSON.stringify({
          body: Buffer.concat(chunks).toString(),
          method: request.method,
          url: request.url,
          cookie: request.headers.cookie,
          auth: request.headers.authorization
        })
      )
    })
    const input = {
      method: 'POST',
      headers: { authorization: 'private', cookie: 'private', 'content-type': 'application/json' },
      body: Buffer.from('{"n":2}'),
      signal: AbortSignal.timeout(2000)
    }
    try {
      const result = await relay.respond({ ...input, url: new URL('/test/a?q=3', target.origin) })
      expect(result.status).toBe(201)
      expect(result.headers['set-cookie']).toBeUndefined()
      expect(JSON.parse(result.body.toString())).toEqual({
        body: '{"n":2}',
        method: 'POST',
        url: '/test/a?q=3'
      })
      const rejected = await relay.respond({ ...input, url: new URL('/redirect', target.origin) })
      expect(rejected.status).toBe(502)
      expect(rejected.headers.location).toBeUndefined()
    } finally {
      target.close()
    }
  })
})
