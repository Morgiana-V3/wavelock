/** 规则表与转发器共享一次编译。未知操作独立跳过，无法判定作用范围时整行停用。 */
import type { NativeRow } from '@/module/rule/native'
import { isIP } from 'node:net'
import type { Plugin } from './plugin'
import { parseEndpoint } from '@/module/rule/address'

import { groupOf, parseDocument, protocolOf, valueOf, variable } from './parse'
import { compileFilter, compileHostFilter, compilePattern, type Pattern, type Filter } from './pattern'

type Operation = {
  raw: string
  name: string
  type: string
  value: string
  matchHost?: (hostname: string) => boolean
  group?: Line[]
  asset?: 'path' | 'value'
  textFile?: boolean
  hook?: { name: string; argument: string; globals: string[]; code: string; native?: Plugin }
}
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
  'auto2http',
  'forceReqWrite',
  'http2',
  'pauseSend',
  'pauseReceive',
  'ignoreSend',
  'ignoreReceive',
  'breakRequest',
  'breakResponse'
])
const methods = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i
const fields = new Set([
  'reqHeaders',
  'resHeaders',
  'reqBody',
  'resBody',
  'htmlBody',
  'jsBody',
  'cssBody',
  'attachment',
  'trailers',
  'reqType',
  'resType',
  'urlParams',
  'ua',
  'referer',
  'pathReplace',
  'resMerge',
  'reqMerge',
  'reqReplace',
  'resReplace',
  'reqCookies',
  'resCookies',
  'reqCors',
  'resCors',
  'reqPrepend',
  'reqAppend',
  'resPrepend',
  'resAppend',
  'htmlPrepend',
  'htmlAppend',
  'cssPrepend',
  'cssAppend',
  'jsPrepend',
  'jsAppend',
  'delete',
  'reqCharset',
  'resCharset',
  'reqScript',
  'resScript',
  'plugin'
])
const isSupported = ({ type, value }: Operation) => {
  if (type === 'forwardedFor') return !!isIP(value) || /^`?\$\{clientIp\}`?$/.test(value)
  if (type === 'auth') return !!value && !/[\0]/.test(value) && !/^\w+:\/\//.test(value)
  if (type === 'tlsOptions' || type === 'cipher') return !!value && !/^\w+:\/\//.test(value)
  if (type === 'locationHref') {
    const target = URL.parse(value.replace(/^(?:html|js|replace):/i, ''), 'https://local.test')
    return !!value && !!target && /^https?:$/.test(target.protocol) && !target.username && !target.password
  }
  if (type === 'style') return !!value
  if (type === 'log' || type === 'weinre') return /^[\w.\u4e00-\u9fff-]{1,80}$/.test(value)
  if (/^(?:req|res)Write(?:Raw)?$/.test(type)) return !!value && !/^\w+:\/\//.test(value)
  if (type === 'responseFor') return value.split(',').every((ip) => isIP(ip.trim()) !== 0)
  if (type === 'host') return !!parseEndpoint(value)
  if (type === 'pac')
    return (
      Buffer.byteLength(value) <= 512 * 1024 &&
      (/\bFindProxyForURL\b/.test(value) || /^(?!\w+:\/\/).+\.pac$/i.test(value))
    )
  if (type === 'reqSpeed' || type === 'resSpeed')
    return (
      /^(?:\d+|\d*\.\d+)$/.test(value) &&
      Number.isSafeInteger(Math.floor(Number(value) * 125)) &&
      Number(value) >= 0.008
    )
  if (['proxy', 'http-proxy', 'https-proxy', 'socks'].includes(type)) return !!parseEndpoint(value)
  if (type === 'statusCode' || type === 'replaceStatus') return /^[2-5]\d\d$/.test(value)
  if (type === 'method') return methods.test(value)
  if (type === 'cache') return /^(?:no|no-cache|no-store|reserve|-?\d{1,10})$/i.test(value)
  if (type === 'headerReplace') return /^(req|res)\.[\w-]+:.+=/i.test(value)
  if (type === 'reqDelay' || type === 'resDelay') return /^\d+$/.test(value) && Number(value) <= 2147483647
  if (type === 'enable' || type === 'disable') return value.split('|').every((flag) => flags.has(flag))
  if (type === 'ignore' || type === 'skip') return !!value
  if (type === 'redirect') return /^https?:\/\//i.test(value) && !!URL.parse(value)
  if (['http', 'https', 'ws', 'wss', 'tunnel', 'inherit'].includes(type)) {
    const url = URL.parse((type === 'inherit' ? 'https' : type) + '://' + value)
    return !!url && !!url.hostname && !url.username && !url.password && url.port !== '0'
  }
  return fields.has(type)
}

const isResponse = (raw: string) =>
  /^(?:(?:res\w+|cache|replaceStatus|html\w+|js\w+|css\w+|attachment|trailers|style|log|weinre):\/\/|headerReplace:\/\/res\.|delete:\/\/res(?:Headers|Body)\.)/.test(
    raw
  )

