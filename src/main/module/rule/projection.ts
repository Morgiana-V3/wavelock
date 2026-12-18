/** 用原生编译结果填充列表。表单只接管能无损往返的规则，其余直接定位原文。 */
import { randomUUID } from 'node:crypto'
import { demoSite, ruleSchema, type Action, type Rule } from '@/module/rule/dto'
import { demoHost, formatLine, isLocalService } from '@/module/rule/document'
import type { NativeRow } from '@/module/rule/native'
import { parsePattern } from '@/module/rule/address'

const getAction = (row: NativeRow): Action | undefined => {
  const [target] = row.operators
  if (!target) return
  if (row.protocols.includes('host')) {
    const address = target.replace(/^host:\/\//, '')
    const proxy = row.operators.find((value) => value.startsWith('proxy://'))
    const filter = row.filters.find((value) => value.startsWith('excludeFilter://'))
    return {
      kind: 'host',
      address,
      via: proxy?.slice(8),
      localHttp: isLocalService(address) && !row.operators.includes('disable://auto2http'),
      exclude: filter?.slice('excludeFilter://'.length).replace(/^\*(\/.*\/)\*$/, '$1')
    }
  }
  if (/^https?:\/\//.test(target)) return { kind: 'forward', origin: target, replacePrefix: true }
  if (target === 'enable://capture') return { kind: 'observe' }
  if (target === 'enable://hide') return { kind: 'skip' }
  if (target.startsWith('statusCode://')) {
    const body = row.operators.find((value) => value.startsWith('resBody://('))
    if (!body) return
    return {
      kind: 'mock',
      status: Number(target.slice('statusCode://'.length)),
      json: body.slice('resBody://('.length, -1),
      delayMs: Number(
        row.operators.find((value) => value.startsWith('resDelay://'))?.slice('resDelay://'.length) || 0
      )
    }
  }
}

/** 只比较等价的单行表单输出，拒绝用表单覆盖未展示的指令、通配符或多行块。 */
const asForm = (row: NativeRow, id: string): Rule | undefined => {
  if (row.start !== row.end || row.patterns.length !== 1) return
  const source = row.patterns[0]
  const plain = source.replace(/^\$/, '')
  const site = plain.replace(/^((?:https?:\/\/)?)\*\*\*\./, '$1')
  const pattern = parsePattern(site)
  if (!pattern) return
  const method = row.filters
    .find((item) => item.startsWith('includeFilter://m:'))
    ?.slice('includeFilter://m:'.length)
  const path = source.startsWith('$')
    ? pattern.pathname
    : pattern.pathname === '/'
      ? '/*'
      : pattern.pathname + '*'
  const result = ruleSchema.safeParse({
    id,
    isEnabled: row.enabled,
    site: pattern.site === demoHost ? demoSite : pattern.site,
    includeChildren: plain !== site,
    path,
    method: method || '*',
    action: getAction(row)
  })
  if (!result.success) return
  const expected = formatLine({ ...result.data, isEnabled: true })
  const actual = row.raw.split('#', 1)[0].trim().replace(/\s+/g, ' ')
  if (expected !== actual) return
  return { ...result.data, row: { ...row, editable: true } }
}

const projectRows = (rows: NativeRow[], previous: Rule[] = []): Rule[] => {
  const byText = new Map<string, string[]>()
  for (const item of previous) {
    const key = item.row?.raw ?? formatLine({ ...item, isEnabled: true })
    const normalized = key.replace(/\s+/g, ' ')
    const ids = byText.get(normalized) ?? []
    ids.push(item.id)
    byText.set(normalized, ids)
  }
  return rows.map((row) => {
    const id = byText.get(row.raw.replace(/\s+/g, ' '))?.shift() ?? randomUUID()
    const form = asForm(row, id)
    if (form) return form
    const actions =
      row.raw
        .split(/\s+/)
        .filter((term) => !row.patterns.includes(term))
        .join(' ') || row.operators.join(' ')
    return {
      id,
      isEnabled: row.enabled,
      site: row.patterns[0],
      method: '*',
      path: '/*',
      action: { kind: 'native', text: actions },
      row
    }
  })
}

export { projectRows }
