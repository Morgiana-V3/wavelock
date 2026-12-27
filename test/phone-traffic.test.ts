/** 手机页「网络」标签的请求去重，以及与用户操作的先后关系。 */
import { describe, expect, it } from 'vitest'
import { groupRows, pickPhoneRows } from '@/renderer/tool/phone-traffic'
import { createConditions, selectRequests } from '@/tool/traffic'
import type { Traffic } from '@/type/traffic'

const row = (id: string, startedAt: number, extra: Partial<Traffic> = {}): Traffic => ({
  id,
  source: 'proxy',
  isPhone: true,
  method: 'GET',
  url: 'http://a.test/' + id,
  resource: 'api',
  startedAt,
  status: 200,
  durationMs: 1,
  sizeBytes: 1,
  ...extra
})
const show = (items: ReturnType<typeof groupRows>) =>
  items.map((item) => (item.kind === 'row' ? item.row.id : item.action.label + item.count))

describe('手机请求', () => {
  it('不含电脑自己的请求，网络请求页的 USB 真机筛选也包含经过代理的流量', () => {
    const rows = [
      row('pc', 1, { isPhone: undefined }),
      row('usb', 2),
      row('page', 3, { source: 'usb', isPhone: undefined }),
      row('wifi', 4, { source: 'phone', isPhone: undefined })
    ]
    expect(pickPhoneRows(rows).map((item) => item.id)).toEqual(['usb', 'page', 'wifi'])
    const usb = selectRequests(rows, { ...createConditions(), source: 'usb' })
    expect(usb.map((item) => item.id)).toEqual(['page', 'usb'])
  })

  it('网页采集和代理都记录到的请求只显示一次，时间相差较远的仍保留', () => {
    const url = 'https://b.test/api'
    const rows = [
      row('tunnel', 100, { method: 'CONNECT', url: 'https://b.test/' }),
      row('page', 200, { source: 'usb', url }),
      row('proxied', 260, { url }),
      row('later', 90_000, { url }),
      row('other', 210, { method: 'CONNECT', url: 'https://c.test/' })
    ]
    expect(pickPhoneRows(rows).map((item) => item.id)).toEqual(['page', 'later', 'other'])
  })

  it('请求归到它之前最近的一次操作，没有引出请求的操作只保留最后一次', () => {
    const actions = [
      { id: 1, label: '点击', at: 100 },
      { id: 2, label: '滑动', at: 200 },
      { id: 3, label: '返回', at: 300 },
      { id: 4, label: '长按', at: 400 }
    ]
    const rows = [row('c', 310), row('a', 50), row('b', 100), row('d', 320)]
    expect(show(groupRows(rows, actions))).toEqual(['a', '点击1', 'b', '返回2', 'c', 'd', '长按0'])
    expect(show(groupRows(rows, []))).toEqual(['a', 'b', 'c', 'd'])
  })
})
