/** 在手机网页里执行代码前的处理。 */
import { expect, it } from 'vitest'
import { wrapObject } from '@/main/module/mobile/evaluate'

it('单独的对象按对象执行，代码块保持原样', () => {
  expect(wrapObject('{a: 1}')).toBe('({a: 1}\n)')
  expect(wrapObject('{ let a = 1; a }')).toBe('{ let a = 1; a }')
  expect(wrapObject('a')).toBe('a')
})
