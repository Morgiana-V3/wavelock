/** MCP 的批量操作只改动目标行，提交时沿用工作台的环境与版本检查。 */
import { problem } from '@/main/lib/result'
import { parseDocument } from '@/main/module/engine/parse'
import type { Workbench } from '@/main/module/workbench'
import type { ToolCall } from '@/module/mcp'
import type { Snapshot } from '@/module/workbench'

type Edit = Extract<ToolCall, { name: 'rules_write' | 'rule_enabled' | 'rule_delete' }>
const invalidLines = (text: string) => {
  const lines: number[] = []
  parseDocument(text, (line) => lines.push(line))
  return lines
}
const requireRule = (state: Snapshot, id?: string) => {
  const rule = state.rules.find((item) => item.id === id)
  if (!rule?.row) throw problem('NO_RULE', '找不到这条规则，请重新读取当前列表。')
  return rule
}
const join = (left: string, right: string) =>
  left && right && !left.endsWith('\n') && !right.startsWith('\n') ? left + '\n' + right : left + right

const prepareEdit = async (workbench: Workbench, state: Snapshot, call: Edit) => {
  const { profileId, revision, id } = call.input
  if (profileId !== state.activeId || revision !== state.ruleRevision)
    throw problem('STALE_RULES', '环境或规则已变化，请重新调用 wavelock_rules。')
  if (call.name !== 'rules_write') {
    const rule = requireRule(state, id)
    if (call.name === 'rule_enabled' && rule.isEnabled === call.input.enabled) return
    if (call.name === 'rule_enabled' && rule.row?.unsupported?.length && call.input.enabled)
      throw problem('INVALID_RULES', '这条规则含有不支持的指令，请先修改。')
    return { kind: call.name === 'rule_enabled' ? 'toggle' : 'delete', id }
  }
  const { mode } = call.input
  const fragment = call.input.text.replace(/\r\n?/g, '\n')
  const original = state.ruleText ?? ''
  const bad = invalidLines(fragment)
  if (bad.length)
    throw problem('INVALID_RULES', '提交内容的第 ' + bad[0] + ' 行无法解析，请检查地址、指令或代码块。')
  if (mode !== 'replaceAll' && !fragment.trim()) throw problem('EMPTY_RULES', '请提供规则内容。')
  if (mode !== 'replaceRule' && id) throw problem('INVALID_INPUT', '只有 replaceRule 需要提供规则 ID。')
  let text = fragment
  if (mode === 'append') text = join(original, fragment)
  if (mode === 'prepend') text = join(fragment, original)
  if (mode === 'replaceRule') {
    const row = requireRule(state, id).row!
    const lines = original.split('\n')
    const replacement = parseDocument(fragment).rows
    if (replacement.length !== 1) throw problem('INVALID_RULES', '替换单条规则时请提供一条完整规则。')
    lines.splice(row.start - 1, row.end - row.start + 1, fragment)
    text = lines.join('\n')
  }
  // 校验合并后的文档，支持引用文档里已有的内联值，允许保留未编辑的旧警告。
  const rules = await workbench.preview(text)
  const existing = new Set(
    state.rules.filter((item) => item.isEnabled && item.row?.unsupported?.length).map((item) => item.row?.raw)
  )
  const skipped = rules.find(
    (item) => item.isEnabled && item.row?.unsupported?.length && !existing.has(item.row.raw)
  )
  if (skipped) throw problem('INVALID_RULES', '第 ' + skipped.row?.start + ' 行包含不支持的指令或参数。')
  return { kind: 'editRules', profileId, revision, text }
}
export { prepareEdit, invalidLines, requireRule }
