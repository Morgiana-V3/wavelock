/** 在表单、桌面桥接和磁盘边界使用同一份规则校验。 */
import type { NativeRow } from './native'
import { z } from 'zod'
import { limit } from '@/config/limit'
import { parsePattern, parseEndpoint, parseDestination, formatEndpoint } from './address'

/** 早期版本的内置示例用这个标记代替域名，读取时换成普通域名。 */
const oldDemo = { site: '@demo', scope: 'demo', host: 'demo.wavelock.test' }
const routeSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((path) => {
    if (!/^\/[^?#*\\\s]*(?:\*)?$/.test(path)) return false
    if (path.includes('*') && !path.endsWith('/*')) return false
    return Boolean(parsePattern('localhost' + path))
  }, '请填写有效的请求路径。')
  .transform((path) => new URL(path, 'http://localhost').pathname)

const siteSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === oldDemo.site) return oldDemo.host
    const pattern = parsePattern(value)
    if (pattern && pattern.pathname === '/') return pattern.site
    ctx.addIssue({ code: 'custom', message: '请输入域名或网址，不包含账号、查询参数或片段。' })
    return z.NEVER
  })

const endpointSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const endpoint = parseEndpoint(value)
    if (endpoint) return formatEndpoint(endpoint)
    ctx.addIssue({
      code: 'custom',
      message: '填写 IP 或主机名，可以带端口，例如 127.0.0.1:8080。需要改路径时请选择「URL 转发」。'
    })
    return z.NEVER
  })

/** 只允许把指定规则交给本机的 HTTP 代理，不能从导入文件配置带凭据的远端代理。 */
const viaSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (!value) return undefined
    const endpoint = parseEndpoint(value)
    if (endpoint?.port && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname))
      return formatEndpoint(endpoint)
    ctx.addIssue({ code: 'custom', message: '上游代理需为本机地址和端口，例如 127.0.0.1:7890。' })
    return z.NEVER
  })

const hostSchema = z
  .object({
    kind: z.literal('host'),
    address: endpointSchema,
    via: viaSchema.optional(),
    exclude: z
      .string()
      .trim()
      .max(512)
      .regex(/^[^#\s]*$/, '排除条件不能包含空格或 #。')
      .transform((path) => path || undefined)
      .optional(),
    localHttp: z.boolean().optional()
  })
  .superRefine((value, ctx) => {
    const endpoint = parseEndpoint(value.address)
    const local = endpoint && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
    if (value.localHttp && (!local || !endpoint.port))
      ctx.addIssue({ code: 'custom', path: ['address'], message: '本机 HTTP 模式需填写回环地址和端口。' })
    if (local && value.via)
      ctx.addIssue({ code: 'custom', path: ['via'], message: '本机服务直接连接，请清空上游代理。' })
  })

const destinationSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const url = parseDestination(value)
    if (url) return url.pathname === '/' ? url.origin : url.href
    ctx.addIssue({ code: 'custom', message: '请填写有效的目标网址，例如 http://localhost:5173/assets/。' })
    return z.NEVER
  })

const jsonSchema = z
  .string()
  .min(1)
  .max(limit.editBytes)
  .refine((text) => {
    try {
      JSON.parse(text)
      return new TextEncoder().encode(text).length <= limit.editBytes
    } catch {
      return false
    }
  }, '请输入有效的 JSON，最大 64 KB。')

const ruleSchema = z.object({
  id: z.string().uuid(),
  isEnabled: z.boolean(),
  site: siteSchema,
  includeChildren: z.boolean().optional(),
  method: z.enum(['*', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  path: routeSchema,
  action: z.discriminatedUnion('kind', [
    hostSchema,
    z.object({
      kind: z.literal('forward'),
      origin: destinationSchema,
      replacePrefix: z.boolean().optional()
    }),
    z.object({ kind: z.literal('observe') }),
    z.object({ kind: z.literal('skip') }),
    z.object({
      kind: z.literal('mock'),
      status: z
        .number()
        .int()
        .min(200)
        .max(599)
        .refine((status) => ![204, 205, 304].includes(status), '该状态码不能返回 JSON 正文。'),
      json: jsonSchema,
      delayMs: z.number().int().min(0).max(limit.delayMs)
    })
  ])
})

const profileName = z.string().trim().min(1).max(36)
const profileSchema = z.object({
  id: z.string().uuid(),
  name: profileName,
  rules: z.array(ruleSchema).max(limit.rules).default([]),
  ruleText: z.string().max(limit.settingsBytes).optional()
})
const portSchema = z.number().int().min(1024).max(65535)
const mutationSchema = z.union([
  z.object({
    kind: z.literal('editRules'),
    profileId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    text: z.string().max(limit.settingsBytes)
  }),
  z.object({ kind: z.literal('save'), rule: ruleSchema }),
  z.object({ kind: z.enum(['delete', 'toggle']), id: z.string().uuid() }),
  z.object({ kind: z.literal('importRules'), rules: z.array(ruleSchema).min(1).max(limit.rules) }),
  z.object({
    kind: z.literal('addLogRules'),
    sites: z
      .array(
        z
          .string()
          .max(300)
          .refine((site) => /[a-z]/i.test(site) && parsePattern(site)?.site === site && !site.includes('*'))
      )
      .min(1)
      .max(limit.rules)
  }),
  z.object({ kind: z.literal('createProfile'), name: profileName, isCopy: z.boolean() }),
  z.object({ kind: z.literal('renameProfile'), name: profileName }),
  z.object({ kind: z.enum(['selectProfile', 'deleteProfile']), id: z.string().uuid() }),
  z.object({
    kind: z.literal('configure'),
    port: portSchema,
    isRecordingAll: z.boolean(),
    isWatchingPages: z.boolean().optional()
  })
])

const settingsSchema = z
  .object({
    profiles: z.array(profileSchema).min(1).max(limit.profiles),
    activeId: z.string().uuid(),
    port: portSchema,
    isRecordingAll: z.boolean(),
    /** 自动抓取命中规则的网页日志，没有保存过时默认开启 */
    isWatchingPages: z.boolean().optional()
  })
  .refine(
    (value) =>
      value.profiles.some((item) => item.id === value.activeId) &&
      new Set(value.profiles.map((item) => item.id)).size === value.profiles.length &&
      new Set(value.profiles.map((item) => item.name)).size === value.profiles.length
  )

/** 旧版路径规则只用于首次读取，升级不会修改旧版文件。 */
const legacySchema = z.object({
  rules: z
    .array(
      z.object({
        scope: z.string(),
        rule: ruleSchema.omit({ site: true })
      })
    )
    .max(limit.rules)
})

export type Action = z.infer<typeof ruleSchema>['action']
export type Rule = Omit<z.infer<typeof ruleSchema>, 'action'> & {
  row?: NativeRow
  action: Action | { kind: 'native'; text: string }
}
export type Profile = Omit<z.infer<typeof profileSchema>, 'rules'> & { rules: Rule[] }
export type Mutation = z.infer<typeof mutationSchema>
export type Settings = Omit<z.infer<typeof settingsSchema>, 'profiles'> & { profiles: Profile[] }
export { ruleSchema, settingsSchema, mutationSchema, jsonSchema, oldDemo, legacySchema, portSchema }
