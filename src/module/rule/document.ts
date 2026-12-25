/** 表单只负责生成规则原文。已经存在的规则始终按原始行号局部编辑。 */
import { demoSite, type Rule } from './dto'
import { parseEndpoint } from './address'

export type RuleLine = { line: number; rule: Rule }
export const demoHost = 'demo.wavelock.test'

/** 列表展示与目标状态必须对应同一项操作。 */
export const primaryOperator = (items: string[]) =>
  items.find((item) => !/^(?:enable|disable|ignore|skip|filter):\/\//i.test(item)) ?? items[0] ?? ''

const isLocalService = (address: string) => {
  const endpoint = parseEndpoint(address)
  return !!endpoint?.port && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
}

/** 仅移除字符串外的空白，不经过 JSON.parse 重写大整数和重复键。 */
const inlineJson = (json: string) =>
  json.replace(/"(?:\\.|[^"\\])*"|\s+/g, (part) =>
    part.startsWith('"') ? part.replaceAll(' ', '\\u0020').replaceAll('#', '\\u0023') : ''
  )

const operators = (rule: Rule) => {
  const action = rule.action
  switch (action.kind) {
    case 'host': {
      const address = /^\d+\.\d+\.\d+\.\d+(?::\d+)?$/.test(action.address)
        ? action.address
        : 'host://' + action.address
      const filter = action.exclude
      return [
        address,
        isLocalService(action.address) && action.localHttp === false ? 'disable://auto2http' : '',
        action.via ? 'proxy://' + action.via + ' enable://proxyHost' : '',
        filter
          ? 'excludeFilter://' +
            (filter.startsWith('/') && filter.endsWith('/')
              ? '*' + filter + '*'
              : /^[a-zA-Z0-9._-]+$/.test(filter)
                ? '/' + filter
                : filter)
          : ''
      ]
    }
    case 'forward':
      return [action.origin]
    case 'mock':
      return [
        'statusCode://' + action.status,
        'resType://json',
        'resBody://(' + inlineJson(action.json) + ')',
        action.delayMs ? 'resDelay://' + action.delayMs : ''
      ]
    case 'observe':
      return ['enable://capture']
    case 'skip':
      return ['enable://hide']
    case 'native':
      return [action.text]
  }
}

const formatLine = (rule: Rule) => {
  if (rule.row) return (rule.isEnabled ? '' : '# ') + rule.row.raw
  const site = rule.site === demoSite ? demoHost : rule.site
  const prefix = rule.includeChildren ? site.replace(/^((?:https?:\/\/)?)/, '$1***.') : site
  const pattern =
    rule.path === '/*'
      ? prefix
      : rule.path.endsWith('/*')
        ? prefix + rule.path.slice(0, -1)
        : '$' + prefix + rule.path
  const method = rule.method === '*' ? '' : 'includeFilter://m:' + rule.method
  return (rule.isEnabled ? '' : '# ') + [pattern, ...operators(rule), method].filter(Boolean).join(' ')
}

const formatRuleText = (rules: Rule[]) => rules.map(formatLine).join('\n')
const setComment = (line: string, disabled: boolean) =>
  disabled ? line.replace(/^([ \t]*)/, '$1# ') : line.replace(/^([ \t]*)# ?/, '$1')

/** 切换、删除或替换一段原文，保留其他行、行内注释和末尾空行。 */
const editLine = (text: string, rule: Rule, change: 'toggle' | 'delete' | Rule) => {
  const row = rule.row
  if (!row) throw new Error('规则已更新，请重新选择。')
  const lines = text.split('\n')
  const selected = lines.slice(row.start - 1, row.end)
  let replacement: string[] = []
  if (change === 'toggle') replacement = selected.map((line) => setComment(line, rule.isEnabled))
  else if (change !== 'delete') {
    if (!row.editable || row.start !== row.end) throw new Error('请在规则原文中编辑这条规则。')
    const original = selected[0]
    const indent = original.match(/^[ \t]*/)?.[0] ?? ''
    const content = original.slice(indent.length)
    const prefix = rule.isEnabled ? '' : (content.match(/^#[ \t]*/)?.[0] ?? '')
    const body = content.slice(prefix.length)
    const note = body.match(/[ \t]*(?:#.*)?$/)?.[0] ?? ''
    const words = body.slice(0, body.length - note.length)
    const updated = formatLine({ ...change, isEnabled: true })
    const tokens = updated.split(/\s+/)
    let index = 0
    const value =
      tokens.length === words.split(/\s+/).length ? words.replace(/\S+/g, () => tokens[index++]) : updated
    replacement = [indent + (change.isEnabled ? '' : prefix || '# ') + value + note]
  }
  lines.splice(row.start - 1, selected.length, ...replacement)
  return lines.join('\n')
}

export { editLine, formatLine, formatRuleText, setComment, isLocalService }
