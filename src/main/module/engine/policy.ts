/** 页面带 CSP 时，只放行日志脚本和它的回传地址，其余限制原样保留。 */
import type { IncomingHttpHeaders } from 'node:http'

type Grant = { hash: string; endpoint: string }

const isInlineAllowed = (values: string[]) =>
  values.includes("'unsafe-inline'") &&
  !values.some((value) => /^'(?:nonce-|sha\d+-|strict-dynamic')/i.test(value))

/** 缺少的指令沿用 default-src，两者都没有时本来就不受限制。 */
const relaxPolicy = (policy: string, grant: Grant) => {
  const list = policy
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.split(/\s+/))
  const find = (name: string) => list.find((item) => item[0].toLowerCase() === name)
  const allow = (
    name: string,
    source: string,
    isAllowed: (values: string[]) => boolean,
    fallback?: string
  ) => {
    const own = find(name)
    const values = (own ?? (fallback ? find(fallback) : undefined))?.slice(1)
    if (!values || isAllowed(values.map((value) => value.toLowerCase()))) return
    const next = [name, ...values.filter((value) => value.toLowerCase() !== "'none'"), source]
    if (own) own.splice(0, own.length, ...next)
    else list.push(next)
  }
  allow('script-src-elem', grant.hash, isInlineAllowed)
  allow('script-src', grant.hash, isInlineAllowed, 'default-src')
  allow(
    'connect-src',
    grant.endpoint,
    (values) => values.includes('*') || values.includes("'self'"),
    'default-src'
  )
  return list.map((item) => item.join(' ')).join('; ')
}

/** 同名响应头合并后以逗号分隔，每一段都是独立的策略。仅报告的策略也要放行，避免站点收到误报。 */
const relaxHeaders = (headers: IncomingHttpHeaders, grant: Grant) => {
  for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
    const value = headers[name]
    if (!value) continue
    headers[name] = String(value)
      .split(',')
      .map((policy) => relaxPolicy(policy, grant))
      .filter(Boolean)
      .join(', ')
  }
}

const unescape = (text: string) =>
  text
    .replace(/&(?:quot|#34|#x22);/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, "'")
    .replace(/&amp;/gi, '&')

/** 写在网页 meta 里的策略从标签之后开始生效，会拦住后面的回传请求。 */
const relaxMeta = (html: string, grant: Grant) =>
  html.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!/\bhttp-equiv\s*=\s*["']?content-security-policy\b/i.test(tag)) return tag
    return tag.replace(/(\bcontent\s*=\s*)(?:"([^"]*)"|'([^']*)')/i, (_, name, double, single) => {
      const policy = relaxPolicy(unescape(double ?? single), grant)
      return name + '"' + policy.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"'
    })
  })

export type { Grant }
export { relaxPolicy, relaxHeaders, relaxMeta }
