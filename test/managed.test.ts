/** 托管浏览器的纯逻辑部分：模拟匹配与交付、按键解析、页面结构压缩。不启动真实浏览器。 */
import { describe, expect, it, vi } from 'vitest'
import { createMocks, toPattern, toRegex } from '@/main/module/managed/mock'
import { parseKey } from '@/main/module/managed/keys'
import { formatTree, type AxNode } from '@/main/module/managed/snapshot'
import { fromElectronCookies, toCdpCookieParams, toElectronCookieDetails } from '@/main/module/managed/sync'

const paused = (url: string, method = 'GET', headers: Record<string, string> = {}) => ({
  requestId: 'r1',
  networkId: 'n1',
  request: { url, method, headers }
})

describe('托管浏览器模拟响应', () => {
  it('无通配符时按包含匹配，通配符与 CDP 规则一致', () => {
    expect(toPattern('/api/user')).toBe('*/api/user*')
    expect(toRegex(toPattern('/api/user')).test('https://a.test/api/user?id=1')).toBe(true)
    expect(toRegex('https://*.test/v?/x').test('https://a.test/v1/x')).toBe(true)
    expect(toRegex('https://*.test/v?/x').test('https://a.test/v12/x')).toBe(false)
    expect(toRegex(toPattern('a.b')).test('https://aXb/')).toBe(false)
  })
  it('返回 JSON 并带上跨域头，命中次数用完后自动移除', async () => {
    const onChange = vi.fn()
    const mocks = createMocks(onChange)
    const mock = mocks.add({ url: '/api/user', method: 'post', status: 500, json: { code: 1 }, times: 1 })
    expect(mocks.patterns()).toEqual([{ urlPattern: '*/api/user*', requestStage: 'Request' }])
    const send = vi.fn(async () => ({}))
    const hit = vi.fn()
    await mocks.handle(send, paused('https://a.test/api/user', 'GET'), hit)
    expect(send).toHaveBeenLastCalledWith('Fetch.continueRequest', { requestId: 'r1' })
    await mocks.handle(send, paused('https://a.test/api/user', 'POST', { Origin: 'https://b.test' }), hit)
    expect(hit).toHaveBeenCalledWith('n1', expect.objectContaining({ id: mock.id }))
    const [, fulfilled] = send.mock.lastCall as unknown as [
      string,
      { responseCode: number; body: string; responseHeaders: { name: string; value: string }[] }
    ]
    expect(fulfilled.responseCode).toBe(500)
    expect(Buffer.from(fulfilled.body, 'base64').toString()).toBe('{"code":1}')
    expect(fulfilled.responseHeaders).toContainEqual({
      name: 'access-control-allow-origin',
      value: 'https://b.test'
    })
    expect(mocks.list()).toHaveLength(0)
    expect(mocks.patterns()).toHaveLength(0)
    mocks.dispose()
  })
  it('应答跨域预检，网络失败按 CDP 错误名交付，拒绝矛盾参数', async () => {
    const mocks = createMocks(() => undefined)
    mocks.add({ url: '/api/pay', method: 'POST', failure: 'connectionReset' })
    const send = vi.fn(async () => ({}))
    await mocks.handle(
      send,
      paused('https://a.test/api/pay', 'OPTIONS', {
        origin: 'https://b.test',
        'access-control-request-method': 'POST'
      }),
      () => undefined
    )
    expect(send).toHaveBeenLastCalledWith(
      'Fetch.fulfillRequest',
      expect.objectContaining({ responseCode: 204 })
    )
    await mocks.handle(send, paused('https://a.test/api/pay', 'POST'), () => undefined)
    expect(send).toHaveBeenLastCalledWith('Fetch.failRequest', {
      requestId: 'r1',
      errorReason: 'ConnectionReset'
    })
    expect(() => mocks.add({ url: '/x', failure: 'failed', status: 500 })).toThrow()
    expect(() => mocks.add({ url: '/x', json: {}, body: 'a' })).toThrow()
    expect(mocks.remove()).toBe(1)
    mocks.dispose()
  })
})

describe('托管浏览器页面操作', () => {
  it('解析按键和组合键，组合键不输入字符', () => {
    expect(parseKey('Enter')).toMatchObject({
      key: 'Enter',
      windowsVirtualKeyCode: 13,
      text: '\r',
      modifiers: 0
    })
    expect(parseKey('Control+A')).toMatchObject({ key: 'A', code: 'KeyA', modifiers: 2 })
    expect(parseKey('Control+A').text).toBeUndefined()
    expect(parseKey('Shift+a')).toMatchObject({ text: 'a', modifiers: 8 })
    expect(() => parseKey('Hyper+A')).toThrow()
    expect(() => parseKey('NotAKey')).toThrow()
  })
  it('页面结构只列出有意义的节点，交互元素带 ref，文本完整保留', () => {
    const node = (
      nodeId: string,
      role: string,
      name = '',
      childIds: string[] = [],
      backend?: number
    ): AxNode => ({
      nodeId,
      role: { value: role },
      name: { value: name },
      childIds,
      backendDOMNodeId: backend
    })
    const nodes = [
      node('1', 'RootWebArea', '页面', ['2', '5']),
      node('2', 'generic', '', ['3', '4']),
      node('3', 'button', '开始填写', ['6'], 31),
      node('4', 'StaticText', 'token=abcdef123456'),
      node('5', 'textbox', '邮箱', [], 52),
      node('6', 'StaticText', '开始填写')
    ]
    const full = formatTree(nodes, { maxNodes: 50, interactiveOnly: false })
    expect(full.text).toContain('- button "开始填写" [ref=e31]')
    expect(full.text).toContain('- textbox "邮箱" [ref=e52]')
    expect(full.text).toContain('token=abcdef123456')
    expect(full.text.match(/开始填写/g)).toHaveLength(1)
    const compact = formatTree(nodes, { maxNodes: 1, interactiveOnly: true })
    expect(compact).toMatchObject({ nodes: 1, truncated: true })
  })
})

describe('内置与外置浏览器 Cookie 同步转换', () => {
  it('在 Electron Cookie 与 CDP Cookie 格式间完整保留 HttpOnly、Secure、SameSite 与域名属性', () => {
    const converted = fromElectronCookies([
      {
        name: 'sid',
        value: 'secret-123',
        domain: '.example.test',
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'no_restriction',
        expirationDate: 1900000000
      },
      {
        name: 'host_only',
        value: 'v1',
        domain: 'app.example.test',
        path: '/admin',
        secure: false,
        httpOnly: false,
        sameSite: 'lax'
      }
    ])
    expect(converted).toEqual([
      {
        name: 'sid',
        value: 'secret-123',
        domain: '.example.test',
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'None',
        expires: 1900000000
      },
      {
        name: 'host_only',
        value: 'v1',
        domain: 'app.example.test',
        path: '/admin',
        secure: false,
        httpOnly: false,
        sameSite: 'Lax',
        expires: undefined
      }
    ])

    const cdpParams = toCdpCookieParams(converted)
    expect(cdpParams[0]).toMatchObject({
      name: 'sid',
      domain: '.example.test',
      url: 'https://example.test/',
      httpOnly: true,
      secure: true,
      sameSite: 'None',
      expires: 1900000000
    })

    const electronBack = toElectronCookieDetails(converted[1])
    expect(electronBack).toMatchObject({
      url: 'http://app.example.test/admin',
      name: 'host_only',
      domain: undefined,
      sameSite: 'lax',
      expirationDate: undefined
    })
  })
})
