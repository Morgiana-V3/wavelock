/** 确保 Electron 二进制已解压。electron-vite 直接读取 path.txt，缺失时会报 "Electron uninstall"。 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronDir = join(root, 'node_modules', 'electron')
const pathFile = join(electronDir, 'path.txt')

const isInstalled = () => {
  if (!existsSync(pathFile)) return false
  const executable = readFileSync(pathFile, 'utf8').trim()
  return Boolean(executable) && existsSync(join(electronDir, 'dist', executable))
}

if (!existsSync(electronDir)) {
  console.error('[wavelock] 未找到 electron 依赖，请先运行 npm ci。')
  process.exit(1)
}

if (!isInstalled()) {
  console.log('[wavelock] 正在安装 Electron 二进制（优先使用本地缓存）...')
  let ok = false
  try {
    execFileSync(process.execPath, [join(electronDir, 'install.js')], { stdio: 'inherit' })
    ok = isInstalled()
  } catch {
    ok = false
  }
  if (!ok) {
    console.error('[wavelock] Electron 二进制安装失败，处理方式见 docs/faq.md「Electron uninstall」。')
    process.exit(1)
  }
}
