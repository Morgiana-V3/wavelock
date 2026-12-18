/** 规则表与转发器共享一次编译。包含不认识的指令或条件时整行保留、提示并跳过。 */
import type { NativeRow } from '@/module/rule/native'
import { parseEndpoint } from '@/module/rule/address'
import { limit } from '@/config/limit'
import { groupOf, parseDocument, protocolOf, valueOf } from './parse'
import { compileFilter, compilePattern, type Pattern, type Filter } from './pattern'

type Operation = { raw: string; name: string; type: string; value: string }
type Line = {
  row: NativeRow
  patterns: { raw: string; match: Pattern }[]
  include: Filter[]
  exclude: Filter[]
  operations: Operation[]
  props: Set<string>
}

const flags = new Set([
  'capture',
  'intercept',
  'https',
  'hide',
  'proxyHost',
  'proxyHostOnly',
  'proxyFirst',
  'auto2http'
])
const methods = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i
const fields = new Set([
  'reqHeaders',
  'resHeaders',
  'reqBody',
  'resBody',
  'reqType',
  'resType',
  'urlParams',
  'resMerge'
])
const isSupported = ({ type, value }: Operation) => {
  if (type === 'host') return !!parseEndpoint(value)
  if (type === 'proxy') return !!parseEndpoint(value)?.port
  if (type === 'statusCode' || type === 'replaceStatus') return /^[2-5]\d\d$/.test(value)
  if (type === 'method') return methods.test(value)
  if (type === 'reqDelay' || type === 'resDelay') return /^\d+$/.test(value) && Number(value) <= limit.delayMs
  if (type === 'enable' || type === 'disable') return value.split('|').every((flag) => flags.has(flag))
  if (type === 'ignore') return !!value
  if (type === 'file') return true
  if (type === 'redirect') return /^https?:\/\//i.test(value) && !!URL.parse(value)
  if (['http', 'https', 'ws', 'wss', 'tunnel'].includes(type)) {
    const url = URL.parse(type + '://' + value)
    return !!url && !!url.hostname && !url.username && !url.password && url.port !== '0'
  }
  return fields.has(type)
}

const compile = (text: string) => {
  const { rows, values } = parseDocument(text)
  const lines: Line[] = []
  for (const row of rows) {
    const line: Line = { row, patterns: [], include: [], exclude: [], operations: [], props: new Set() }
    const skipped: string[] = []
    for (const raw of row.patterns) {
      const match = compilePattern(raw)
      if (match) line.patterns.push({ raw, match })
      else
        skipped.push(
          /^(?:https?|wss?):\/\/(?:https?|wss?):\/\//i.test(raw) ? '匹配地址包含两个协议' : '匹配条件'
        )
    }
    for (const raw of row.filters) {
      const check = compileFilter(raw)
      if (check) (raw.startsWith('includeFilter://') ? line.include : line.exclude).push(check)
      else skipped.push(protocolOf(raw))
    }
    for (const raw of row.props) {
      for (const prop of valueOf(raw).split('|')) {
        if (['important', 'proxyHost', 'proxyHostOnly', 'proxyFirst'].includes(prop)) line.props.add(prop)
        else skipped.push('lineProps')
      }
    }
    for (const raw of row.operators) {
      const type = protocolOf(raw)
      const input = valueOf(raw)
      const key = /^\{(.+)\}$/.exec(input)?.[1]
      const literal = input.startsWith('(') && input.endsWith(')')
      const value = key ? values.get(key) : literal ? input.slice(1, -1) : input
      if (value === undefined || (type === 'file' && !key && !literal)) {
        skipped.push(type)
        continue
      }
      const op = { type, name: groupOf(raw), raw, value }
      if (isSupported(op)) line.operations.push(op)
      else skipped.push(type)
    }
    if (skipped.length) row.unsupported = [...new Set(skipped)]
    else if (row.enabled) lines.push(line)
  }
  lines.sort((a, b) => Number(b.props.has('important')) - Number(a.props.has('important')))
  return { rows, lines }
}

export type { Operation, Line }
export { compile }
