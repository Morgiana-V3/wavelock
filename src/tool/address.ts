/** 解析用户指定的开发页面，保留路径与查询，忽略浏览器片段以外的隐式变换。 */
import { limit } from '@/config/limit'

/** 只接受无内嵌账号的 HTTP(S) 网址，本机地址允许省略协议。 */
export const parseAddress = (input: string) => {
  const value = input.trim()
  if (!value || value.length > limit.urlChars || /[\s\\]/.test(value)) return null

  const hasProtocol = /^https?:\/\//i.test(value)
  const authority = value.replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0]
  if (!authority || authority.includes('@')) return null
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(value)
  const protocol = isLocal ? 'http://' : 'https://'
  const url = URL.parse(hasProtocol ? value : protocol + value)

  if (!url || url.username || url.password || !url.hostname) return null
  // URL 会把十进制整数或简写的 IPv4 地址转换到另一个用户没有明确填写的地址。
  if (/^[\d.]+$/.test(url.hostname) && authority.split(':')[0] !== url.hostname) return null
  if (!hasProtocol && !isLocal && !url.hostname.includes('.')) return null
  if (!hasProtocol && /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null
  return url
}

/** 只把明确的回环主机视为可转发的开发源。 */
export const isLoopback = (url: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)

/** 只替换来源，避免把双斜杠路径当成目标主机。 */
export const changeOrigin = (source: URL, origin: string) => {
  const target = new URL(origin)
  target.pathname = source.pathname
  target.search = source.search
  return target
}
