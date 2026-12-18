/** 在测试构建副本中隔离证书操作，不修改真实 Windows 信任库。 */
import assert from 'node:assert/strict'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const createMemoryStore = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TestMemoryStore {
  [DllImport("crypt32.dll", SetLastError = true)]
  public static extern IntPtr CertOpenStore(IntPtr provider, uint encoding, IntPtr crypto, uint flags, IntPtr parameter);
  [DllImport("crypt32.dll", SetLastError = true)]
  public static extern bool CertCloseStore(IntPtr handle, uint flags);
}
'@
$handle=[TestMemoryStore]::CertOpenStore([IntPtr]2,0,[IntPtr]::Zero,0,[IntPtr]::Zero)
if($handle -eq [IntPtr]::Zero){ throw 'Memory store unavailable' }
$store=[System.Security.Cryptography.X509Certificates.X509Store]::new($handle)
[void][TestMemoryStore]::CertCloseStore($handle,0)
$file=$env:WAVELOCK_TEST_PUBLIC
if ([System.IO.File]::Exists($file)) {
  $saved=[System.Security.Cryptography.X509Certificates.X509Certificate2]::new([System.IO.File]::ReadAllBytes($file))
  $store.Add($saved)
  $saved.Dispose()
}
[System.IO.File]::AppendAllText($file+'.log',$env:WAVELOCK_ACTION+' ')
if ($env:WAVELOCK_ACTION -eq 'install' -and [System.IO.File]::Exists($file+'.decline')) {
  throw 'User cancelled in the test store'
}
`
const saveMemoryStore = String.raw`
  if($env:WAVELOCK_ACTION -in 'install','remove'){
    if($store.Certificates.Count -gt 0){
      [System.IO.File]::WriteAllBytes($file,$store.Certificates[0].RawData)
    }else{
      [System.IO.File]::Delete($file)
    }
  }
  $store.Close()
`

/** 如果生产脚本有变动，在启动任何安装动作之前直接失败。 */
const isolate = async (directory) => {
  const source = await readFile('out/main/index.js', 'utf8')
  const store =
    "$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')"
  assert.equal(source.split(store).length, 2)
  assert.equal(source.split('$store.Open($mode)').length, 2)
  assert.equal(source.split('$store.Close()').length, 2)
  const isolated = source
    .replace(store, () => createMemoryStore)
    .replace('$store.Open($mode)', '')
    .replace('$store.Close()', () => saveMemoryStore)
  assert.doesNotMatch(isolated, /CurrentUser|LocalMachine|Cert:\\|certutil|\$store\.Open\(/i)
  assert.match(isolated, /TestMemoryStore\]::CertOpenStore/)
  await cp('out', join(directory, 'out'), { recursive: true })
  await writeFile(join(directory, 'out/main/index.js'), isolated)
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ name: 'wavelock-preview-test', main: 'out/main/index.js' })
  )
}

export { isolate }
