/** 将代理、调试浏览器和手机收到的字节转成同一种有界预览，不重新请求资源。 */
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib'
import { limit } from '@/config/limit'
import type { PreviewSource } from '@/type/traffic'

const imageType = /^image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i
const mimeOf = (type: string) => type.split(';', 1)[0].trim().toLowerCase()
const previewCapacity = (type = '') => {
  const mime = mimeOf(type)
  if (/^(?:audio|video|font)\//.test(mime)) return 0
  return limit.previewBytes
}

/** 仅允许浏览器支持的栅格格式进入 img，SVG、HTML 等始终按文本展示。 */
const raster = (data: Buffer) => {
  if (data.length < 6) return
  const header = data.toString('latin1', 0, 16)
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(header)) return 'image/gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  if (/^ftypavi[fs]/.test(header.slice(4))) return 'image/avif'
  if (header.startsWith('BM')) return 'image/bmp'
  if (header.startsWith('\0\0\x01\0')) return 'image/x-icon'
}

const decoders = new Map<string, (data: Buffer, options: { maxOutputLength: number }) => Buffer>([
  ['br', brotliDecompressSync],
  ['gzip', gunzipSync],
  ['x-gzip', gunzipSync],
  ['deflate', inflateSync],
  ['zstd', zstdDecompressSync]
])

const readPreview = (source: Buffer, type = '', encoding = 'identity'): PreviewSource => {
  if (!source.length) return ''
  const max = previewCapacity(type)
  if (!max) return { reason: 'binary' }
  if (source.length > max) return { reason: 'large' }
  let data = source
  try {
    for (const token of encoding.toLowerCase().split(',').reverse()) {
      const name = token.trim()
      if (!name || name === 'identity') continue
      const decode = decoders.get(name)
      if (!decode) return { reason: 'encoding' }
      data = decode(data, { maxOutputLength: max })
    }
  } catch (error) {
    return { reason: error instanceof RangeError ? 'large' : 'encoding' }
  }
  const mime = mimeOf(type)
  const declared = imageType.test(mime)
  if (declared || !mime || mime === 'application/octet-stream') {
    const kind = raster(data)
    if (kind) return { image: 'data:' + kind + ';base64,' + data.toString('base64') }
    if (declared) return { reason: 'encoding' }
  }
  const charset = /;\s*charset\s*=\s*["']?([-\w.]+)/i.exec(type)?.[1] ?? 'utf-8'
  try {
    const value = new TextDecoder(charset, { fatal: true }).decode(data)
    if (/[\x00-\x08\x0b\x0e-\x1f]/.test(value)) return { reason: 'binary' }
    if (
      !/^(text\/)|json|javascript|xml|x-www-form-urlencoded|ecmascript/i.test(mime) &&
      !/^\s*[[{"]/.test(value)
    )
      return { reason: 'binary' }
    return value
  } catch {
    return { reason: /^text\/|json|javascript|xml/i.test(mime) ? 'encoding' : 'binary' }
  }
}
export { readPreview, previewCapacity }
