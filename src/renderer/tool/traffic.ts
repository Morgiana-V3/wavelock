/** 面向界面的请求查找、分组与格式化。 */
import type { Resource, Traffic } from '@/type/traffic'
import { getPath } from '@/tool/traffic'
import { ruleSchema, demoSite, createAction, type Rule, type Action } from '@/module/rule'

export const labels: Record<Resource, string> = {
  api: '接口',
  document: '文档',
  script: '脚本',
  style: '样式',
  image: '图片',
  ws: 'WS',
  other: '其他'
}
export { filters, createConditions, isHttpsRequest, selectRequests, isFailed } from '@/tool/traffic'
export type { Conditions, Filter } from '@/tool/traffic'

/** 保留高于 1 KiB 时的一位小数。 */
export const formatSize = (sizeBytes: number) => {
  if (sizeBytes < 1024) return sizeBytes + ' B'
  if (sizeBytes < 1024 ** 2) return (sizeBytes / 1024).toFixed(1) + ' KB'
  return (sizeBytes / 1024 ** 2).toFixed(1) + ' MB'
}

/** 按当前请求预填规则，避免将不必要的真实响应自动写入配置。 */
export const createDraft = (request?: Traffic, kind: Action['kind'] = 'host'): Rule => {
  const url = request && URL.parse(request.url)
  const isHost = kind === 'host'
  return {
    id: crypto.randomUUID(),
    site: request?.isDemo ? demoSite : ((isHost ? url?.host : url?.origin) ?? ''),
    method: isHost ? '*' : (ruleSchema.shape.method.safeParse(request?.method).data ?? '*'),
    path: request && !isHost ? getPath(request.url) : '/*',
    isEnabled: true,
    action: request && kind === 'forward' ? { kind, origin: '', replacePrefix: true } : createAction(kind)
  }
}
