/** 流式统计完整传输大小，只为可预览的正文保留有界的字节副本。 */
import type { IncomingHttpHeaders } from 'node:http'
import { readPreview, previewCapacity } from '@/main/module/capture'
import type { Fields, PreviewSource } from '@/type/traffic'

const getFields = (headers: IncomingHttpHeaders): Fields =>
  Object.fromEntries(
    Object.entries(headers).flatMap(([key, value]) =>
      key.startsWith(':') || value === undefined
        ? []
        : [[key, Array.isArray(value) ? value.join('\n') : value]]
    )
  )

const createPreview = (headers: IncomingHttpHeaders) => {
  const chunks: Buffer[] = []
  const type = headers['content-type'] ?? ''
  const max = previewCapacity(type)
  let sizeBytes = 0
  const write = (chunk: Buffer) => {
    sizeBytes += chunk.length
    if (sizeBytes <= max) chunks.push(chunk)
    else chunks.length = 0
  }
  const read = (): PreviewSource => {
    if (!sizeBytes) return ''
    if (!max) return { reason: 'binary' }
    if (sizeBytes > max) return { reason: 'large' }
    return readPreview(Buffer.concat(chunks), type, headers['content-encoding'])
  }
  return {
    write,
    read,
    get sizeBytes() {
      return sizeBytes
    }
  }
}

export { createPreview, getFields }
