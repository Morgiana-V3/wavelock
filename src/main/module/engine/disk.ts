/** 只映射由桌面用户选择的资源目录，拒绝目录穿越、链接越界和私钥文件。 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { limit } from '@/config/limit'
const mime: Record<string, string> = {
  '.json': 'application/json',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.txt': 'text/plain',
  '.tpl': 'text/plain',
  '.raw': 'application/octet-stream',
  '.http': 'application/http',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}
const readAsset = async (
  root: string | undefined,
  value: string,
  rest: string,
  mode: 'file' | 'pac' | 'cert' | 'key' | 'pfx' | 'config' = 'file'
) => {
  if (!root) throw new Error('请先选择资源目录')
  const base = await realpath(root)
  const checkPath = (file: string) => {
    const name = relative(base, file)
    if (
      isAbsolute(name) ||
      name.startsWith('..') ||
      name.split(sep).some((p) => p.startsWith('.') || p.includes(':'))
    )
      throw new Error('超出资源目录')
    return file
  }
  const check = async (path: string) => checkPath(await realpath(checkPath(path)))
  if (/^[/\\]{2}/.test(value)) throw new Error('不支持网络路径')
  let file = await check(resolve(base, value))
  if ((await stat(file)).isDirectory()) {
    file = await check(resolve(file, '.' + ('/' + decodeURIComponent(rest)).replace(/\/+/g, '/')))
    if ((await stat(file)).isDirectory()) file = await check(resolve(file, 'index.html'))
  }
  const extension = extname(file).toLowerCase()
  const formats = {
    pac: ['.pac'],
    config: ['.json'],
    cert: ['.crt', '.pem', '.cer'],
    key: ['.pem', '.key'],
    pfx: ['.p12', '.pfx']
  }
  const type =
    mode === 'file' ? mime[extension] : formats[mode].includes(extension) && 'application/octet-stream'
  const info = await stat(file)
  if (!type || !info.isFile() || info.size > (mode === 'file' ? limit.downloadBytes : 512 * 1024))
    throw new Error('资源格式或大小不支持')
  return { data: await readFile(file), type }
}
const mimeOf = (path: string) => mime[extname(path).toLowerCase()]
export { readAsset, mimeOf }
