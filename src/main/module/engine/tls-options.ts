/** TLS 仅为当前连接加载材料。站点授权、域名验证和平台信任链独立于规则。 */
import { isIP } from 'node:net'
import { createSecureContext, getCiphers, type ConnectionOptions } from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { readAsset } from './disk'
import { readObject } from './fields'
import { invokeHook } from './script'
import type { Plan } from './match'

const suites = new Set(
  getCiphers().filter((name) => /^(?:tls_|ecdhe-|dhe-)/.test(name) && /(?:gcm|chacha20|ccm)/.test(name))
)
const material = async (root: string | undefined, path: unknown, kind: 'cert' | 'key' | 'pfx') => {
  if (typeof path !== 'string' || !path) throw new Error('需要选择 TLS 材料文件')
  return (await readAsset(root, path, '', kind)).data
}
const tlsOptions = async (values: string[], root?: string) => {
  const options: ConnectionOptions = {}
  const fields: Record<string, unknown> = Object.create(null)
  for (const value of values.slice().reverse()) {
    const source =
      /\.json$/i.test(value) && !value.includes('=')
        ? (await readAsset(root, value, '', 'config')).data.toString()
        : value
    const parsed = /^\s*\{/.test(source) || source.includes('=') ? readObject(source) : { ciphers: source }
    for (const [key, field] of Object.entries(parsed)) {
      if (
        ![
          'ciphers',
          'minVersion',
          'maxVersion',
          'servername',
          'key',
          'cert',
          'pfx',
          'passphrase',
          'ca'
        ].includes(key)
      )
        throw new Error('不支持的 TLS 参数')
      fields[key] = field
    }
  }
  for (const key of ['minVersion', 'maxVersion'] as const) {
    const v = fields[key]
    if (v === undefined) continue
    if (v !== 'TLSv1.2' && v !== 'TLSv1.3') throw new Error('TLS 版本无效')
    options[key] = v
  }
  if (fields.ciphers !== undefined) {
    const ciphers = String(fields.ciphers)
    if (!ciphers.split(':').every((name) => suites.has(name.toLowerCase())))
      throw new Error('无效的 TLS 套件')
    options.ciphers = ciphers
  }
  if (fields.servername !== undefined) {
    const host = String(fields.servername)
    if (isIP(host) || !/^[\w.-]{1,253}$/.test(host)) throw new Error('SNI 主机名无效')
    options.servername = host
  }
  if (fields.cert || fields.key) {
    options.cert = await material(root, fields.cert, 'cert')
    options.key = await material(root, fields.key, 'key')
  }
  if (fields.pfx) options.pfx = await material(root, fields.pfx, 'pfx')
  if (fields.ca) options.ca = await material(root, fields.ca, 'cert')
  if (typeof fields.passphrase === 'string') options.passphrase = fields.passphrase
  return options
}

const selectIdentity = async (plan: Plan, hostname: string, root?: string) => {
  const action = plan.actions.find((op) => op.type === 'sniCallback')
  if (!action) return
  const result = await invokeHook(plan, action, { phase: 'sni' }, hostname)
  if (result == null || typeof result === 'boolean') return
  if (!result || typeof result !== 'object' || !('cert' in result) || !('key' in result))
    throw new Error('证书插件返回值无效')
  const pem = (input: unknown, kind: 'key' | 'cert') =>
    action.hook?.native && typeof input === 'string' && input.startsWith('-----BEGIN ')
      ? Buffer.from(input)
      : material(root, input, kind)
  const cert = await pem(result.cert, 'cert')
  const leaf = new X509Certificate(cert)
  if (
    !leaf.checkHost(hostname) ||
    Date.parse(leaf.validFrom) > Date.now() ||
    Date.parse(leaf.validTo) <= Date.now()
  )
    throw new Error('证书与当前站点不匹配或不在有效期内')
  const key = await pem(result.key, 'key')
  try {
    return createSecureContext({ cert, key, minVersion: 'TLSv1.2' })
  } finally {
    key.fill(0)
  }
}
export { tlsOptions, selectIdentity }
