/** 表单只要求用户选择目的和输入地址。路径拼接、域名范围和批量导入在这里统一转换。 */
import { limit } from '@/config/limit'
import { demoSite, ruleSchema, type Rule, type Action } from './dto'
import { parsePattern } from './address'

type Mode = 'site' | 'prefix' | 'exact'
type Draft = {
  id: string
  isEnabled: boolean
  source: string
  isDemo: boolean
  includeChildren: boolean
  mode: Mode
  method: Rule['method']
  action: Action
}
type Parsed =
  | { success: true; rule: ReturnType<typeof ruleSchema.parse> }
  | { success: false; message: string; field?: string }

const formKinds: Record<Action['kind'], string> = {
  host: '域名映射',
  forward: 'URL 转发',
  mock: '模拟响应',
  observe: '仅记录',
  skip: '忽略请求'
}

const kinds = { ...formKinds, native: '组合规则' }

/** 把内部路径规则显示为不需要通配符的地址。 */
const displaySource = (rule: Rule) => {
  if (rule.action.kind === 'native' && rule.row) return rule.row.patterns.join(' ')
  const site = rule.site === demoSite ? '本地示例' : rule.site
  if (rule.path === '/*') return site
  return site + rule.path.replace(/\*$/, '')
}

const displayAction = (action: Rule['action']) => {
  if (action.kind === 'native') return action.text
  if (action.kind === 'host') {
    const target = action.address
    return (
      target +
      (action.via ? ' proxy://' + action.via + ' enable://proxyHost' : '') +
      (action.exclude ? ' excludeFilter://' + action.exclude : '')
    )
  }
  if (action.kind === 'forward') return action.origin
  if (action.kind === 'mock') return 'JSON · ' + action.status + ' · ' + action.delayMs + ' ms'
  if (action.kind === 'skip') return 'enable://hide'
  return 'enable://capture'
}

/** 给新规则预留空目标，避免用户误保存占位地址。 */
const createAction = (kind: Action['kind']): Action => {
  if (kind === 'host') return { kind, address: '' }
  if (kind === 'forward') return { kind, origin: '', replacePrefix: true }
  if (kind === 'mock') return { kind, status: 200, json: '{\n  "message": "OK"\n}', delayMs: 0 }
  return { kind }
}

const createForm = (rule?: Rule): Draft => {
  let mode: Mode = 'site'
  if (rule && rule.path !== '/*') {
    mode = rule.path.endsWith('/*') ? 'prefix' : 'exact'
  }
  const isDemo = rule?.site === demoSite
  let source = rule ? displaySource(rule) : ''
  if (isDemo) {
    source = source.slice('本地示例'.length) || '/'
  }
  return {
    id: rule?.id ?? crypto.randomUUID(),
    isEnabled: rule?.isEnabled ?? true,
    source,
    isDemo,
    mode,
    includeChildren: Boolean(rule?.includeChildren),
    method: rule?.method ?? '*',
    action: rule && rule.action.kind !== 'native' ? { ...rule.action } : createAction('host')
  }
}

/** 用表单或粘贴的原地址推断路径范围。 */
const inferMode = (source: string): Mode => {
  const pattern = parsePattern(source.startsWith('/') ? 'localhost' + source : source)
  if (!pattern || pattern.pathname === '/' || pattern.pathname === '/*') return 'site'
  return /\/\*?$/.test(pattern.pathname) ? 'prefix' : 'exact'
}

/** 来源网址里的查询只用于演示和实际转发，不作为需要保存的匹配条件。 */
const parseForm = (draft: Draft): Parsed => {
  const text = draft.source.trim().split(/[?#]/)[0]
  const value = draft.isDemo ? 'localhost' + text : text
  const pattern = parsePattern(value)
  if (!pattern || (draft.isDemo && !text.startsWith('/'))) {
    return {
      success: false,
      message: draft.isDemo ? '请输入以 / 开头的路径。' : '请输入有效域名或网址，例如 api.example.com。'
    }
  }
  let path = pattern.pathname
  if (draft.mode === 'site') {
    path = '/*'
  } else if (draft.mode === 'prefix') {
    path = path.replace(/\/\*?$/, '') + '/*'
  } else if (path.includes('*')) {
    return { success: false, message: '仅匹配此路径时，请删除星号。' }
  }

  const result = ruleSchema.safeParse({
    id: draft.id,
    site: draft.isDemo ? demoSite : pattern.site,
    path,
    method: draft.method,
    isEnabled: draft.isEnabled,
    includeChildren: !draft.isDemo && !pattern.wildcard && draft.includeChildren,
    action: draft.action
  })
  if (result.success) return { success: true, rule: result.data }
  const issue = result.error.issues[0]
  const field = String(issue?.path.at(-1) ?? 'source')
  if (issue?.code === 'custom') return { success: false, field, message: issue.message }
  const messages: Record<string, string> = {
    status: '状态码需为 200 到 599 之间的整数。',
    delayMs: '响应延迟需为 0 到 ' + limit.delayMs + ' 之间的整数。',
    json: '请输入有效的 JSON，最大 64 KB。'
  }
  return { success: false, field, message: messages[field] ?? '请检查地址和匹配范围。' }
}

export type { Draft, Mode }
export { createAction, createForm, parseForm, formKinds, displaySource, displayAction, inferMode, kinds }
