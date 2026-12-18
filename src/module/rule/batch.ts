/** 表格输入和规则文件共用预检，整批验证通过才能保存。 */
import { limit } from '@/config/limit'
import { parseEndpoint } from './address'
import { ruleSchema, type Rule } from './dto'
import { createForm, inferMode, parseForm } from './form'

type Mapping = { source: string; target: string }
type Batch = { text?: string; hints?: string[]; rules: Rule[]; issues: { line: number; message: string }[] }

const validateBatch = (batch: Batch, existing: Rule[]) => {
  if (existing.length + batch.rules.length > limit.rules) {
    batch.issues.push({ line: 1, message: `当前环境最多可保存 ${limit.rules} 条规则。` })
  }
  return batch
}

/** 表格按列决定方向。即使来源是 IP 地址也不会意外对调。 */
const parseTable = (rows: Mapping[], existing: Rule[]): Batch => {
  const batch: Batch = { rules: [], issues: [] }
  for (const [index, row] of rows.entries()) {
    const line = index + 1
    const source = row.source.trim()
    const target = row.target.trim()
    if (!source && !target) continue
    if (!source || !target) {
      batch.issues.push({ line, message: '请补全原地址和目标。' })
      continue
    }
    if (/[?#]/.test(source)) {
      batch.issues.push({ line, message: '请移除查询参数，只保留域名和路径。' })
      continue
    }
    const form = createForm()
    form.source = source
    form.mode = inferMode(source)
    form.action = parseEndpoint(target)
      ? { kind: 'host', address: target }
      : { kind: 'forward', origin: target, replacePrefix: true }
    const result = parseForm(form)
    if (!result.success) {
      batch.issues.push({ line, message: result.message })
      continue
    }
    batch.rules.push(result.rule)
  }
  return validateBatch(batch, existing)
}

/** 每次导入重新生成标识。外部文件只能新增规则，不能覆盖现有条目。 */
const parseBundle = (text: string, existing: Rule[]): Batch => {
  const invalid = (message: string): Batch => ({ rules: [], issues: [{ line: 1, message }] })
  if (text.length > limit.settingsBytes) return invalid('文件超过 8 MB。')
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return invalid('JSON 格式有误，请选择 WAVELOCK 导出的规则文件。')
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('format' in data) ||
    data.format !== 'WAVELOCK/1' ||
    !('rules' in data) ||
    !Array.isArray(data.rules)
  ) {
    return invalid('请使用 WAVELOCK 导出的规则文件。')
  }
  if (!data.rules.length) return invalid('文件里没有可导入的规则。')
  if (data.rules.length > limit.rules) return invalid('这个文件的规则数量超过上限。')
  const batch: Batch = { rules: [], issues: [] }
  for (const [index, item] of data.rules.entries()) {
    const parsed = ruleSchema.safeParse(item)
    if (!parsed.success) {
      batch.issues.push({ line: index + 1, message: '此条规则的地址或操作无效。' })
      continue
    }
    batch.rules.push({ ...parsed.data, id: crypto.randomUUID() })
  }
  return validateBatch(batch, existing)
}

export type { Mapping, Batch }
export { parseTable, parseBundle }
