/** 仅替换需遮盖的 JSON 片段。保留原间距、重复键、指数写法和超过安全整数范围的 ID。 */
import { visit } from 'jsonc-parser'
import { hidden, privateName } from '@/tool/sensitive'

const maskJson = (text: string, maskString: (value: string) => string) => {
  const parts: string[] = []
  let start = 0
  let key = ''
  let depth = 0
  let cover = 0
  const replace = (offset: number, end: number, value: string) => {
    parts.push(text.slice(start, offset), JSON.stringify(value))
    start = end
  }
  const begin = (offset: number) => {
    if (depth) depth++
    else if (privateName.test(key)) {
      cover = offset
      depth = 1
    }
    key = ''
  }
  const end = (offset: number) => {
    if (depth && --depth === 0) replace(cover, offset + 1, hidden)
    key = ''
  }
  visit(
    text,
    {
      onArrayBegin: begin,
      onObjectBegin: begin,
      onArrayEnd: end,
      onObjectEnd: end,
      onObjectProperty: (name) => {
        key = name
      },
      onLiteralValue: (value: unknown, offset, length) => {
        if (depth) return
        const isCode = key.toLowerCase() === 'code' && typeof value === 'number' && value >= 0 && value < 1000
        if (!isCode && privateName.test(key)) replace(offset, offset + length, hidden)
        else if (typeof value === 'string') {
          const safe = maskString(value)
          if (safe !== value) replace(offset, offset + length, safe)
        }
        key = ''
      },
      onError: () => {
        throw new Error('INVALID_JSON')
      }
    },
    { disallowComments: true, allowTrailingComma: false }
  )
  return start ? parts.join('') + text.slice(start) : text
}
export { maskJson }
