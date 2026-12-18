/** WAVELOCK 只处理用户选定的 HTTPS 来源。省略协议时按 HTTPS 处理，不扩大到其他端口或子域名。 */
import { getPatterns, parsePattern, type Rule } from '@/module/rule'
import { isLoopback, parseAddress } from '@/tool/address'

/** 本机项目使用独立的 HTTPS 监听端口，此处只标识签发给回环地址的证书。 */
const localSite = 'https://127.0.0.1'
const httpsLimit = {
  sites: 16,
  rootYears: 10,
  leafDays: 30,
  renewBeforeDays: 7
} as const
const checkSite = 'https://check.wavelock.test'

/** 从地址、规则或 CONNECT 中提取唯一的 HTTPS 来源。 */
const getHttpsSite = (value: string) => {
  const input = value.trim().split(/[?#]/, 1)[0]
  const parsed = parsePattern(input)
  if (!parsed || parsed.protocol === 'http' || parsed.wildcard || parsed.hostname.endsWith('.')) return
  const port = parsed.port && parsed.port !== 443 ? ':' + parsed.port : ''
  return 'https://' + parsed.hostname + port
}

/** 仅从已启用的明确来源提取可选站点，不展开通配符，也不把转发目标加入调试范围。 */
const getRuleSites = (rules: Rule[]) => {
  const sites = new Set<string>()
  for (const rule of rules) {
    if (!rule.isEnabled || rule.action.kind === 'skip') continue
    for (const entry of getPatterns(rule)) {
      if (entry.wildcard) continue
      const site = getHttpsSite(entry.site)
      if (site) sites.add(site)
    }
  }
  return [...sites]
}

const parseSites = (text: string) => {
  const list = new Set<string>()
  for (const item of text.trim().split(/[\s,，]+/)) {
    if (!item) continue
    const site = getHttpsSite(item)
    if (!site) return { sites: [], error: '请填写具体的 HTTPS 网址或域名，不支持通配符、账号或 HTTP 来源。' }
    list.add(site)
    if (list.size > httpsLimit.sites) return { sites: [], error: `一次最多选择 ${httpsLimit.sites} 个站点。` }
  }
  return { sites: [...list], error: '' }
}
/** 只把用户填写的本机 HTTP 开发服务当作本地项目。禁止外网、嵌入账号、伪造回环地址。 */
const getLocalProject = (input: string) => {
  const url = parseAddress(input)
  if (!url || !isLoopback(url) || url.protocol !== 'http:' || url.port === '0') return
  if (!/^(?:http:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?#]|$)/i.test(input.trim())) return
  return url
}

/** 区分本地 HTTP 服务与需通过代理接入的 HTTPS 来源。每次仅连接一个本地项目。 */
const parseProject = (value: string) => {
  const entries = value
    .trim()
    .split(/\s+/)
    .flatMap((item) => (getLocalProject(item) ? [item] : item.split(/[,，]/)))
    .filter(Boolean)
  let local: URL | undefined
  const origins: string[] = []
  for (const item of entries) {
    const url = getLocalProject(item)
    if (!url) {
      origins.push(item)
      continue
    }
    if (local && local.href !== url.href)
      return { sites: [], error: '一次只能连接一个本地 HTTP 项目。', local: undefined }
    local = url
  }
  if (local && origins.some((item) => getHttpsSite(item) === localSite)) {
    return { sites: [], error: '本地项目已使用 127.0.0.1 证书，请勿重复添加。', local: undefined }
  }
  if (local) origins.unshift(localSite)
  const parsed = parseSites(origins.join('\n'))
  if (parsed.error && entries.some((item) => /^http:\/\//i.test(item) && !getLocalProject(item))) {
    return {
      sites: [],
      error: 'HTTP 项目请用 localhost 或 127.0.0.1，其他站点请填写 HTTPS 域名。',
      local: undefined
    }
  }
  return { ...parsed, local }
}

export {
  getLocalProject,
  parseProject,
  localSite,
  getRuleSites,
  getHttpsSite,
  parseSites,
  checkSite,
  httpsLimit
}
