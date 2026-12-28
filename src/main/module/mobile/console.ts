/** 手机控制台里的对象：生成一行摘要，并在展开时逐层读取属性。显示方式与 Chrome 一致。 */
import type { ConsoleProp, ConsoleValue } from '@/module/debug'

type Preview = {
  description?: string
  subtype?: string
  overflow?: boolean
  properties?: { name: string; type?: string; subtype?: string; value?: string }[]
  entries?: { key?: Preview & { type?: string }; value: Preview & { type?: string } }[]
}
type RemoteObj = {
  type?: string
  subtype?: string
  className?: string
  value?: unknown
  description?: string
  unserializableValue?: string
  objectId?: string
  preview?: Preview
}
type Descriptor = {
  name: string
  value?: RemoteObj
  get?: RemoteObj
  isOwn?: boolean
  enumerable?: boolean
}
type Send = <T>(method: string, params: Record<string, unknown>) => Promise<T>

/** 一次最多列出的数组成员，更多时先分段 */
const chunk = 100

const quote = (text: string) => "'" + text.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"

const describeItem = (item: Preview & { type?: string; value?: string }): string => {
  const text = item.value ?? item.description ?? ''
  if (item.type === 'string') return quote(text)
  if (item.type === 'function') return 'ƒ'
  if (item.type === 'accessor') return '(...)'
  if (item.type === 'object' && text === 'Object') return '{…}'
  return text || String(item.type ?? '')
}

const describePreview = (preview: Preview, description: string) => {
  const isArray = preview.subtype === 'array' || preview.subtype === 'typedarray'
  const items = preview.entries
    ? preview.entries.map(({ key, value }) => (key ? describeItem(key) + ' => ' : '') + describeItem(value))
    : (preview.properties ?? []).map((item) =>
        isArray && /^\d+$/.test(item.name) ? describeItem(item) : item.name + ': ' + describeItem(item)
      )
  const body = items.join(', ') + (preview.overflow ? (items.length ? ', …' : '…') : '')
  if (isArray) {
    const size = /^Array\((\d+)\)$/.exec(description)?.[1]
    const name = size === undefined ? description + ' ' : Number(size) > 1 ? `(${size}) ` : ''
    return `${name}[${body}]`
  }
  return (description && description !== 'Object' ? description + ' ' : '') + `{${body}}`
}

const isPlain = (obj: RemoteObj) => ['error', 'node', 'date', 'regexp'].includes(obj.subtype ?? '')

const needsPreview = (obj: RemoteObj) =>
  obj.type === 'object' && Boolean(obj.objectId) && !obj.preview && !isPlain(obj)

/** 单个值的一行摘要。 */
const formatRemote = (obj: RemoteObj): string => {
  if (obj.value !== undefined) return typeof obj.value === 'string' ? obj.value : JSON.stringify(obj.value)
  if (obj.unserializableValue) return obj.unserializableValue
  // 报错保留完整堆栈，节点、日期和正则的描述已经足够清楚。
  if (obj.preview && !isPlain(obj)) return describePreview(obj.preview, obj.description ?? '')
  return obj.description ?? obj.type ?? 'undefined'
}

const toKind = (obj: RemoteObj): ConsoleValue['kind'] => {
  if (obj.subtype === 'null' || obj.type === 'undefined') return 'empty'
  if (obj.type === 'string') return 'string'
  if (obj.type === 'number' || obj.type === 'boolean' || obj.type === 'bigint') return 'number'
  if (obj.type === 'function') return 'function'
  return obj.type === 'symbol' ? 'string' : 'object'
}

const toValue = (obj: RemoteObj, session: number, isNested = false): ConsoleValue => {
  const kind = toKind(obj)
  const text = formatRemote(obj)
  const value: ConsoleValue = { kind, text }
  if (isNested && obj.type === 'string') value.text = quote(text)
  if (kind === 'function') {
    const source = text.startsWith('class') ? text : 'ƒ ' + text.replace(/^(async\s+)?function\s*/, '$1')
    value.text = isNested ? (source.split('\n')[0] ?? source) : source
  }
  // 对象编号只在当次接入中有效，带上接入序号，避免重新接入后读到别的对象。
  if (obj.objectId) value.id = session + ':' + obj.objectId
  const size = /\((\d+)\)$/.exec(obj.description ?? '')?.[1]
  if ((obj.subtype === 'array' || obj.subtype === 'typedarray') && Number(size) > chunk)
    value.range = { from: 0, to: Number(size) - 1, isPart: false }
  return value
}

/** 按 Chrome 的规则处理 %s、%d、%o 等占位符，%c 的样式随后面的文字保留。 */
const toParts = (args: RemoteObj[], session: number): ConsoleValue[] => {
  const [first, ...rest] = args
  if (
    first?.type !== 'string' ||
    typeof first.value !== 'string' ||
    !/%[sdifoOc%]/.test(first.value) ||
    !rest.length
  )
    return args.map((item) => toValue(item, session))
  const parts: ConsoleValue[] = []
  let text = ''
  let last = 0
  let style = ''
  const pushText = () => {
    if (text) parts.push({ kind: 'string', text, isJoined: true, ...(style && { style }) })
    text = ''
  }
  for (const match of first.value.matchAll(/%([sdifoOc%])/g)) {
    text += first.value.slice(last, match.index)
    last = match.index + match[0].length
    const code = match[1]
    if (code === '%') {
      text += '%'
      continue
    }
    const item = rest.shift()
    if (!item) text += match[0]
    else if (code === 'o' || code === 'O') {
      pushText()
      parts.push({ ...toValue(item, session), isJoined: true })
    } else if (code === 's') text += formatRemote(item)
    else if (code === 'c') {
      pushText()
      style = formatRemote(item).slice(0, 1000)
    } else {
      const value = Number(item.value ?? item.unserializableValue ?? NaN)
      text += String(code === 'f' ? value : Math.trunc(value))
    }
  }
  text += first.value.slice(last)
  pushText()
  return [...parts, ...rest.map((item) => toValue(item, session))]
}

