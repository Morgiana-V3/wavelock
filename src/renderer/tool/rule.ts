/** 规则编辑器的操作说明、示例地址和效果预览。 */
import { getPattern, kinds, type NativeRow, type Rule } from '@/module/rule'

const examples = {
  host: {
    title: '连接到指定服务器，保留原域名和路径。默认沿用原协议和端口。',
    source: 'api.example.com',
    value: '127.0.0.1:8080'
  },
  forward: {
    title: '按目标 URL 转发，请求路径的剩余部分会拼接到目标网址。',
    source: 'api.example.com/api/',
    value: 'http://localhost:5173/mock/'
  },
  mock: {
    title: '直接返回指定的 JSON，最多 64 KB。测试数据会保存在本机。',
    source: 'api.example.com/user',
    value: '200 · { "name": "小明" }'
  },
  observe: { title: '查看选定的请求，不改变响应', source: 'app.example.com', value: 'enable://capture' },
  skip: {
    title: '启用 hide，不写入请求列表，其他匹配操作仍可生效。',
    source: 'static.example.com',
    value: 'enable://hide'
  }
}

/** 构造一条符合当前规则的演示请求。查询参数只是举例，永远不会写进规则。 */
const sampleRequest = (rule: Rule) => {
  const entry = getPattern(rule)
  const base = entry
    ? (entry.protocol ? entry.site : 'http://' + entry.site).replace(/\*{1,2}\./, 'dev.')
    : rule.site === '@demo'
      ? 'http://demo.wavelock.test'
      : 'http://example.test'
  const path = rule.path.endsWith('/*') ? rule.path.slice(0, -1) + 'users' : rule.path
  const pattern = rule.row?.patterns[0]?.replace(/^\$/, '')
  const literal =
    pattern && /^(?:https?|wss?):\/\//.test(pattern) ? pattern : pattern ? 'http://' + pattern : ''
  const url =
    (rule.action.kind === 'native' && literal && !literal.includes('*') && URL.parse(literal)) ||
    new URL(base + path)
  return { url, isDemo: rule.site === '@demo', method: rule.method === '*' ? 'GET' : rule.method }
}

const scopeLabel = (rule: Rule) => {
  if (rule.action.kind === 'native') return '第 ' + rule.row?.start + ' 行'
  const path = rule.path === '/*' ? '整个站点' : rule.path.endsWith('/*') ? '整个目录' : '仅此路径'
  return [rule.method !== '*' ? rule.method : '', path, rule.includeChildren ? '含子域名' : '']
    .filter(Boolean)
    .join(' · ')
}

const operationNames = new Map([
  ['reqHeaders', '请求头'],
  ['resHeaders', '响应头'],
  ['reqBody', '请求体'],
  ['resBody', '响应体'],
  ['reqDelay', '请求延迟'],
  ['resDelay', '响应延迟'],
  ['reqType', '请求类型'],
  ['resType', '响应类型'],
  ['resMerge', '合并响应'],
  ['method', '请求方法'],
  ['statusCode', '状态码'],
  ['replaceStatus', '替换状态码'],
  ['urlParams', '查询参数'],
  ['redirect', '重定向地址'],
  ['file', '响应内容'],
  ['ignore', '忽略指令']
])

const proxyOption = /^(?:enable|disable|lineProps):\/\/proxy(?:Host|First)/i
const upstream = /^(?:[\w-]*proxy|socks|pac):\/\//i

/** 字段含义来自原行中词项的角色，正向、反向写法共用同一组名称。 */
const rulePartLabel = (row: NativeRow, term: string) => {
  if (row.patterns.includes(term)) return '匹配地址'
  if (row.filters.includes(term)) {
    const exclude = term.startsWith('excludeFilter://')
    const value = term.slice(term.indexOf('://') + 3)
    if (/^m(?:ethod)?:/i.test(value)) return exclude ? '排除方法' : '请求方法'
    if (/^\*?\//.test(value) && !/^\/.+\/i?$/.test(value)) return exclude ? '排除路径' : '包含路径'
    return exclude ? '排除条件' : '包含条件'
  }
  if (upstream.test(term)) return '上游代理'
  if (proxyOption.test(term)) return '代理选项'
  if (row.props.includes(term)) return '行属性'
  if (!term.includes('://') || /^(?:host|https?|wss?|tunnel):\/\//i.test(term)) return '目标地址'
  if (term.startsWith('enable://')) return '启用选项'
  if (term.startsWith('disable://')) return '禁用选项'
  return operationNames.get(term.split('://', 1)[0]) ?? '其他指令'
}

/** 列表只取一个主要目标。没有地址的规则保留本身的操作，避免只有图标。 */
const targetLabel = ({ action }: Rule, primary: string) => {
  if (action.kind === 'host') return action.address
  if (action.kind === 'forward') return action.origin
  if (action.kind === 'mock') return 'JSON ' + action.status
  if (action.kind !== 'native') return kinds[action.kind]
  if (primary.startsWith('statusCode://')) return 'HTTP ' + primary.slice('statusCode://'.length)
  if (primary.startsWith('host://')) return primary.slice('host://'.length)
  return operationNames.get(primary.split('://', 1)[0]) ?? (primary || action.text)
}

/** 仅对已解析的操作分组，保留原始指令供悬停查看，编辑仍定位整条规则。 */
const summarizeRule = (rule: Rule) => {
  const { row, action, method } = rule
  const operators = row?.operators ?? []
  const primary =
    operators.find((item) => !/^(?:enable|disable|ignore|filter):\/\//i.test(item)) ?? operators[0] ?? ''
  const proxy: string[] = []
  const filters =
    row?.filters.filter((item) => method === '*' || item !== 'includeFilter://m:' + method) ?? []
  const extra: string[] = []
  for (const item of [...operators, ...(row?.props ?? [])]) {
    if (item === primary) continue
    if (action.kind === 'mock' && /^(?:resBody|resType):\/\//.test(item)) continue
    if (upstream.test(item) || proxyOption.test(item)) {
      proxy.push(item)
    } else {
      extra.push(item)
    }
  }
  const options = [
    { key: 'unsupported', label: '本行未执行，指令或参数暂不支持', values: row?.unsupported ?? [] },
    { key: 'proxy', label: '代理选项', values: proxy },
    { key: 'filter', label: '过滤条件', values: filters },
    { key: 'extra', label: '其他配置', values: extra }
  ] as const
  const target = targetLabel(rule, primary)
  return {
    target,
    detail: primary || target,
    options: options
      .filter((item) => item.values.length > 0)
      .map(({ key, label, values }) => ({
        key,
        label,
        raw: values.join(' '),
        tip: [label, ...values].join('\n')
      }))
  }
}

export { examples, sampleRequest, scopeLabel, summarizeRule, rulePartLabel }
