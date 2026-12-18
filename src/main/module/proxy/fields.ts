/** 仅把本轮 HTTPS 请求里可见的字段保存在内存；原包及密钥不参与此处的匹配。 */
import { parseTree, type ParseError, type Node } from 'jsonc-parser'
import { limit } from '@/config/limit'
import { problem } from '@/main/lib/result'
import type { Capture } from '@/main/module/capture'
import {
  collectFields,
  isJson,
  getKey,
  identify,
  responseKey,
  fieldLimit,
  type FieldCommand,
  type FieldEdit,
  type ResponseEdit
} from '@/module/response'

const createResponseEdits = (capture: Capture, getSites: () => string[]) => {
  let edits: ResponseEdit[] = []
  const run = (command: FieldCommand) => {
    if (command.kind === 'removeFields') {
      edits = edits.filter((item) => item.key !== command.key)
      return
    }

    const request = capture.getRequests().find((item) => item.id === command.id)
    const url = request && URL.parse(request.url)
    const key = getKey(request)
    if (!request || !url || !key || request.rule === 'mock' || !getSites().includes(url.origin)) {
      throw problem('RESPONSE_NOT_AVAILABLE', '请选择当前 HTTPS 调试站点返回的真实请求。')
    }
    const detail = capture.getDetail(request.id)
    const original = new Map(
      collectFields(detail?.responseBody ?? '').map((field) => [identify(field.path), field.value])
    )
    if (
      !isJson(detail?.responseHeaders['content-type']) ||
      command.fields.some((field) => typeof original.get(identify(field.path)) !== typeof field.value)
    ) {
      throw problem('FIELD_NOT_FOUND', '请使用响应里已有的可见字段，并保留原数据类型。')
    }
    const remaining = edits.filter((item) => item.key !== key)
    if (remaining.length >= fieldLimit.routes) {
      throw problem('TOO_MANY_EDITS', `一次最多修改 ${fieldLimit.routes} 个接口，请先恢复部分接口。`)
    }
    edits = [{ key, fields: command.fields }, ...remaining]
  }
  const find = (url: URL, method: string) => edits.find((item) => item.key === responseKey(url, method))
  const clear = () => {
    edits = []
  }
  const retain = (origins: string[]) => {
    edits = edits.filter((item) =>
      origins.some((origin) => item.key.startsWith(origin + '/', item.key.indexOf(' ') + 1))
    )
  }
  return { run, find, clear, retain, snapshot: () => edits }
}

/** 同名重复键、类型变化、字段丢失时整份原样转发，避免把其他数据当成目标。 */
const locate = (root: Node, field: FieldEdit) => {
  let node: Node | undefined = root
  for (const segment of field.path) {
    if (!node) return
    if (typeof segment === 'number') {
      node = node.type === 'array' ? node.children?.[segment] : undefined
    } else {
      if (node.type !== 'object') return
      const properties: Node[] = node.children?.filter((item) => item.children?.[0].value === segment) ?? []
      if (properties.length !== 1) return
      node = properties[0].children?.[1]
    }
  }
  if (node?.type === typeof field.value) return node
}

type Result = { body: string; changes: number; changeNote?: string }
/** 按源文本位置倒序替换字面值。未编辑的长整数、原有格式和未选字段完整保留。 */
const replaceFields = (text: string, edit?: ResponseEdit): Result => {
  const unchanged = (changeNote?: string) => ({ body: text, changes: 0, changeNote })
  if (!edit) return unchanged()
  const bad = '响应不是完整的 UTF-8 JSON，已保留原始响应。'
  if (!text || text.includes('\uFFFD') || Buffer.byteLength(text) > limit.editBytes) return unchanged(bad)
  try {
    const errors: ParseError[] = []
    const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false })
    if (!root || errors.length) return unchanged(bad)
    const parts: { offset: number; length: number; value: string }[] = []
    for (const field of edit.fields) {
      const node = locate(root, field)
      if (!node) return unchanged('字段已缺失、重复或类型发生变化，已保留原始响应。')
      parts.push({ offset: node.offset, length: node.length, value: JSON.stringify(field.value) })
    }
    let body = text
    for (const item of parts.sort((a, b) => b.offset - a.offset)) {
      body = body.slice(0, item.offset) + item.value + body.slice(item.offset + item.length)
    }
    if (Buffer.byteLength(body) > limit.editBytes) return unchanged('修改后超过 64 KB，已保留原始响应。')
    return { body, changes: parts.length }
  } catch {
    return unchanged(bad)
  }
}

export { createResponseEdits, replaceFields }