const joinParts = (parts: ConsoleValue[]) =>
  parts.reduce(
    (text, part, index) =>
      text + (index && !(part.isJoined && parts[index - 1]?.isJoined) ? ' ' : '') + part.text,
    ''
  )

/** 大数组先分成每段不超过 100 项，段数过多时继续合并成更大的段。 */
const splitRange = (from: number, to: number) => {
  let step = chunk
  while ((to - from + 1) / step > chunk) step *= chunk
  const parts: { from: number; to: number }[] = []
  for (let at = from; at <= to; at += step) parts.push({ from: at, to: Math.min(to, at + step - 1) })
  return parts
}

/** 读取对象的下一层属性。取值函数不自动执行，由用户点击后再读。 */
const readProps = async (
  send: Send,
  session: number,
  input: { objectId: string; range?: { from: number; to: number; isPart: boolean } }
): Promise<ConsoleProp[]> => {
  const { objectId, range } = input
  const id = session + ':' + objectId
  const list = async (target: string, extra: Record<string, unknown> = {}) => {
    const reply = await send<{
      result?: Descriptor[]
      internalProperties?: { name: string; value?: RemoteObj }[]
      privateProperties?: Descriptor[]
      exceptionDetails?: unknown
    }>('Runtime.getProperties', { objectId: target, ownProperties: true, generatePreview: true, ...extra })
    return reply
  }
  const toProp = (item: Descriptor, owner = objectId): ConsoleProp => {
    const isDim = item.enumerable === false
    if (item.value) return { name: item.name, value: toValue(item.value, session, true), isDim }
    if (item.get?.objectId)
      return {
        name: item.name,
        value: { kind: 'empty', text: '(...)' },
        getter: { id: session + ':' + owner, getter: item.get.objectId },
        isDim
      }
    return { name: item.name, value: { kind: 'empty', text: 'undefined' }, isDim }
  }

  const buckets = range && range.to - range.from >= chunk ? splitRange(range.from, range.to) : []
  const segments = buckets.map((part): ConsoleProp => ({
    name: `[${part.from} … ${part.to}]`,
    value: { kind: 'object', text: '', id, range: { ...part, isPart: true } }
  }))
  if (range?.isPart) {
    if (segments.length) return segments
    const slice = await send<{ result: RemoteObj }>('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration:
        'function(from,to){const part={__proto__:null};for(let i=from;i<=to;i++)if(i in this)part[i]=this[i];return part}',
      arguments: [{ value: range.from }, { value: range.to }],
      objectGroup: 'console'
    })
    if (!slice.result.objectId) return []
    const reply = await list(slice.result.objectId)
    return (reply.result ?? []).map((item) => toProp(item))
  }

  // 浏览器内置对象（如 Event、节点）的内容多是原型上的取值函数，需要另读一次。
  const [own, inherited] = await Promise.all([
    list(objectId, segments.length ? { nonIndexedPropertiesOnly: true } : {}),
    list(objectId, { ownProperties: false, accessorPropertiesOnly: true }).catch(() => ({ result: [] }))
  ])
  const props = new Map<string, Descriptor>()
  for (const item of inherited.result ?? []) if (item.name !== '__proto__') props.set(item.name, item)
  for (const item of own.result ?? []) if (item.name !== '__proto__') props.set(item.name, item)
  const isIndex = (name: string) => /^\d+$/.test(name)
  const items = [...props.values()].sort((a, b) =>
    isIndex(a.name) && isIndex(b.name)
      ? Number(a.name) - Number(b.name)
      : Number(isIndex(b.name)) - Number(isIndex(a.name)) || a.name.localeCompare(b.name, 'en')
  )
  return [
    ...segments,
    ...items.map((item) => toProp(item)),
    ...(own.privateProperties ?? []).map((item) => toProp(item)),
    ...(own.internalProperties ?? []).map((item) => toProp({ ...item, enumerable: false }))
  ]
}

/** 补读对象摘要，读取失败时沿用原来的内容。 */
const readPreview = (send: Send, obj: RemoteObj): Promise<RemoteObj> =>
  send<{ result: RemoteObj }>('Runtime.callFunctionOn', {
    objectId: obj.objectId,
    functionDeclaration: 'function(){return this}',
    objectGroup: 'console',
    generatePreview: true
  }).then(
    (reply) => (reply.result.preview ? reply.result : obj),
    () => obj
  )

/** 执行取值函数并返回结果。 */
const readGetter = async (send: Send, session: number, objectId: string, getter: string) => {
  const reply = await send<{ result: RemoteObj; exceptionDetails?: { exception?: RemoteObj } }>(
    'Runtime.callFunctionOn',
    {
      objectId,
      functionDeclaration: 'function(getter){return Reflect.apply(getter,this,[])}',
      arguments: [{ objectId: getter }],
      objectGroup: 'console',
      generatePreview: true
    }
  )
  const failure = reply.exceptionDetails?.exception
  if (failure)
    return { kind: 'empty', text: '[' + formatRemote(failure).split('\n')[0] + ']' } as ConsoleValue
  return toValue(reply.result, session, true)
}

export type { RemoteObj }
export { joinParts, needsPreview, readGetter, readPreview, readProps, splitRange, toParts }
