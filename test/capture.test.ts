/** 内存记录的生命周期、完整内容保留及界面检索。 */
import { describe, expect, it, vi } from 'vitest'
import { createCapture, getPreview } from '@/main/module/capture'
import { createConditions, selectRequests } from '@/renderer/tool/traffic'
import { getKey } from '@/module/response'
import { limit } from '@/config/limit'

const input = {
  url: new URL('http://localhost:3000/orders?key=private&status=2&status=3#frag'),
  source: 'desktop',
  method: 'POST',
  type: 'Fetch',
  headers: {
    Cookie: 'private',
    Authorization: 'private',
    'Content-Type': 'application/json',
    'X-Other': 'private'
  },
  body: '{"nested":[{"accessToken":"private","password":"private","phone":123}],"title":"display"}'
} as const

describe('捕获范围', () => {
  it('保留完整查询、认证头、嵌套字段和普通状态码', () => {
    const capture = createCapture(vi.fn())
    const id = capture.start(input)
    capture.finish(id, {
      status: 200,
      type: 'application/json',
      headers: { 'Set-Cookie': 'private' },
      body: '{"code":200,"secret":"private"}'
    })
    const detail = capture.getDetail(id)!
    const url = capture.getRequests()[0].url
    expect(url).toContain('key=private')
    expect(url).toContain('#frag')
    expect(new URL(url).searchParams.getAll('status')).toEqual(['2', '3'])
    expect(JSON.stringify(detail)).toContain('private')
    expect(JSON.parse(detail.requestBody).nested[0].accessToken).toBe('private')
    expect(JSON.parse(detail.responseBody).code).toBe(200)
    expect(detail.responseHeaders['set-cookie']).toBe('private')
  })
  it('HTTPS 筛选仅显示本次明细，普通路径可以创建字段修改', () => {
    const capture = createCapture(vi.fn())
    const urls = [
      'https://app.test/private/13800000000',
      'https://app.test/normal?token=private',
      'http://app.test/item',
      'https://app.test/'
    ]
    for (const [index, source] of urls.entries()) {
      capture.start({
        ...input,
        source: 'proxy',
        method: index === 3 ? 'CONNECT' : 'GET',
        url: new URL(source)
      })
    }
    const rows = capture.getRequests()
    expect(getKey(rows[0])).toBe('GET https://app.test/private/13800000000')
    expect(getKey(rows[1])).toBe('GET https://app.test/normal')
    expect(getKey(rows[3])).toBe('')
    const filter = { ...createConditions(), source: 'https' as const }
    expect(selectRequests(rows, filter)).toHaveLength(2)
    expect(selectRequests(rows, filter, rows.at(-1)!.startedAt + 1)).toEqual([])
  })
  it('清空后迟到的响应不重建记录，暂停前的请求可以完成', () => {
    const capture = createCapture(vi.fn())
    const first = capture.start(input)
    capture.toggle()
    expect(capture.start(input)).toBe('')
    capture.finish(first, { status: 204 })
    expect(capture.getRequests()[0].status).toBe(204)
    capture.toggle()
    const second = capture.start(input)
    capture.clear()
    capture.finish(second, { status: 200 })
    expect(capture.getRequests()).toHaveLength(0)
    expect(capture.getDetail(second)).toBeUndefined()
  })
  it('超过记录上限淘汰旧详情，筛选不修改原始列表', () => {
    const capture = createCapture(vi.fn())
    const oldest = capture.start(input)
    for (let index = 0; index < limit.requests; index++) {
      const id = capture.start({ ...input, source: index === 0 ? 'phone' : 'desktop' })
      capture.finish(id, { status: 503 })
    }
    const rows = capture.getRequests()
    expect(rows).toHaveLength(limit.requests)
    expect(capture.getDetail(oldest)).toBeUndefined()
    expect(
      selectRequests(rows, {
        ...createConditions(),
        term: '503',
        category: 'api',
        source: 'phone',
        hasError: true
      })
    ).toHaveLength(1)
    expect(rows[0].source).toBe('phone')
  })
  it('正文预览保留原文，超长和缺失内容返回说明', () => {
    const plain = '{"token":"private","test":"ok"}'
    expect(getPreview(plain, 'application/json')).toBe(plain)
    expect(getPreview('a'.repeat(limit.previewBytes + 1), 'text/plain')).toContain('上限')
    expect(getPreview({ reason: 'large' }, 'application/json')).toBe('正文超过预览上限')
    expect(getPreview({ reason: 'unavailable' }, 'application/json')).toBe('浏览器未保留正文')
  })
  it('JSON 预览保持原文内容且完整可解析', () => {
    const data = Array.from({ length: 3100 }, () => ({ n: 1 }))
    const text = JSON.stringify(data)
    const preview = getPreview(text, 'application/json')
    expect(preview).toBe(text)
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(limit.previewBytes)
    expect(JSON.parse(preview)).toHaveLength(data.length)
  })
})
