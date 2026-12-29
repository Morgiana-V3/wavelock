/** 为网页添加 log:// 规则。网页日志由代理读取，不需要 App 开放调试。 */
import type { Rule } from './dto'
import { parsePattern } from './address'
import { getPatterns } from './match'

const operator = 'log://phone'
type LogSite = { site: string; isLogged: boolean }

/** 可以直接写进规则的具体站点，不接受通配符、路径和 IP 地址。 */
const getLogSite = (text: string) => {
  const pattern = parsePattern(text.trim().split(/[?#]/, 1)[0]!)
  if (!pattern || pattern.wildcard || !/[a-z]/i.test(pattern.hostname) || pattern.hostname.startsWith('['))
    return
  return pattern.site
}

const hasLog = (rule: Rule) => /(?:^|\s)log:\/\/\S/.test(rule.row?.raw ?? '')

/** 已启用规则里的具体站点，并标明是否已经写了 log://。 */
const getLogSites = (rules: Rule[]): LogSite[] => {
  const sites = new Map<string, boolean>()
  for (const rule of rules) {
    if (!rule.isEnabled || rule.action.kind === 'skip') continue
    for (const { wildcard, site: text } of getPatterns(rule)) {
      const site = wildcard ? undefined : getLogSite(text)
      if (site) sites.set(site, sites.get(site) || hasLog(rule))
    }
  }
  return Array.from(sites, ([site, isLogged]) => ({ site, isLogged }))
}

/** 单独写一行，放在该站点最后一条已启用规则的下面。原有规则的过滤条件和注释都不受影响。 */
const addLogRules = (text: string, rules: Rule[], sites: string[]) => {
  const logged = new Set(getLogSites(rules).flatMap((item) => (item.isLogged ? item.site : [])))
  const lines = text ? text.split('\n') : []
  const inserts = [...new Set(sites)]
    .filter((site) => !logged.has(site))
    .map((site) => ({
      line: Math.max(
        0,
        ...rules
          .filter((rule) => rule.isEnabled && getPatterns(rule).some((entry) => entry.site === site))
          .map((rule) => rule.row?.end ?? 0)
      ),
      text: site + ' ' + operator
    }))
  // 从下往上插入，前面的行号保持不变。
  for (const item of inserts.toSorted((a, b) => b.line - a.line)) lines.splice(item.line, 0, item.text)
  return lines.join('\n')
}

export { addLogRules, getLogSite, getLogSites }
