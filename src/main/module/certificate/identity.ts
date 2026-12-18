/** 电脑上的根证书与调试站点独立。签名密钥和本机选过的来源一起加密，仅在主进程签发短期站点证书。 */
import 'reflect-metadata'
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { z } from 'zod'
import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  X509CertificateGenerator
} from '@peculiar/x509'
import { httpsLimit, siteSchema } from '@/module/https'

type Vault = {
  seal: (value: string) => Buffer
  open: (data: Buffer) => string
}
type SiteIdentity = { site: string; cert: string; key: Buffer }

const text = z.string().min(1).max(16384)

const legacySchema = z.object({
  version: z.literal(1),
  root: text,
  leaves: z
    .array(z.object({ site: siteSchema, cert: text, encrypted: text }))
    .min(1)
    .max(httpsLimit.sites)
})
const authoritySchema = z
  .object({
    version: z.literal(2),
    root: text,
    signer: z
      .string()
      .min(1)
      .max(480 * 1024)
  })
  .strict()
const schema = z.discriminatedUnion('version', [legacySchema, authoritySchema])
const secretSchema = z.object({ site: siteSchema, pem: text, root: text, leaf: text })
const signingSchema = z
  .object({
    fingerprint: text,
    key: text,
    sites: z.array(siteSchema)
  })
  .strict()
type LegacyBundle = z.infer<typeof legacySchema>
type Authority = z.infer<typeof authoritySchema>
type Bundle = z.infer<typeof schema>
type SigningData = z.infer<typeof signingSchema>

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
const generateKeys = () =>
  crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']) as Promise<CryptoKeyPair>
const getName = (site: string) => new URL(site).hostname.replace(/^\[|\]$/g, '')
const dayMs = 86_400_000

/** 加密数据必须和公开证书配对。即使只剩根证书、尚未添加站点也检查完整性。 */
const readAuthority = (bundle: Authority, vault: Vault) => {
  const root = new X509Certificate(bundle.root)
  if (!root.ca || !/^CN=WAVELOCK Dev [0-9a-f]{12}$/.test(root.subject) || !root.verify(root.publicKey))
    throw new Error('调试根证书无效')
  const secret = signingSchema.parse(JSON.parse(vault.open(Buffer.from(bundle.signer, 'base64'))))
  if (secret.fingerprint !== root.fingerprint256) throw new Error('根证书指纹不匹配')
  const key = Buffer.from(secret.key, 'base64')
  try {
    const signer = createPrivateKey({ key, format: 'der', type: 'pkcs8' })
    if (!root.checkPrivateKey(signer)) throw new Error('调试根证书与密钥不匹配')
  } finally {
    key.fill(0)
  }
  return secret
}
const seal = (vault: Vault, secret: SigningData) => vault.seal(JSON.stringify(secret)).toString('base64')

/** 生成当前 Windows 用户专用的长期根证书，不接收站点或外部私钥。 */
const createRoot = async (vault: Vault): Promise<Authority> => {
  const keys = await generateKeys()
  const expiry = new Date()
  expiry.setUTCFullYear(expiry.getUTCFullYear() + httpsLimit.rootYears)
  const root = await X509CertificateGenerator.createSelfSigned({
    notBefore: new Date(Date.now() - 60_000),
    notAfter: expiry,
    name: 'CN=WAVELOCK Dev ' + randomBytes(6).toString('hex'),
    keys,
    signingAlgorithm: algorithm,
    extensions: [
      new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
      await SubjectKeyIdentifierExtension.create(keys.publicKey)
    ]
  })
  const certificate = root.toString('pem')
  const key = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey))
  try {
    const signer = seal(vault, {
      fingerprint: new X509Certificate(certificate).fingerprint256,
      key: key.toString('base64'),
      sites: []
    })
    return { version: 2, root: certificate, signer }
  } finally {
    key.fill(0)
  }
}

/** 记录工作台明确选中的来源，复用同一张根证书，不改变 Windows 信任。 */
const addSites = (bundle: Authority, vault: Vault, sites: string[]): Authority => {
  const secret = readAuthority(bundle, vault)
  secret.sites = [...new Set([...secret.sites, ...sites])]
  return authoritySchema.parse({ ...bundle, signer: seal(vault, secret) })
}

