/** 只管理当前用户对本机生成的单张公有证书的信任。脚本固定，外部数据不参与拼接。 */
import { execFile } from 'node:child_process'
import type { X509Certificate } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type { CertificatePlatform } from './service'

type Action = 'check' | 'install' | 'remove'
const execute = promisify(execFile)
const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const powershell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const manageStore = String.raw`
$ErrorActionPreference = 'Stop'
$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
try {
  $mode = [System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly
  if ($env:WAVELOCK_ACTION -in 'install','remove') {
    $mode = [System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite
  }
  $store.Open($mode)
  $matchesById = $store.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,$env:WAVELOCK_ID,$false)
  $match = $null
  foreach ($item in $matchesById) {
    if ([Convert]::ToBase64String($item.RawData) -ceq $env:WAVELOCK_PUBLIC_CERT) {
      $match = $item
      break
    }
  }

  if ($env:WAVELOCK_ACTION -eq 'install' -and !$match) {
    $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($env:WAVELOCK_PUBLIC_CERT))
    try {
      if ($cert.HasPrivateKey -or $cert.Thumbprint -ne $env:WAVELOCK_ID -or $cert.Subject -notmatch '^CN=WAVELOCK Dev [0-9a-f]{12}$') {
        throw 'Invalid local development certificate'
      }
      $store.Add($cert)
      [Console]::Write('updated')
    } finally { $cert.Dispose() }
  } elseif ($env:WAVELOCK_ACTION -eq 'remove' -and $match) {
    $store.Remove($match)
    [Console]::Write('updated')
  } elseif ($match) {
    [Console]::Write('trusted')
  } else {
    [Console]::Write('absent')
  }
} finally {
  $store.Close()
}
`

/** 不请求管理员权限。保留 Windows 的信任确认，完成后由证书服务重新打开证书库复查。 */
const runStore = async (root: X509Certificate, action: Action, signal?: AbortSignal) => {
  if (process.platform !== 'win32') return null
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', manageStore], {
    signal,
    windowsHide: true,
    timeout: action === 'check' ? 10_000 : 120_000,
    maxBuffer: 16_384,
    env: {
      ...process.env,
      WAVELOCK_ACTION: action,
      WAVELOCK_ID: root.fingerprint.replaceAll(':', ''),
      WAVELOCK_PUBLIC_CERT: root.raw.toString('base64')
    }
  })
  if (stdout.trim() === 'trusted') return true
  if (stdout.trim() === 'absent') return false
  return null
}

/** 读取匹配证书的信任状态。无法访问证书库时由调用方保留未知状态。 */
const isTrusted = (root: X509Certificate) => runStore(root, 'check')
/** 只提交指定证书的变更，调用方重新打开证书库确认结果。 */
const updateTrust: CertificatePlatform['updateTrust'] = async ({ root, isTrusted, signal }) => {
  await runStore(root, isTrusted ? 'install' : 'remove', signal)
}
export { isTrusted, updateTrust }
