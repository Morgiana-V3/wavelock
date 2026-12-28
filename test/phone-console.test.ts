/** 手机控制台的对象摘要、格式化占位符和逐层展开。 */
import { describe, expect, it, vi } from 'vitest'
import { joinParts, readGetter, readProps, splitRange, toParts } from '@/main/module/mobile/console'

const text = (value: string) => ({ type: 'string', value })
const user = {
  type: 'object',
  className: 'Object',
  description: 'Object',
  objectId: '1.2.3',
  preview: {
    description: 'Object',
    overflow: true,
    properties: [
      { name: 'name', type: 'string', value: "it's" },
      { name: 'tags', type: 'object', subtype: 'array', value: 'Array(2)' },
      { name: 'info', type: 'object', value: 'Object' }
    ]
  }
}

describe('日志摘要', () => {
  it('网页自己拼好的文字不是对象，对象才带可展开的编号', () => {
    expect(toParts([text('error:[object Event]')], 1)).toEqual([
      { kind: 'string', text: 'error:[object Event]' }
    ])
    const parts = toParts([text('用户'), user], 4)
    expect(joinParts(parts)).toBe("用户 {name: 'it\\'s', tags: Array(2), info: {…}, …}")
    expect(parts[1]).toMatchObject({ kind: 'object', id: '4:1.2.3' })
  })

  it('类名、数组、Map、函数和报错按 Chrome 的写法显示', () => {
    const show = (item: Parameters<typeof toParts>[0][number]) => joinParts(toParts([item], 1))
    expect(
      show({
        type: 'object',
        description: 'Event',
        preview: { description: 'Event', properties: [{ name: 'isTrusted', type: 'boolean', value: 'true' }] }
      })
    ).toBe('Event {isTrusted: true}')
    expect(
      show({
        type: 'object',
        subtype: 'array',
        description: 'Array(2)',
        preview: {
          subtype: 'array',
          properties: [
            { name: '0', type: 'number', value: '1' },
            { name: '1', type: 'string', value: 'a' }
          ]
        }
      })
    ).toBe("(2) [1, 'a']")
    expect(
      show({
        type: 'object',
        subtype: 'map',
        description: 'Map(1)',
        preview: {
          subtype: 'map',
          entries: [
            { key: { type: 'string', description: 'k' }, value: { type: 'object', description: 'Object' } }
          ]
        }
      })
    ).toBe("Map(1) {'k' => {…}}")
    expect(show({ type: 'function', description: 'function go(a) {}' })).toBe('ƒ go(a) {}')
    expect(show({ type: 'object', subtype: 'null', value: null })).toBe('null')
    expect(show({ type: 'undefined' })).toBe('undefined')
    expect(
      show({
        type: 'object',
        subtype: 'error',
        description: 'Error: x\n  at a.js',
        preview: { properties: [] }
      })
    ).toBe('Error: x\n  at a.js')
  })

  it('处理占位符，样式随文字保留，多余参数接在后面', () => {
    const parts = toParts(
      [
        text('%c[%s]%c 第%d次 %o完 100%%'),
        text('color:red'),
        text('接口'),
        text(''),
        { type: 'number', value: 3.7 },
        user,
        text('尾')
      ],
      1
    )
    expect(joinParts(parts)).toBe("[接口] 第3次 {name: 'it\\'s', tags: Array(2), info: {…}, …}完 100% 尾")
    expect(parts.filter((part) => part.id)).toHaveLength(1)
    expect(joinParts(toParts([text('进度 100%'), text('b')], 1))).toBe('进度 100% b')
    expect(joinParts(toParts([text('缺参 %s %s'), text('a')], 1))).toBe('缺参 a %s')
  })
})

describe('展开对象', () => {
  it('合并自有属性和原型取值函数，取值函数点击后才执行', async () => {
    const send = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'Runtime.callFunctionOn') return { result: { type: 'string', value: '结果' } }
      return params.accessorPropertiesOnly
        ? { result: [{ name: 'lazy', get: { objectId: 'g1' }, enumerable: true }, { name: '__proto__' }] }
        : {
            result: [
              { name: 'b', value: text('2'), enumerable: true },
              { name: 'a', value: { type: 'number', value: 1 }, enumerable: false }
            ],
            internalProperties: [
              { name: '[[Prototype]]', value: { type: 'object', description: 'Object', objectId: 'p' } }
            ]
          }
    })
    const props = await readProps(send as never, 2, { objectId: 'o' })
    expect(props).toEqual([
      { name: 'a', value: { kind: 'number', text: '1' }, isDim: true },
      { name: 'b', value: { kind: 'string', text: "'2'" }, isDim: false },
      {
        name: 'lazy',
        value: { kind: 'empty', text: '(...)' },
        getter: { id: '2:o', getter: 'g1' },
        isDim: false
      },
      { name: '[[Prototype]]', value: { kind: 'object', text: 'Object', id: '2:p' }, isDim: true }
    ])
    expect(send.mock.calls.every(([method]) => method === 'Runtime.getProperties')).toBe(true)
    expect(await readGetter(send as never, 2, 'o', 'g1')).toEqual({ kind: 'string', text: "'结果'" })
  })

  it('大数组分段，超大数组再合并成更大的段', async () => {
    expect(splitRange(0, 249)).toEqual([
      { from: 0, to: 99 },
      { from: 100, to: 199 },
      { from: 200, to: 249 }
    ])
    expect(splitRange(0, 999_999)).toHaveLength(100)
    const [value] = toParts(
      [{ type: 'object', subtype: 'array', description: 'Array(250)', objectId: 'x' }],
      1
    )
    expect(value?.range).toEqual({ from: 0, to: 249, isPart: false })
    const send = vi.fn(async (method: string, _params: Record<string, unknown>) =>
      method === 'Runtime.callFunctionOn'
        ? { result: { type: 'object', objectId: 's' } }
        : { result: [{ name: 'length', value: { type: 'number', value: 250 }, enumerable: false }] }
    )
    const props = await readProps(send as never, 1, { objectId: 'x', range: value?.range })
    expect(props.map((item) => item.name)).toEqual(['[0 … 99]', '[100 … 199]', '[200 … 249]', 'length'])
    expect(send.mock.calls[0]?.[1]).toMatchObject({ nonIndexedPropertiesOnly: true })
    await readProps(send as never, 1, { objectId: 'x', range: props[2]?.value.range })
    expect(send.mock.calls.find(([method]) => method === 'Runtime.callFunctionOn')?.[1]).toMatchObject({
      arguments: [{ value: 200 }, { value: 249 }]
    })
  })
})
