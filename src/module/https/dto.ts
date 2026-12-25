/** HTTPS 调试的桌面契约仅包含公开证书摘要。不会通过 IPC 传入证书或私钥。 */
import { z } from 'zod'
import { destinationSchema } from '@/module/export'
import { limit } from '@/config/limit'
import { getHttpsSite, httpsLimit, getLocalProject } from './site'

const siteSchema = z
  .string()
  .max(300)
  .refine((site) => getHttpsSite(site) === site)
const selection = z
  .array(siteSchema)
  .max(httpsLimit.sites)
  .refine((values) => new Set(values).size === values.length)
const certificateSchema = z.object({
  name: z.string(),
  /** 最近选择过的来源只用于快速填入，不代表本次已启用。 */
  sites: z.array(siteSchema),
  isLegacy: z.boolean(),
  fingerprint: z.string(),
  expiresAt: z.number(),
  isTrusted: z.boolean().nullable()
})

const httpsCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('createRoot') }).strict(),
  z.object({ kind: z.literal('replaceRoot'), fingerprint: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('archiveDamagedCertificate') }),
  z.object({ kind: z.literal('installCertificate'), fingerprint: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('removeTrust'), fingerprint: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('showCertificate') }),
  z.object({ kind: z.literal('showCertificateManager') }),
  z.object({ kind: z.literal('exportCertificate'), destination: destinationSchema }),
  z.object({ kind: z.literal('checkCertificate') }),
  z.object({ kind: z.literal('removeCertificate'), fingerprint: z.string().min(1) }),
  z
    .object({
      kind: z.literal('enableHttps'),
      fingerprint: z.string().min(1),
      clientTrust: z.boolean(),
      /** 仅桌面开关主动保存，Agent 的单次授权不写入偏好。 */
      remember: z.boolean().optional(),
      project: z
        .string()
        .max(limit.urlChars)
        .refine((value) => Boolean(getLocalProject(value)))
        .optional(),
      followRules: z.boolean().optional(),
      sites: selection
    })
    .strict(),
  z.object({ kind: z.literal('disableHttps') })
])
type HttpsCommand = z.infer<typeof httpsCommand>
type CertificateInfo = z.infer<typeof certificateSchema>
type HttpsState = {
  certificate: CertificateInfo | null
  isDamaged: boolean
  /** 用户选择的证书来源，本地入口保留签发主机。 */
  followsRules: boolean
  manualSites: string[]
  selectedSites: string[]
  activeSites: string[]
  /** 只显示回环项目来源和浏览器访问入口。 */
  preview: { origin: string; target: string; url: string } | null
  startedAt: number | null
  isEnabled: boolean
  isStandby: boolean
  standbyProject?: string
  warning: string
  connections: number
}
export type { CertificateInfo, HttpsState, HttpsCommand }
export { httpsCommand, certificateSchema, siteSchema }
