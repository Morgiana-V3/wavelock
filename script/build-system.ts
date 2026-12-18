/** 用 Windows 自带的 .NET Framework 编译用户级代理守护程序。测试构建替换整个系统设置接口。 */
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'

const buildSystemProxy = (folder: string, testApi?: string) => {
  const output = resolve(folder, 'WAVELOCK.SystemProxy.exe')
  const source = resolve('src/main/module/system')
  const compiler = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  )
  mkdirSync(folder, { recursive: true })
  execFileSync(
    compiler,
    [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/codepage:65001',
      '/reference:System.Security.dll',
      '/out:' + output,
      join(source, 'Guard.cs'),
      testApi ?? join(source, 'WinInet.cs')
    ],
    { windowsHide: true, stdio: 'inherit' }
  )
  return output
}
export { buildSystemProxy }
