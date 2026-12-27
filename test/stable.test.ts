import { describe, expect, it } from 'vitest'
import type { Traffic } from '../src/type/traffic'
import { keepRows } from '../src/renderer/tool/stable'

const row = (id: string, status: number | null = null) =>
  ({ id, url: 'http://a.test/' + id, status, detail: { size: 1 } }) as unknown as Traffic

describe('请求列表沿用旧对象', () => {
  it('内容没变时返回原来的数组', () => {
    const previous = [row('1', 200), row('2', 200)]
    expect(keepRows(previous, [row('1', 200), row('2', 200)])).toBe(previous)
  })
  it('只替换变化的行，新增和删除正确生效', () => {
    const previous = [row('1', 200), row('2'), row('3', 200)]
    const next = keepRows(previous, [row('2', 404), row('3', 200), row('4')])
    expect(next.map((item) => [item.id, item.status])).toEqual([
      ['2', 404],
      ['3', 200],
      ['4', null]
    ])
    expect(next[0]).not.toBe(previous[1])
    expect(next[1]).toBe(previous[2])
  })
  it('字段增减也算变化', () => {
    const previous = [row('1', 200)]
    const changed = { ...row('1', 200), note: '模拟响应' } as Traffic
    expect(keepRows(previous, [changed])[0]).toBe(changed)
  })
})
