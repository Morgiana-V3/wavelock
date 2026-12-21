/** PAC 在独立 QuickJS 上下文运行。只提供纯计算函数，不开放系统 DNS 或文件访问。 */
import { parseEndpoint } from '@/module/rule/address'
import { privacy } from '@/main/module/capture'
import { readAsset } from './disk'
import { evaluate } from './script'
import type { Plan } from './match'

const helpers = String.raw`
function isPlainHostName(host) { return !host.includes('.') }
function dnsDomainIs(host, domain) { return host.endsWith(domain) }
function dnsDomainLevels(host) { return host.split('.').length - 1 }
function localHostOrDomainIs(host, name) { return host === name || (isPlainHostName(host) && name.startsWith(host + '.')) }
function shExpMatch(value, pattern) {
  const source = pattern.split('').map(ch => ch === '*' ? '.*' : ch === '?' ? '.' : '\\u' + ch.charCodeAt(0).toString(16).padStart(4,'0')).join('')
  return new RegExp('^' + source + '$').test(value)
}
function isInNet(host, network, mask) {
  function ip(str) {
    const parts = str.split('.')
    if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || +p > 255)) throw new Error('isInNet 仅支持 IPv4 地址')
    return parts.reduce((n, p) => n * 256 + Number(p), 0)
  }
  return (ip(host) & ip(mask)) === (ip(network) & ip(mask))
}
`

const applyPac = async (plan: Plan, address: string, directory?: string): Promise<Plan> => {
  const pac = plan.actions.find((op) => op.type === 'pac')
  if (!pac) return plan
  const url = new URL(plan.hits.find((hit) => hit.url)?.url ?? address)
  const code = /\bFindProxyForURL\b/.test(pac.value)
    ? pac.value
    : (await readAsset(directory, pac.value, '', 'pac')).data.toString()
  const target = url.protocol === 'tunnel:' ? 'tunnel://' + url.host : privacy.maskAddress(url)
  const args = [target, url.hostname].map((s) => JSON.stringify(s)).join(',')
  const result = await evaluate(helpers + '\n' + code + '\n;FindProxyForURL(' + args + ')')
  const [first, fallback, ...others] = result
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  if (/^DIRECT$/i.test(first)) return plan
  const match = /^(PROXY|HTTP|HTTPS|SOCKS5?)\s+(\S+)$/i.exec(first)
  if (!match || !parseEndpoint(match[2])?.port || (fallback && !/^DIRECT$/i.test(fallback)) || others.length)
    throw new Error('PAC 应返回 DIRECT 或单个上游代理，可追加 DIRECT 回退')
  const kind = match[1].toUpperCase()
  const type = kind.startsWith('SOCKS') ? 'socks' : kind === 'HTTPS' ? 'https-proxy' : 'proxy'
  const value = match[2]
  const raw = (fallback ? 'x' : '') + type + '://' + value
  return { ...plan, actions: [...plan.actions, { ...pac, raw, type, value, name: 'proxy' }] }
}

export { applyPac }
