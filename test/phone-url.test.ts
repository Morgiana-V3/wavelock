/** 手机地址栏下拉列表：长网址的省略和域名拆分。 */
import { describe, expect, it } from 'vitest'
import { shortenUrl, splitUrl } from '@/renderer/tool/phone-url'

describe('网址显示', () => {
  it('放得下时原样显示，放不下时省略中间并保留两端', () => {
    expect(shortenUrl('https://a.test/', 40)).toBe('https://a.test/')
    const url = 'https://a.test/path?token=' + 'x'.repeat(100) + '&lang=en'
    const short = shortenUrl(url, 60)
    expect(short).toHaveLength(60)
    expect(short.startsWith('https://a.test/path?')).toBe(true)
    expect(short.endsWith('&lang=en')).toBe(true)
  })

  it('拆出域名和端口，没有域名时整段突出', () => {
    expect(splitUrl('http://127.0.0.1:80/a?b')).toEqual({
      before: 'http://',
      host: '127.0.0.1:80',
      after: '/a?b'
    })
    expect(splitUrl('about:blank')).toEqual({ before: '', host: 'about:blank', after: '' })
  })
})
