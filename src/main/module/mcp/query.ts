/** 仅返回工作台可见的信息。规则摘要不携带头值、正文、内联脚本和认证信息。 */
import { problem } from '@/main/lib/result'
import { privacy } from '@/main/module/capture'
import type { Workbench } from '@/main/module/workbench'
import type { AgentAnswer, ToolCall } from '@/module/mcp'
import type { NativeHit, Rule } from '@/module/rule'
import type { Snapshot } from '@/module/workbench'
import { selectRequests } from '@/tool/traffic'

import { invalidLines } from './rules'

const page = <T>(items: T[], { offset = 0, limit = 30 }: { offset?: number; limit?: number }) => ({
  total: items.length,
  offset,
  items: items.slice(offset, offset + limit)
})
const version = (state: Snapshot) => ({ profileId: state.activeId, revision: state.ruleRevision })
const summary = (state: Snapshot) => ({
  ...version(state),
  profile: state.profiles.find((item) => item.id === state.activeId)?.name,
  rules: { total: state.rules.length, enabled: state.rules.filter((item) => item.isEnabled).length },
  proxy: state.proxy,
  https: {
    enabled: state.https.isEnabled,
    trusted: state.https.certificate?.isTrusted ?? false,
    sites: state.https.activeSites
  },
  recording: { paused: state.isPaused, requests: state.requests.length },
  target: state.target,
  mobile: state.mobile ? { isPaired: state.mobile.isPaired } : null,
  notice: state.notice
})

/** 去掉查询和凭据，非地址操作只公开协议名。 */
const address = (value: string) =>
  privacy.maskText(value.split(/[?#]/, 1)[0].replace(/(^|\/\/)[^/]*@/, '$1')).slice(0, 512)
const destination = (value: string) => {
  if (value.startsWith('%')) return value.split('=')[0]
  if (!value.includes('://') || /^(?:host|https?|wss?|tunnel|proxy|socks):\/\//i.test(value))
    return address(value)
  if (/^(?:statusCode|replaceStatus|enable|disable|method):\/\/[\w|]+$/i.test(value)) return value
  return value.split('://', 1)[0].slice(0, 80)
}
const describe = (rule: Rule) => ({
  id: rule.id,
  line: rule.row?.start,
  end: rule.row?.end,
  enabled: rule.isEnabled,
  patterns: (rule.row?.patterns ?? [rule.site]).slice(0, 16).map(address),
  operations: rule.row?.operators.slice(0, 16).map(destination) ?? [rule.action.kind],
  filters: rule.row?.filters.map((value) => value.split('://', 1)[0]).slice(0, 16),
  warnings: rule.row?.unsupported
})
const describeHit = (hit: NativeHit, rules: Rule[]) => ({
  ruleId: rules.find((item) => item.isEnabled && item.row?.raw === hit.raw)?.id,
  name: hit.name,
  pattern: address(hit.pattern),
  operation: destination(hit.matcher),
  port: hit.port,
  target: hit.url && /^(?:https?|wss?):\/\//i.test(hit.url) ? address(hit.url) : undefined
})

const query = async (workbench: Workbench, call: ToolCall, view?: AgentAnswer['view']) => {
  const state = workbench.snapshot()
  switch (call.name) {
    case 'status':
      return { ...summary(state), view }
    case 'profiles':
      return { ...version(state), profiles: state.profiles }
    case 'rules': {
      const { search, enabled } = call.input
      const term = search?.trim().toLowerCase()
      const matches = state.rules
        .filter((item) => enabled === undefined || enabled === item.isEnabled)
        .map(describe)
        .filter(
          (item) =>
            !term ||
            [...item.patterns, ...item.operations].some((value) => value.toLowerCase().includes(term))
        )
      return { ...version(state), ...page(matches, call.input) }
    }
    case 'rules_preview': {
      const rules = await workbench.preview(call.input.text)
      return {
        ...page(rules.map(describe), call.input),
        invalidLines: invalidLines(call.input.text).slice(0, 100),
        warnings: rules.filter((item) => item.row?.unsupported?.length).length
      }
    }
    case 'rules_text': {
      const { offset = 0, length = 8192 } = call.input
      const text = state.ruleText ?? ''
      return { ...version(state), offset, total: text.length, text: text.slice(offset, offset + length) }
    }
    case 'inspect': {
      const { url, method = 'GET', text } = call.input
      if (!/^(?:https?|wss?|tunnel):\/\//i.test(url) || !URL.parse(url)?.hostname)
        throw problem('INVALID_URL', '请传入含协议的完整地址。')
      const hits = await workbench.inspect({ url, method, text })
      return {
        ...version(state),
        hits: hits.map((hit) => describeHit(hit, text === undefined ? state.rules : []))
      }
    }
    case 'https_status':
      return state.https
    case 'requests': {
      const { search, source, resource, errorsOnly, method, status, ruleId } = call.input
      const result = selectRequests(
        state.requests,
        {
          term: search ?? '',
          source: source ?? 'all',
          category: resource ?? 'all',
          hasError: errorsOnly ?? false
        },
        state.https.startedAt
      )
      return page(
        result.filter(
          (item) =>
            (!method || item.method === method.toUpperCase()) &&
            (status === undefined || item.status === status) &&
            (!ruleId || item.ruleId === ruleId || item.ruleIds?.includes(ruleId))
        ),
        call.input
      )
    }
    case 'request_detail': {
      const { id, body, offset = 0, maxChars = 8192 } = call.input
      const {
        requestBody,
        responseBody,
        requestHeaders,
        responseHeaders,
        responseTrailers,
        trailerOmitted,
        requestOmitted,
        responseOmitted,
        destination,
        changeNote
      } = await workbench.detail(id, body ?? 'none')
      const preview = (text: string) => {
        const start = Math.min(offset, text.length)
        let end = Math.min(start + maxChars, text.length)
        // 续读位置与 JS 字符串索引一致，不在 emoji 的代理对中间分段。
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end += end === start + 1 ? 1 : -1
        const truncated = end < text.length
        return {
          text: text.slice(start, end),
          totalChars: text.length,
          offset: start,
          nextOffset: truncated ? end : undefined,
          truncated
        }
      }
      return {
        request: state.requests.find((item) => item.id === id),
        requestHeaders,
        responseHeaders,
        responseTrailers,
        trailerOmitted,
        requestOmitted,
        responseOmitted,
        destination,
        changeNote,
        requestBody: body === 'both' || body === 'request' ? preview(requestBody) : undefined,
        responseBody: body === 'both' || body === 'response' ? preview(responseBody) : undefined
      }
    }
    case 'response_edits':
      return state.responseEdits.map(({ key, fields }) => ({ key, paths: fields.map((field) => field.path) }))
    case 'mobile_status': {
      const { addresses, mobile, target } = state
      return {
        addresses,
        mobile: mobile ? { origin: mobile.origin, isPaired: mobile.isPaired } : null,
        isLocal: !!target?.isLocal
      }
    }
    default:
      throw problem('UNKNOWN_TOOL', '无效的读取操作。')
  }
}
export { summary, query, version }
