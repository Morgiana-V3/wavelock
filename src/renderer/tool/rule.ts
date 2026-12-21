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
  ['tlsOptions', 'TLS 配置'],
  ['sniCallback', '站点证书'],
  ['forwardedFor', '客户端 IP'],
  ['auth', '基本认证'],
  ['reqWrite', '保存请求体'],
  ['reqWriteRaw', '保存请求报文'],
  ['resWrite', '保存响应体'],
  ['resWriteRaw', '保存响应报文'],
  ['locationHref', '页面跳转'],
  ['pipe', '数据管道'],
  ['weinre', '元素检查'],
  ['log', '控制台日志'],
  ['style', '行样式'],
  ['reqHeaders', '请求头'],
  ['resHeaders', '响应头'],
  ['reqBody', '请求体'],
  ['resBody', '响应体'],
  ['reqRules', '请求规则集'],
  ['resRules', '响应规则集'],
  ['attachment', '下载文件名'],
  ['htmlBody', 'HTML 正文'],
  ['jsBody', '脚本正文'],
  ['cssBody', '样式正文'],
  ['reqDelay', '请求延迟'],
  ['resDelay', '响应延迟'],
  ['reqSpeed', '上传限速'],
  ['resSpeed', '下载限速'],
  ['pac', '上游 PAC'],
  ['reqType', '请求类型'],
  ['resType', '响应类型'],
  ['resMerge', '合并响应'],
  ['method', '请求方法'],
  ['statusCode', '状态码'],
  ['replaceStatus', '替换状态码'],
  ['urlParams', '查询参数'],
  ['pathReplace', '路径替换'],
  ['headerReplace', '头部替换'],
  ['ua', '用户代理'],
  ['referer', '来源网址'],
  ['cache', '缓存策略'],
  ['skip', '跳过规则'],
  ['xfile', '本地文件优先'],
  ['tpl', '模板响应'],
  ['xtpl', '本地模板优先'],
  ['rawfile', '原始响应'],
  ['xrawfile', '本地原始响应优先'],
  ['trailers', '响应尾部字段'],
  ['responseFor', '响应标注 IP'],
  ['redirect', '重定向地址'],
  ['file', '响应内容'],
  ['ignore', '忽略指令']
])

const proxyOption = /^(?:enable|disable|lineProps):\/\/proxy(?:Host|First)/i
const upstream = /^(?:[\w-]*proxy|x?socks|pac):\/\//i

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
  if (term.startsWith('%')) return '插件变量'
  if (!term.includes('://') || /^(?:x?host|https?|wss?|tunnel):\/\//i.test(term)) return '目标地址'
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
    operators.find((item) => !/^(?:enable|disable|ignore|skip|filter):\/\//i.test(item)) ?? operators[0] ?? ''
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
    {
      key: 'unsupported',
      label: row?.inactive ? '本行未执行，指令或条件暂不支持' : '已跳过以下指令',
      values: row?.unsupported ?? []
    },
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

/** 摘要只解释当前行的作用。跨行命中顺序由「检查网址」和实际请求决定。 */
const rulePreview = (rule: Rule) => {
  const { row } = rule
  const lines: string[] = []
  const warnings: string[] = []
  const clip = (text: string) => (text.length > 116 ? text.slice(0, 115) + '…' : text)
  const add = (label: string, value: string) => lines.push(label + '　' + clip(value))
  if (!rule.isEnabled) lines.push('已注释 · 不生效')
  add('匹配', row?.patterns.join('  ') || rule.site)
  if (row?.unsupported?.length) {
    const reason = row.unsupported.map((name) => {
      if (name === '匹配地址包含两个协议') return '匹配地址包含两个协议，只保留一个，例如 wss://app.test'
      if (name === '匹配条件') return '检查域名、端口或匹配表达式'
      if (name === 'includeFilter' || name === 'excludeFilter') return name + ' 过滤条件无效'
      return name + ' 未支持或参数无效'
    })
    warnings.push((row.inactive ? '本行未执行' : '已跳过') + ' · ' + clip(reason.join('，')))
  }
  for (const term of [...(row?.operators ?? []), ...(row?.props ?? [])]) {
    const [name, value = ''] = term.split(/:\/\/(.*)/s, 2)
    if (row?.unsupported?.includes(name)) continue
    if (upstream.test(term)) {
      add('上游', name === 'pac' ? '通过 PAC 选择' : term)
    } else if (name === 'enable' || name === 'disable' || name === 'lineProps') {
      for (const flag of value.split('|')) {
        const enabled = name !== 'disable'
        if (flag === 'proxyHost') add('上游', enabled ? '允许与主机映射同时生效' : '关闭与主机映射联用')
        else if (flag === 'proxyHostOnly') add('上游', enabled ? '仅代理命中主机映射的请求' : '不限主机映射')
        else if (flag === 'hide') add('记录', enabled ? '隐藏请求' : '显示请求')
        else add(name === 'lineProps' ? '行属性' : enabled ? '启用' : '禁用', flag)
      }
    } else if (/^(?:https?|wss?|tunnel):\/\//i.test(term)) add('转发至', term)
    else if (/^(req|res)(Delay|Speed)$/.test(name))
      add(operationNames.get(name)!, value + (name.endsWith('Delay') ? ' ms' : ' kbit/s'))
    else if (/^(redirect|method|reqType|resType|replaceStatus)$/.test(name))
      add(operationNames.get(name)!, value)
    else if (!term.includes('://') && term.includes('/')) add('转发至', term + ' · 沿用原协议')
    else if (!term.includes('://') || /^x?host$/.test(name)) add('连接至', (value || term) + ' · 保留 Host')
    else if (name === 'statusCode') add('返回', 'HTTP ' + value)
    else add('操作', operationNames.get(name) ?? name)
  }
  for (const filter of row?.filters ?? []) {
    const value = filter.slice(filter.indexOf('://') + 3)
    const kind = filter.startsWith('exclude') ? '排除' : '包含'
    if (/^host[.=]/.test(value))
      add(kind + '目标', value.slice(5) === '<local>' ? '本机地址' : value.slice(5))
    else if (/^m(?:ethod)?[:=]/i.test(value)) add(kind + '方法', value.replace(/^m(?:ethod)?[:=]/i, ''))
    else if (value.startsWith('*/')) add(kind + '路径', value.slice(1))
    else {
      add(kind + '条件', value)
      if (
        /^[a-z\d_-]+$/i.test(value) &&
        !/^(?:localhost|method|m|ip|i|body|b|s|statusCode|clientIp|serverIp|chance)$/i.test(value)
      )
        warnings.push(clip(value) + ' 按主机名匹配。若要匹配目录，请用 */' + clip(value) + '/*')
    }
  }
  if (!row) add('操作', summarizeRule(rule).target)
  const warning = warnings.join('\n')
  return {
    warning,
    tip: [
      ...warnings,
      ...lines.slice(0, 7),
      ...(lines.length > 7 ? ['另有 ' + (lines.length - 7) + ' 项配置'] : [])
    ].join('\n')
  }
}

export { examples, sampleRequest, scopeLabel, summarizeRule, rulePartLabel, rulePreview }
