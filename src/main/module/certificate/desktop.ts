/** 桌面系统的证书操作，负责加密存储，以及用户主动选择的信任、查看和导出操作。 */
import { X509Certificate } from 'node:crypto'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage, shell } from 'electron'
import type { ExportFile } from '@/main/lib/export'
import { problem } from '@/main/lib/result'
import type { CertificatePlatform } from './service'

import { isTrusted, updateTrust } from './trust'
import { isTrustedOnMac, updateTrustOnMac } from './trust-mac'

const isMac = process.platform === 'darwin'
const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const createDesktopCertificate = (exportFile: ExportFile): CertificatePlatform => {
  const directory = app.getPath('userData')
  const getPath = (root: X509Certificate) =>
    join(directory, 'WAVELOCK-' + root.fingerprint256.replaceAll(':', '').slice(0, 16) + '.cer')
  const ensureVault = () => {
    if (!safeStorage.isEncryptionAvailable())
      throw problem('NO_VAULT', '系统加密存储不可用，未保存根证书密钥。')
  }
  return {
    path: join(directory, 'development-sites.json'),
    vault: {
      seal: (value) => {
        ensureVault()
        return safeStorage.encryptString(value)
      },
      open: (data) => {
        ensureVault()
        return safeStorage.decryptString(data)
      }
    },
    isTrusted: isMac ? isTrustedOnMac : isTrusted,
    updateTrust: isMac ? updateTrustOnMac : updateTrust,
    show: async (root) => {
      const path = getPath(root)
      try {
        await writeFile(path, root.raw, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      }
      if (!(await readFile(path)).equals(root.raw))
        throw problem('CERT_CHANGED', '公开证书文件与当前指纹不一致，请重新导出。')
      // 在 macOS 上打开证书会直接导入钥匙串，只在访达里显示，由用户决定。
      if (isMac) return shell.showItemInFolder(path)
      if (await shell.openPath(path))
        throw problem('CERT_VIEWER', '无法打开 Windows 证书查看器，请导出公开证书后手动安装。')
    },
    exportRoot: (root, destination) => exportFile(destination, root.raw),
    showManager: async () => {
      if (isMac) {
        // 钥匙串访问在不同版本的 macOS 里位置不同。
        for (const folder of ['/System/Applications/Utilities', '/System/Library/CoreServices/Applications'])
          if (!(await shell.openPath(folder + '/Keychain Access.app'))) return
        throw problem('CERT_MANAGER', '请在 macOS 中打开“钥匙串访问”。')
      }
      if (await shell.openPath(join(system, 'certmgr.msc')))
        throw problem('CERT_MANAGER', '请在 Windows 中打开“管理用户证书”。')
    },
    publicPath: getPath
  }
}
export { createDesktopCertificate }
