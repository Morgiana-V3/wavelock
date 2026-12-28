/** 手动输入的网址补全协议。 */
import { expect, it } from 'vitest'
import { completeUrl } from '@/module/address'

it('域名补 https，本机和 IP 补 http，已有协议不变', () => {
  expect(completeUrl('example.com/a?b=1')).toBe('https://example.com/a?b=1')
  expect(completeUrl('example.com:8080/a')).toBe('https://example.com:8080/a')
  expect(completeUrl('localhost:5173')).toBe('http://localhost:5173')
  expect(completeUrl('192.168.1.8:3000/x')).toBe('http://192.168.1.8:3000/x')
  expect(completeUrl('http://example.com')).toBe('http://example.com')
})
