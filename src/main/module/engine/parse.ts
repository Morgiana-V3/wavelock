/** 保留编辑器的原始行号。解析只读当前文档，内嵌值不访问文件系统。 */
import { isIP } from 'node:net'
import { parseEndpoint } from '@/module/rule/address'
import type { NativeRow } from '@/module/rule/native'

const directive = /^([a-z][\w.-]*):\/\//i
const urlPrefix = /^(?:https?|wss?|tunnel):\/\//i
const isAddress = (term: string) => {
  if (!/^(?:\d|\[)/.test(term)) return false
  const entry = parseEndpoint(term)
  return !!entry && !!isIP(entry.hostname.replace(/^\[|\]$/g, ''))
}
const protocolOf = (term: string) => directive.exec(term)?.[1] ?? 'host'
const valueOf = (term: string) => term.replace(directive, '')
const groupOf = (term: string) =>
  urlPrefix.test(term) || /^(?:file|statusCode|redirect):\/\//.test(term) ? 'rule' : protocolOf(term)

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
    else if (directive.test(word) && !urlPrefix.test(word)) operators.push(word)
    else if (isAddress(word) && (patterns.length || reverse)) operators.push(word)
    else if (urlPrefix.test(word) && patterns.length && !operators.length) operators.push(word)
    else patterns.push(word)
  }
  if (!patterns.length || !operators.length) return
  const protocols = [...new Set(operators.map(groupOf))]
  return { raw, start, end, enabled, patterns, operators, filters, props, protocols }
}

const parseDocument = (text: string, invalid?: (line: number) => void) => {
  const rows: NativeRow[] = []
  const values = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  const strip = (line: string) => line.split('#', 1)[0].trim()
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
        if (enabled) invalid?.(start)
        break
      }
      if (fence) {
        if (enabled) values.set(fence[2], block.join('\n'))
        continue
      }
      raw = block.map(strip).filter(Boolean).join(' ')
    } else raw = strip(raw)
    if (!raw) continue
    const row = readRow(raw, start, i + 1, enabled)
    if (row) rows.push(row)
    else if (enabled) invalid?.(start)
  }
  return { rows, values }
}

export { parseDocument, protocolOf, valueOf, groupOf }
