/** 保留完整标头和正文，只处理大小上限与不可预览的二进制类型。 */
import { limit } from '@/config/limit'
import type { Fields, PreviewSource, PreviewReason } from '@/type/traffic'

const headerChars = 4096

const getHeaders = (fields: Fields) => {
  const result: Fields = {}
  for (const [name, value] of Object.entries(fields)) {
    result[name.toLowerCase()] = value.length > headerChars ? value.slice(0, headerChars) + '…' : value
  }
  return result
}

const address = (source: URL) => source.href.slice(0, limit.urlChars)

const reasons: Record<PreviewReason, string> = {
  large: '正文超过预览上限',
  unavailable: '浏览器未保留正文',
  binary: '此类型不提供正文预览',
  encoding: '无法解码正文',
  evicted: '已释放较早的正文预览',
  storage: '暂存正文读取失败'
}

type Preview = { body: PreviewSource; isJson?: boolean }

const textType = (type: string) =>
  !type || /^text\/|javascript|xml|json|ecmascript|x-www-form-urlencoded/.test(type)

const sanitize = (input: PreviewSource, mime: string): Preview => {
  if (typeof input !== 'string' || !input) return { body: input }
  if (Buffer.byteLength(input) > limit.previewBytes) return { body: { reason: 'large' } }
  const text = input.replace(/^\uFEFF/, '')
  const type = mime.toLowerCase()
  if (/^\s*[\[{"]/.test(text) || type.includes('json')) {
    try {
      JSON.parse(text)
      return { body: text, isJson: true }
    } catch {
      // 不是完整 JSON 时按普通文本继续处理。
    }
  }
  if (textType(type)) return { body: text }
  return { body: { reason: 'binary' } }
}

const describe = (body: PreviewSource) =>
  typeof body === 'string' ? body : 'image' in body ? '图片预览仅在工作台显示' : reasons[body.reason]
const getPreview = (body: PreviewSource, mime: string) => describe(sanitize(body, mime).body)

export { address, getHeaders, getPreview, sanitize, describe }
