/** 右键菜单只改变视图，不改动代理配置、原始顺序或脱敏内容。 */
import { jsonField } from '@/renderer/tool/json-field'
import { describe, expect, it, vi } from 'vitest'
import { menuPosition, items } from '@/renderer/tool/menu'
import { sortRows, byHost, curlFor, fieldText } from '@/renderer/tool/request-table'
import type { Traffic } from '@/type/traffic'

vi.mock('@/renderer/tool/copy', () => ({ copy: vi.fn() }))

const row: Traffic = {
  id: 'a',
  source: 'proxy',
  method: 'GET',
  url: "https://dev.test/path/a'b?lang=zh-CN",
  status: 200,
  resource: 'api',
  durationMs: 8,
  sizeBytes: 900,
  startedAt: 10
}

describe('菜单与视口', () => {
  it('右下角保持边距，子菜单向左展开', () => {
    const viewport = { width: 800, height: 540 }
    expect(menuPosition(775, 500, 202, 275, viewport)).toEqual({ left: 592, top: 259 })
    expect(menuPosition(795, 424, 214, 156, viewport, 592)).toEqual({ left: 381, top: 378 })
    expect(menuPosition(-1, -1, 218, 160, viewport)).toEqual({ left: 6, top: 6 })
  })
  it('忽略不适用项，保留禁用项', () => {
    expect(items(false, null, undefined, { label: '撤销', disabled: true })).toEqual([
      { label: '撤销', disabled: true }
    ])
  })
})
describe('请求表格', () => {
  it('精确匹配域名，忽略端口，不把路径和子域名当成命中', () => {
    const domain = { hostname: 'dev.test', exclude: false }
    expect(byHost({ ...row, url: 'http://DEV.test:8000/x' }, domain)).toBe(true)
    expect(byHost({ ...row, url: 'https://cdn.dev.test/dev.test' }, domain)).toBe(false)
    expect(byHost(row, { ...domain, exclude: true })).toBe(false)
  })
  it('按数值稳定排序，未完成的请求靠后，原先顺序不变', () => {
    const list = [
      { ...row, id: 'loading', status: null, durationMs: 0 },
      { ...row, id: 'slow', durationMs: 123 },
      row,
      { ...row, id: 'tie' }
    ]
    expect(sortRows(list, { key: 'durationMs', direction: 1 }).map((item) => item.id)).toEqual([
      'a',
      'tie',
      'slow',
      'loading'
    ])
    expect(sortRows(list, { key: 'durationMs', direction: -1 }).map((item) => item.id)).toEqual([
      'slow',
      'a',
      'tie',
      'loading'
    ])
    expect(sortRows(list)).toBe(list)
    expect(list[0].id).toBe('loading')
  })
  it('保留重复参数与空值，标头按行输出', () => {
    const fields: [string, string][] = [
      ['tag', '汉 字'],
      ['tag', 'a&b'],
      ['empty', '']
    ]
    expect(fieldText(fields, true)).toBe('tag=%E6%B1%89+%E5%AD%97&tag=a%26b&empty=')
    expect(fieldText(fields)).toBe('tag: 汉 字\r\ntag: a&b\r\nempty: ')
  })
  it('cURL 仅支持无登录信息的 HTTP 读取请求，路径单引号转义', () => {
    expect(curlFor(row)).toBe("curl.exe --globoff --url 'https://dev.test/path/a''b?lang=zh-CN'")
    expect(curlFor({ ...row, method: 'HEAD' })).toContain('--head')
    expect(curlFor({ ...row, method: 'POST' })).toBeUndefined()
    expect(curlFor({ ...row, url: 'https://account:password@dev.test' })).toBeUndefined()
    expect(curlFor({ ...row, url: 'file:///C:/demo.txt' })).toBeUndefined()
  })
})
describe('JSON 右键复制', () => {
  it('按点击位置读取重复字段和嵌套对象，不舍入整数', () => {
    const data = '{"a":1,"a":9007199254740993123,"key":{"name":["}\\\"{",null]}}'
    const repeated = jsonField(data, data.lastIndexOf('"a"'))
    expect(repeated?.name).toBe('a')
    expect(repeated?.read()).toBe('9007199254740993123')
    expect(jsonField(data, data.indexOf('"key"'))?.read()).toBe('{"name":["}\\\"{",null]}')
  })
  it('仅解码字符串，不对科学计数法、短横线或空值做转换', () => {
    const data = '["a\\nb",1.20e-30,null]'
    expect(jsonField(data, 1)?.read()).toBe('a\nb')
    expect(jsonField(data, data.indexOf('1.2'))?.read()).toBe('1.20e-30')
    expect(jsonField(data, data.indexOf('null'))?.read()).toBe('null')
    expect(jsonField(data, -1)).toBeUndefined()
  })
})
