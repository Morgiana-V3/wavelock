/** 手机网页模拟：按手机隔离、延迟真实接口、整页断网、切换会话和延迟中的清理。不需要连接设备。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPhoneMocks } from '@/main/module/mobile/mock'

const paused = (url: string, method = 'GET', headers: Record<string, string> = {}) => ({
  requestId: 'r1',
  networkId: 'n1',
  request: { url, method, headers }
})
const connect = (mocks: ReturnType<typeof createPhoneMocks>, serial = 'P1') => {
  const send = vi.fn(async (_method: string, _params: Record<string, unknown>): Promise<unknown> => ({}))
  const note = vi.fn()
  const session = mocks.open({ serial, send, note })
  const methods = () => send.mock.calls.map(([method]) => method)
  return { ...session, send, note, methods }
}

describe('手机网页模拟', () => {
  let mocks = createPhoneMocks()
  afterEach(() => {
    mocks.dispose()
    mocks = createPhoneMocks()
  })

  it('返回模拟内容并标注请求，次数用完后关闭拦截', async () => {
    const page = connect(mocks)
    await mocks.add('P1', { url: '/api/user', status: 500, json: { code: 1 }, times: 1, label: '挂了' })
    expect(page.send).toHaveBeenCalledWith('Fetch.enable', {
      patterns: [{ urlPattern: '*/api/user*', requestStage: 'Request' }]
    })
    await page.handle(paused('http://localhost/api/user'))
    expect(page.send).toHaveBeenCalledWith(
      'Fetch.fulfillRequest',
      expect.objectContaining({ responseCode: 500 })
    )
    expect(page.note).toHaveBeenCalledWith('n1', expect.stringMatching(/^手机模拟响应：挂了（/))
    expect(page.methods().at(-1)).toBe('Fetch.disable')
    expect(mocks.list()).toEqual([])
  })

  it('只设置延迟时等待后请求真实接口，跨域预检也由真实接口应答', async () => {
    const page = connect(mocks)
    await mocks.add('P1', { url: '/api', delayMs: 60 })
    await page.handle(paused('http://localhost/api', 'OPTIONS', { 'Access-Control-Request-Method': 'POST' }))
    expect(page.methods()).toEqual(['Fetch.enable', 'Fetch.continueRequest'])
    const started = Date.now()
    await page.handle(paused('http://localhost/api'))
    expect(Date.now() - started).toBeGreaterThan(50)
    expect(page.send).toHaveBeenLastCalledWith('Fetch.continueRequest', { requestId: 'r1' })
    expect(page.note).toHaveBeenCalledWith('n1', expect.stringContaining('手机延迟 60 ms'))
  })

  it('延迟交付期间移除模拟，等交付完成后才关闭拦截', async () => {
    const page = connect(mocks)
    await mocks.add('P1', { url: '/api', status: 503, delayMs: 60 })
    const reply = page.handle(paused('http://localhost/api'))
    expect(mocks.remove()).toBe(1)
    expect(page.methods()).toEqual(['Fetch.enable'])
    await reply
    expect(page.methods()).toEqual(['Fetch.enable', 'Fetch.fulfillRequest', 'Fetch.disable'])
  })

  it('全部地址断网时同步在线状态，单个接口断网不影响', async () => {
    const page = connect(mocks)
    await mocks.add('P1', { url: '/api', failure: 'internetDisconnected' })
    expect(page.methods()).not.toContain('Network.emulateNetworkConditions')
    const { id } = await mocks.add('P1', { url: '*', failure: 'internetDisconnected' })
    const states = () =>
      page.send.mock.calls
        .filter(([method]) => method === 'Network.emulateNetworkConditions')
        .map(([, params]) => params.offline)
    expect(states()).toEqual([true])
    mocks.remove(id)
    expect(states()).toEqual([true, false])
  })

  it('重新接入后继续生效，其他手机不受影响，旧会话的延迟响应不会发给新会话', async () => {
    const first = connect(mocks)
    await mocks.add('P1', { url: '/api', status: 500, delayMs: 60 })
    const late = first.handle(paused('http://localhost/api'))
    mocks.close()
    const other = connect(mocks, 'P2')
    await other.start()
    await other.handle(paused('http://localhost/api'))
    expect(other.methods()).toEqual(['Fetch.continueRequest'])
    const second = connect(mocks)
    await second.start()
    expect(second.methods()).toEqual(['Fetch.enable'])
    await late
    expect(first.methods()).toContain('Fetch.fulfillRequest')
    expect(second.methods()).toEqual(['Fetch.enable'])
    expect(mocks.remove(undefined, 'P2')).toBe(0)
    expect(mocks.remove(undefined, 'P1')).toBe(1)
  })

  it('开启拦截失败时不保留模拟，交付失败时放行请求', async () => {
    const page = connect(mocks)
    page.send.mockRejectedValueOnce(new Error('unsupported'))
    await expect(mocks.add('P1', { url: '/api', status: 500 })).rejects.toMatchObject({ code: 'MOCK_FAILED' })
    expect(mocks.list()).toEqual([])
    await mocks.add('P1', { url: '/api', status: 500 })
    page.send.mockRejectedValueOnce(new Error('invalid'))
    await page.handle(paused('http://localhost/api'))
    expect(page.methods().at(-1)).toBe('Fetch.continueRequest')
  })
})
