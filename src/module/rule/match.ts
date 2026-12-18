/** 提取 PAC、证书选择和示意 URL 所需的主机范围。未支持的语句不参与系统代理和证书选择。 */
import { demoSite, type Rule } from './dto'
import { parsePattern, type Pattern } from './address'
import { demoHost } from './document'

const getPatterns = (rule: Rule): Pattern[] => {
  if (rule.row?.unsupported?.length) return []
  const sources = rule.row?.patterns ?? [rule.site]
  const patterns: Pattern[] = []
  for (const raw of sources) {
    if (raw === demoSite || raw.startsWith('!')) continue
    const plain = raw.replace(/^[\^$]/, '').replace(/^ws(s?):\/\//, 'http$1://')
    const host = plain.match(/^(?:https?:\/\/)?[^/?#]+/i)?.[0]
    if (!host || host === '*' || host === demoHost) continue
    const base = host.replace(/^((?:https?:\/\/)?)\*\*\*\./, '$1')
    const entry = parsePattern(base)
    if (!entry || entry.hostname === demoHost) continue
    patterns.push(entry)
    if (base !== host || rule.includeChildren) patterns.push({ ...entry, wildcard: '**.' })
  }
  return patterns
}

const getPattern = (rule: Rule) => getPatterns(rule)[0]
const needsWindow = (rule: Rule) =>
  rule.action.kind === 'native' ||
  (rule.action.kind === 'host' && Boolean(rule.action.exclude || rule.action.localHttp)) ||
  rule.action.kind === 'forward' ||
  rule.action.kind === 'mock' ||
  rule.path !== '/*' ||
  rule.method !== '*'

export { getPatterns, getPattern, needsWindow }
