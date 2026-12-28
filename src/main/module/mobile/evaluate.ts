/** 手机控制台的输入部分：执行代码、自动补全、结果预览，以及 copy() 和 console.table 的取值。 */
import { Script } from 'node:vm'
import type { ConsoleTable } from '@/module/debug'
import { type RemoteObj } from './console'

type Send = <T>(method: string, params: Record<string, unknown>, timeout?: number) => Promise<T>
type Reply = { result?: RemoteObj; exceptionDetails?: { text?: string; exception?: RemoteObj } }

/** 等待网络请求等异步代码的时间 */
const runMs = 60_000

/** 与 Chrome 一样，单独输入 {a: 1} 时当成对象而不是代码块。这里只检查语法，不执行。 */
const wrapObject = (code: string) => {
  if (!/^\s*\{[\s\S]*\}\s*$/.test(code)) return code
  try {
    new Script('(' + code + '\n)')
    return '(' + code + '\n)'
  } catch {
    return code
  }
}

const runCode = (send: Send, code: string) =>
  send<Reply>(
    'Runtime.evaluate',
    {
      expression: wrapObject(code),
      // 支持直接写 await，以及重复声明 let 和 const。
      replMode: true,
      awaitPromise: true,
      // 提供 $$、$x、copy、$_ 等快捷命令。
      includeCommandLineAPI: true,
      generatePreview: true,
      objectGroup: 'console',
      userGesture: true
    },
    runMs
  )

/** copy() 的内容：文字原样，节点取 HTML，对象转成 JSON。 */
const readCopy = async (send: Send, obj: RemoteObj) => {
  if (!obj.objectId) return String(obj.value ?? obj.unserializableValue ?? obj.type ?? '')
  const reply = await send<{ result?: { value?: unknown } }>('Runtime.callFunctionOn', {
    objectId: obj.objectId,
    functionDeclaration: `function(){
      if (this instanceof Node) return this.outerHTML ?? this.textContent
      if (typeof this === 'function') return String(this)
      try { return JSON.stringify(this, null, 2) ?? String(this) } catch { return String(this) }
    }`,
    returnByValue: true,
    silent: true
  })
  return String(reply.result?.value ?? '')
}

const tableCode = `function(only){
  const cell = (value) => {
    const type = typeof value
    if (value === null || value === undefined) return { kind: 'empty', text: String(value) }
    if (type === 'string') return { kind: 'string', text: "'" + value.slice(0, 300) + "'" }
    if (type === 'number' || type === 'boolean' || type === 'bigint') return { kind: 'number', text: String(value) }
    if (type === 'function') return { kind: 'function', text: 'ƒ' }
    if (type === 'symbol') return { kind: 'string', text: String(value) }
    if (Array.isArray(value)) return { kind: 'object', text: 'Array(' + value.length + ')' }
    const name = Object.getPrototypeOf(value)?.constructor?.name
    return { kind: 'object', text: name && name !== 'Object' ? String(name) : '{…}' }
  }
  const read = (owner, key) => {
    const item = Object.getOwnPropertyDescriptor(owner, key)
    return item && !('value' in item) ? { kind: 'empty', text: '(...)' } : cell(item?.value)
  }
  const isMap = this instanceof Map
  const list = isMap || this instanceof Set
    ? [...this].slice(0, 200).map((item, index) => [String(index), isMap ? { key: item[0], value: item[1] } : item])
    : Object.keys(this).slice(0, 200).map((key) => [key, Object.getOwnPropertyDescriptor(this, key)?.value])
  const columns = only ? Array.from(only, String).slice(0, 20) : []
  const rows = []
  let hasValue = false
  for (const [index, row] of list) {
    if (row === null || typeof row !== 'object') {
      hasValue = true
      rows.push({ index, cells: {}, value: cell(row) })
      continue
    }
    const cells = {}
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) {
        if (only || columns.length >= 20) continue
        columns.push(key)
      }
      cells[key] = read(row, key)
    }
    rows.push({ index, cells })
  }
  return {
    columns: hasValue ? [...columns, '值'] : columns,
    rows: rows.map(({ index, cells, value }) => ({
      index,
      cells: [...columns.map((key) => Object.hasOwn(cells, key) ? cells[key] : null), ...(hasValue ? [value ?? null] : [])]
    }))
  }
}`

/** 读取 console.table 的行列，不执行取值函数。最多 200 行、20 列。 */
const readTable = async (send: Send, args: RemoteObj[]): Promise<ConsoleTable | undefined> => {
  const [data, only] = args
  if (!data?.objectId) return
  const reply = await send<{ result?: { value?: ConsoleTable }; exceptionDetails?: unknown }>(
    'Runtime.callFunctionOn',
    {
      objectId: data.objectId,
      functionDeclaration: tableCode,
      arguments: only?.subtype === 'array' && only.objectId ? [{ objectId: only.objectId }] : [],
      returnByValue: true,
      silent: true
    }
  ).catch(() => undefined)
  const table = reply?.exceptionDetails ? undefined : reply?.result?.value
  return table?.rows.length ? table : undefined
}

export { readCopy, readTable, runCode, wrapObject }
