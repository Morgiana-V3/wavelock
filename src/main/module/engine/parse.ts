/** 保留编辑器的原始行号。解析只读当前文档，内嵌值不访问文件系统。 */
import { isIP } from 'node:net'
import { parseEndpoint } from '@/module/rule/address'
import type { NativeRow } from '@/module/rule/native'

const directive = /^([a-z][\w.-]*):\/\//i
const variable = /^%([\w-]+)(?:=|\.)(.*)$/
const urlPrefix = /^(?:(?:https?|wss?|tunnel):)?\/\//i
const isAddress = (term: string) => {
  if (!/^(?:\d|\[)/.test(term)) return false
  const entry = parseEndpoint(term)
  return !!entry && !!isIP(entry.hostname.replace(/^\[|\]$/g, ''))
}
// 裸 IP 是 host 映射，IP 后带路径则继承来源协议，按 URL 替换。
const isIpPath = (term: string) => {
  const slash = term.indexOf('/')
  return slash > 0 && isAddress(term.slice(0, slash))
}
const protocolOf = (term: string) => {
  if (variable.test(term)) return '%'
  if (term.startsWith('//') || isIpPath(term)) return 'inherit'
  const name = directive.exec(term)?.[1] ?? 'host'
  return name.replace(/^x(?=file$|rawfile$|tpl$|host$|(?:https?-)?proxy$|socks$)/, '')
}
const valueOf = (term: string) => (term.startsWith('//') ? term.slice(2) : term.replace(directive, ''))
const groupOf = (term: string) =>
  /^x?(?:socks|https?-proxy):\/\//.test(term)
    ? 'proxy'
    : urlPrefix.test(term) ||
        isIpPath(term) ||
        /^(?:x?(?:file|rawfile|tpl)|statusCode|redirect|locationHref):\/\//.test(term)
      ? 'rule'
      : protocolOf(term)

const readRow = (raw: string, start: number, end: number, enabled: boolean): NativeRow | undefined => {
  const words = raw.split(/\s+/)
  if (words.length < 2 || raw.startsWith('#') || raw.startsWith('@') || raw.startsWith('%')) return
  const filters: string[] = []
  const props: string[] = []
  const operators: string[] = []
  const patterns: string[] = []
  // 当 IP 后面是域名时可反向书写。两个 IP 或两个 URL 并排时，第一个仍是匹配条件。
  const reverse =
    isAddress(words[0]) && words.slice(1).some((term) => !directive.test(term) && !isAddress(term))
  for (const word of words) {
    if (/^(?:includeFilter|excludeFilter):\/\//.test(word)) filters.push(word)
    else if (word.startsWith('lineProps://')) props.push(word)
    else if (variable.test(word) || (directive.test(word) && !urlPrefix.test(word))) operators.push(word)
    else if (isAddress(word) && (patterns.length || reverse)) operators.push(word)
    else if ((urlPrefix.test(word) || isIpPath(word)) && patterns.length && !operators.length)
      operators.push(word)
    else patterns.push(word)
  }
  if (!patterns.length || !operators.length) return
  const protocols = [...new Set(operators.map(groupOf))]
  return { raw, start, end, enabled, patterns, operators, filters, props, protocols }
}

const invalidRule = (raw: string) => {
  if (/^(?:https?|wss?):\/\/(?:https?|wss?):\/\//i.test(raw)) return '匹配地址包含两个协议，只保留一个'
  const target = raw.split(/\s+/, 2)[1]
  if (!target) return '缺少目标或操作，请在匹配条件后用空格分隔'
  const port = /^(?:\[[\da-f:]+\]|[\w.-]+):(\d+)(?:\/|$)/i.exec(target)
  if (port && (!Number(port[1]) || Number(port[1]) > 65535)) return '目标端口应在 1 至 65535 之间'
  return '未识别匹配条件或操作，请检查目标地址或指令'
}

const parseDocument = (text: string, invalid?: (line: number, reason: string) => void) => {
  const rows: NativeRow[] = []
  const values = new Map<string, string>()
  const globals = new Map<string, string[]>()
  const positions = new Map<string, number>()
  const order = new Map<NativeRow, number>()
  const references: { raw: string; name: string; start: number; enabled: boolean }[] = []
  const lines = text.split(/\r?\n/)
  const strip = (line: string) => line.split('#', 1)[0].trim()
  const addGlobal = (line: string, enabled: boolean) => {
    const config = variable.exec(line)
    if (!config) return false
    if (enabled) {
      const list = globals.get(config[1]) ?? []
      list.push(config[2])
      globals.set(config[1], list)
    }
    return true
  }
  for (let i = 0; i < lines.length; i++) {
    const start = i + 1
    const enabled = !/^\s*#/.test(lines[i])
    const content = (line: string) => (enabled ? line : line.replace(/^\s*# ?/, ''))
    let raw = content(lines[i]).trim()
    const fence = /^(`{3,})\s*([^\s`]+)\s*$/.exec(raw)
    if (fence || raw === 'line`') {
      const close = fence?.[1] ?? '`'
      const block: string[] = []
      while (++i < lines.length && content(lines[i]).trim() !== close) block.push(content(lines[i]))
      if (i === lines.length) {
        if (enabled) invalid?.(start, '多行内容缺少结束标记 ' + close)
        break
      }
      if (fence) {
        if (enabled) {
          values.set(fence[2], block.join('\n'))
          positions.set(fence[2], start + 1)
        }
        continue
      }
      raw = block.map(strip).filter(Boolean).join(' ')
    } else raw = strip(raw)
    if (!raw) continue
    if (addGlobal(raw, enabled)) continue
    const name = /^@\{([^\s}]+)\}$/.exec(raw)?.[1]
    if (name) {
      references.push({ raw, name, start, enabled })
      continue
    }
    const row = readRow(raw, start, i + 1, enabled)
    if (row) rows.push(row)
    else if (enabled) invalid?.(start, invalidRule(raw))
  }
  let budget = 1024 * 1024
  for (const ref of references) {
    if (!ref.enabled) continue
    const value = values.get(ref.name)
    if (value === undefined || (budget -= value.length) < 0) {
      if (ref.enabled) invalid?.(ref.start, value === undefined ? '找不到引用的规则集' : '引用的规则集过大')
      continue
    }
    // 优先级取引用处的位置，列表编辑只改资源中的对应行。
    let lineNumber = positions.get(ref.name)!
    for (const item of value.split(/\r?\n/)) {
      const n = lineNumber++
      const enabled = !/^\s*#/.test(item)
      const line = strip(item.replace(/^\s*#\s?/, ''))
      if (!line || addGlobal(line, enabled)) continue
      const row = readRow(line, n, n, enabled)
      if (row) {
        rows.push(row)
        order.set(row, ref.start)
      } else if (enabled) invalid?.(n, '规则集内缺少匹配条件或操作')
    }
  }
  if (references.length) rows.sort((a, b) => (order.get(a) ?? a.start) - (order.get(b) ?? b.start))
  return { rows, values, globals }
}

export { parseDocument, protocolOf, valueOf, groupOf, isIpPath, variable }