/** 每次开启和续期时为指定站点签发临时证书，私钥只交给当前代理。 */
const issue = async ({
  bundle,
  sites,
  vault,
  signal
}: {
  bundle: Bundle
  sites: string[]
  vault: Vault
  signal: AbortSignal
}) => {
  if (bundle.version === 1)
    return unlockLegacy(
      { ...bundle, leaves: bundle.leaves.filter((item) => sites.includes(item.site)) },
      vault
    )
  if (!sites.length) return []
  const secret = readAuthority(bundle, vault)
  if (sites.some((site) => !secret.sites.includes(site))) throw new Error('站点尚未加入本机调试范围')
  const root = new X509Certificate(bundle.root)
  const key = Buffer.from(secret.key, 'base64')
  const result: SiteIdentity[] = []
  try {
    const privateKey = await crypto.subtle.importKey('pkcs8', key, algorithm, false, ['sign'])
    key.fill(0)
    const publicKey = await crypto.subtle.importKey(
      'spki',
      root.publicKey.export({ format: 'der', type: 'spki' }),
      algorithm,
      true,
      ['verify']
    )
    const notAfter = new Date(Math.min(Date.parse(root.validTo), Date.now() + httpsLimit.leafDays * dayMs))
    for (const site of sites) {
      signal.throwIfAborted()
      const name = getName(site)
      const pair = await generateKeys()
      const leaf = await X509CertificateGenerator.create({
        notBefore: new Date(Date.now() - 60_000),
        notAfter,
        subject: 'CN=WAVELOCK Development Site',
        issuer: root.subject,
        publicKey: pair.publicKey,
        signingKey: privateKey,
        signingAlgorithm: algorithm,
        extensions: [
          new BasicConstraintsExtension(false, undefined, true),
          new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
          new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
          new SubjectAlternativeNameExtension([{ type: isIP(name) ? 'ip' : 'dns', value: name }]),
          await AuthorityKeyIdentifierExtension.create(publicKey),
          await SubjectKeyIdentifierExtension.create(pair.publicKey)
        ]
      })
      const cert = leaf.toString('pem')
      const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
      try {
        const privateSiteKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
        result.push({ site, cert, key: Buffer.from(privateSiteKey.export({ format: 'pem', type: 'pkcs8' })) })
      } finally {
        der.fill(0)
      }
    }
    return result
  } catch (error) {
    wipe(result)
    throw error
  } finally {
    key.fill(0)
  }
}

/** 读取本机曾选过的来源，同时兼容旧版仅保存各站点密钥的证书。 */
const getSites = (bundle: Bundle, vault: Vault) => {
  if (bundle.version === 2) return readAuthority(bundle, vault).sites
  wipe(unlockLegacy(bundle, vault))
  return bundle.leaves.map((item) => item.site)
}

/** 验证站点范围、签名和密钥配对。防止误用已改名、替换或从其他用户复制的材料。 */
const unlockLegacy = (bundle: LegacyBundle, vault: Vault): SiteIdentity[] => {
  const root = new X509Certificate(bundle.root)
  if (!root.ca || !/^CN=WAVELOCK Dev [0-9a-f]{12}$/.test(root.subject) || !root.verify(root.publicKey))
    throw new Error('开发证书无效')
  const result: SiteIdentity[] = []
  try {
    for (const item of bundle.leaves) {
      const certificate = new X509Certificate(item.cert)
      const secret = secretSchema.parse(JSON.parse(vault.open(Buffer.from(item.encrypted, 'base64'))))
      const host = getName(item.site)
      const validName = isIP(host)
        ? certificate.checkIP(host)
        : certificate.checkHost(host, { wildcards: false, subject: 'never' })
      if (
        secret.root !== root.fingerprint256 ||
        secret.leaf !== certificate.fingerprint256 ||
        secret.site !== item.site ||
        certificate.ca ||
        !validName ||
        !certificate.verify(root.publicKey) ||
        !certificate.checkIssued(root)
      ) {
        throw new Error('站点证书无效')
      }
      const der = Buffer.from(secret.pem, 'base64')
      try {
        const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
        if (!certificate.checkPrivateKey(privateKey)) throw new Error('证书与密钥不匹配')
        result.push({
          site: item.site,
          cert: item.cert,
          key: Buffer.from(privateKey.export({ format: 'pem', type: 'pkcs8' }))
        })
      } finally {
        der.fill(0)
      }
    }
    return result
  } catch (error) {
    wipe(result)
    throw error
  }
}

const wipe = (sites: SiteIdentity[]) => {
  for (const item of sites) item.key.fill(0)
}
export type { Vault, SiteIdentity, Bundle }
export { createRoot, addSites, getSites, issue, schema, wipe }