const compile = (
  text: string,
  shared?: Map<string, string>,
  inherited?: Map<string, string[]>,
  plugins?: Map<string, Plugin>
): { rows: NativeRow[]; lines: Line[]; issues: Record<number, string> } => {
  const issues: Record<number, string> = {}
  const { rows, values, globals } = parseDocument(text, (line, reason) => {
    issues[line] = reason
  })
  for (const [name, values] of inherited ?? []) globals.set(name, values.concat(globals.get(name) ?? []))
  const lines: Line[] = []
  let budget = 1024 * 1024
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
    const allowed: ((host: string) => boolean)[] = []
    const denied: ((host: string) => boolean)[] = []
    for (const raw of row.filters) {
      if (/^host[.=]/.test(valueOf(raw))) {
        const test = compileHostFilter(raw)
        if (!test || !row.protocols.includes('proxy')) skipped.push(protocolOf(raw))
        else (raw.startsWith('includeFilter://') ? allowed : denied).push(test)
        continue
      }
      const check = compileFilter(raw)
      if (
        check?.stage === 'response' &&
        row.operators.some((word) => !isResponse(word) && !word.startsWith('delete://'))
      )
        skipped.push(protocolOf(raw))
      else if (check) (raw.startsWith('includeFilter://') ? line.include : line.exclude).push(check)
      else skipped.push(protocolOf(raw))
    }
    for (const raw of row.props) {
      for (const prop of valueOf(raw).split('|')) {
        if (['important', 'proxyHost', 'proxyHostOnly', 'proxyFirst'].includes(prop)) line.props.add(prop)
        else skipped.push('lineProps')
      }
    }
    const validScope = !skipped.length && line.patterns.length > 0
    for (const raw of row.operators) {
      const alias = /^(?:plugin|whistle)\.([\w-]+):\/\/(.*)$/.exec(raw)
      const type = alias ? 'plugin' : protocolOf(raw)
      const config = variable.exec(raw)
      if (config) {
        line.operations.push({ type: '%', name: '%', raw, value: config[2] })
        continue
      }
      const input = alias
        ? alias[1] + '(' + alias[2] + ')'
        : type === 'locationHref'
          ? valueOf(raw).replace(/^`(.+)`$/, '$1')
          : valueOf(raw)
      if (type === 'pipe' || type === 'sniCallback' || (type === 'plugin' && !input.startsWith('('))) {
        const ref = /^(?:\{([^}]+)\}|([\w.-]+))(?:\((.*)\))?$/.exec(input)
        const name = ref?.[1] ?? ref?.[2] ?? ''
        const code = values.get(name) ?? shared?.get(name)
        const native = !ref?.[1] ? plugins?.get(name) : undefined
        if (
          native &&
          !(type === 'pipe'
            ? [...native.hooks].some((key) => /Read$|Write$/.test(key))
            : type === 'sniCallback'
              ? native.hooks.has('sni')
              : native.hooks.has('reqRules') || native.hooks.has('resRules'))
        ) {
          skipped.push(type)
          continue
        }
        if (native || code || (type === 'sniCallback' && name === 'default')) {
          const hook = {
            name,
            native,
            argument: ref?.[3] ?? '',
            globals: globals.get(name) ?? [],
            code: code ?? 'return null'
          }
          line.operations.push({ type, name: type, raw, value: code ?? '', hook })
        } else skipped.push(type)
        continue
      }
      const key = /^\{(.+)\}$/.exec(input)?.[1]
      const literal = input.startsWith('(') && input.endsWith(')')
      const value = key
        ? (values.get(key) ?? shared?.get(key))
        : literal
          ? input.slice(1, -1)
          : !input && (type === 'log' || type === 'weinre')
            ? 'default'
            : input
      if (value === undefined) {
        skipped.push(type)
        continue
      }
      const op: Operation = { type, name: groupOf(raw), raw, value }
      if (op.name === 'proxy' && (allowed.length || denied.length))
        op.matchHost = (host) =>
          (!allowed.length || allowed.some((test) => test(host))) && !denied.some((test) => test(host))
      if (['file', 'tpl', 'rawfile'].includes(type)) {
        if (key || literal) line.operations.push({ ...op, asset: 'value' })
        else if (value && !/^\w+:\/\//.test(value)) line.operations.push({ ...op, asset: 'path' })
        else skipped.push(type)
      } else if (type === 'reqRules' || type === 'resRules') {
        // 只编译一层，避免资源互相引用；响应阶段不再接受改路由或上传内容的指令。
        if (shared || (!key && !literal) || value.length > budget) {
          skipped.push(type)
          continue
        }
        budget -= value.length
        const nested = compile(value, values, globals, plugins)
        const group = nested.lines
          .map((item) => ({
            ...item,
            operations: item.operations.filter((child) => type === 'reqRules' || isResponse(child.raw))
          }))
          .filter((item) => item.operations.length)
        if (group.length) line.operations.push({ ...op, group })
        if (!group.length || nested.rows.some((child) => child.unsupported?.length)) skipped.push(type)
      } else if (
        !key &&
        !literal &&
        (['htmlBody', 'jsBody', 'cssBody'].includes(type) ||
          (type === 'trailers' && /^(?:\.{0,2}[/\\]|\w+:|[\w.-]+\.(?:txt|json)$)/i.test(value)))
      ) {
        if (!value || /^\w+:\/\//.test(value)) skipped.push(type)
        else line.operations.push({ ...op, textFile: true })
      } else if (isSupported(op)) line.operations.push(op)
      else skipped.push(type)
    }
    if (skipped.length) row.unsupported = [...new Set(skipped)]
    if (!validScope || !line.operations.length) row.inactive = true
    else if (row.enabled) lines.push(line)
  }
  lines.sort((a, b) => Number(b.props.has('important')) - Number(a.props.has('important')))
  return { rows, lines, issues }
}

export type { Operation, Line }
export { compile }
