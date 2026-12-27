/** 生成浏览器自动配置。只写入生效中的来源域名，不暴露转发地址与模拟内容。 */
import { getPatterns, type Rule } from '@/module/rule'

/** 系统代理由桌面端传入先前的手动配置，普通浏览器 PAC 不包含这些信息。 */
type ManualRoute = { server: string; bypass: string[] }

const defaultRoute = (manual?: ManualRoute) => {
  if (!manual) return ''
  return `function originalProxy(host) {
  if (host === 'localhost' || host === '::1' || host.slice(0,4) === '127.') return 'DIRECT';
  var bypass = ${JSON.stringify(manual.bypass)};
  for (var n = 0; n < bypass.length; n++) {
    var item = bypass[n];
    if (item === '<local>') {
      if (host.indexOf('.') < 0 && host.indexOf(':') < 0) return 'DIRECT';
    } else if (shExpMatch(host, item)) return 'DIRECT';
  }
  return ${JSON.stringify('PROXY ' + manual.server)};
}
`
}

/** 与 PAC 里的 originalProxy 使用同一套例外规则，供本机代理转发未命中规则的请求。 */
const pickUpstream = (manual: ManualRoute | undefined, hostname: string) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!manual || host === 'localhost' || host === '::1' || host.startsWith('127.')) return undefined
  const isBypassed = manual.bypass.some((item) => {
    if (item === '<local>') return !host.includes('.') && !host.includes(':')
    const pattern = item
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replaceAll('*', '.*')
      .replaceAll('?', '.')
    return new RegExp('^' + pattern + '$').test(host)
  })
  return isBypassed ? undefined : manual.server
}

/** 浏览器可能只提供 HTTPS 主机名。先按域名选路，具体路径到达代理后再匹配。 */
const createPac = (port: number, rules: Rule[], sites: string[] = [], manual?: ManualRoute) => {
  const names = new Map<string, Set<string>>()
  for (const rule of rules) {
    if (!rule.isEnabled || rule.action.kind === 'skip') continue
    for (const entry of getPatterns(rule)) {
      const name = entry.hostname.replace(/^\[|\]$/g, '')
      const modes = names.get(name) ?? new Set<string>()
      if (!entry.wildcard) modes.add('exact')
      if (entry.wildcard === '*.') modes.add('single')
      if (entry.wildcard === '**.' || rule.includeChildren) modes.add('all')
      names.set(name, modes)
    }
  }
  const list = Array.from(names, ([name, modes]) => [
    name,
    modes.has('exact'),
    modes.has('single'),
    modes.has('all')
  ])
  return `${defaultRoute(manual)}function FindProxyForURL(url, host) {
  var rules = ${JSON.stringify(list)};
  var sites = ${JSON.stringify(sites)};

  host = host.toLowerCase().replace(/^\\[|\\]$/g,'');
  if (url.indexOf('http://127.0.0.1:${port}/') === 0) return 'DIRECT';
  var fallback = ${manual ? 'originalProxy(host)' : "'DIRECT'"};
  var target = 'PROXY 127.0.0.1:${port}; ' + fallback;
  for (var k = 0; k < sites.length; k++) {
    if (url === sites[k] || url.indexOf(sites[k] + '/') === 0) return target;
  }
  for (var i = 0; i < rules.length; i++) {
    var row = rules[i], name = row[0];
    if (row[1] && host === name) return target;
    if (host.slice(-name.length - 1) !== '.' + name) continue;
    if (row[3] || (row[2] && host.indexOf('.') === host.length - name.length - 1)) return target;
  }
  return fallback;
}
`
}

export type { ManualRoute }
export { createPac, pickUpstream }
