/** 只管理当前 macOS 用户对本机生成的单张公有证书的信任，不需要管理员权限。 */
import { execFile } from 'node:child_process'
import type { X509Certificate } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CertificatePlatform } from './service'

const keychain = join(homedir(), 'Library', 'Keychains', 'login.keychain-db')
const security = (args: string[], timeout: number, signal?: AbortSignal) =>
  promisify(execFile)('/usr/bin/security', args, { timeout, signal })

/** security 命令只接受文件，用完即删。 */
const withFile = async <T>(root: X509Certificate, action: (path: string) => Promise<T>) => {
  const folder = await mkdtemp(join(tmpdir(), 'wavelock-trust-'))
  try {
    const path = join(folder, 'root.pem')
    await writeFile(path, root.toString(), { mode: 0o600 })
    return await action(path)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** 按 HTTPS 用途验证证书。命令正常结束但验证不通过时为未信任，其他情况保留未知。 */
const isTrustedOnMac = (root: X509Certificate) =>
  withFile(root, async (path) => {
    try {
      await security(['verify-cert', '-c', path, '-p', 'ssl', '-l', '-L'], 10_000)
      return true
    } catch (error) {
      return error instanceof Error && 'code' in error && typeof error.code === 'number' ? false : null
    }
  })

/** 系统会弹窗要求输入登录密码。只信任 HTTPS 用途，完成后由证书服务重新检查。 */
const updateTrustOnMac: CertificatePlatform['updateTrust'] = ({ root, isTrusted, signal }) =>
  withFile(root, async (path) => {
    if (isTrusted) {
      await security(
        ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain, path],
        120_000,
        signal
      )
      return
    }
    await security(['remove-trusted-cert', path], 120_000, signal)
    const hash = root.fingerprint.replaceAll(':', '')
    await security(['delete-certificate', '-Z', hash, keychain], 30_000, signal)
  })

export { isTrustedOnMac, updateTrustOnMac }
