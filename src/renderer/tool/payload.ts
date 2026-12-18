/** 只处理已脱敏的显示文本。缩进基于词项，避免把长整数和重复字段再次序列化。 */
import type { PreviewReason } from '@/type/traffic'
import { limit } from '@/config/limit'

const prettyJson = (text: string, allowScalar = false) => {
  let source = text.trim()
  if (!source || (!allowScalar && !/^[\[{"\uFEFF]/.test(source))) return
  try {
    // 有些接口会把整个 JSON 文档再编码成字符串，原文视图始终保留外层引号。
    for (let depth = 0; depth < 3; depth++) {
      const value: unknown = JSON.parse(source)
      if (typeof value !== 'string' || !/^\s*[\[{"\uFEFF]/.test(value) || depth === 2) break
      source = value.trim()
    }
  } catch {
    return
  }
  if (!/^[\[{]/.test(source)) return allowScalar ? source : undefined

  const fragments: string[] = []
  let indent = 0
  let output = ''
  let written = 0
  let previous = ''
  const newline = () => '\n' + '  '.repeat(Math.min(indent, 32))
  // 字符串体可能有数 MB。分步查找结束引号，避免超长正则回溯。
  const tokens = /"|[{}\[\],:]|[^\s"{}\[\],:]+/g
  const quotes = /["\\]/g
  let match: RegExpExecArray | null
  while ((match = tokens.exec(source))) {
    let token = match[0]
    if (token === '"') {
      quotes.lastIndex = tokens.lastIndex
      while (quotes.exec(source)?.[0] === '\\') quotes.lastIndex++
      tokens.lastIndex = quotes.lastIndex
      token = source.slice(match.index, tokens.lastIndex)
    }
    const closing = token === '}' || token === ']'
    const opening = previous === '{' || previous === '['
    if (closing) indent--
    if ((opening && !closing) || (closing && !opening) || previous === ',') output += newline()
    if (previous === ':') output += ' '
    output += token
    if (token === '{' || token === '[') indent++
    previous = token
    if (output.length >= 16384) {
      written += output.length
      if (written > limit.previewBytes * 2) return
      fragments.push(output)
      output = ''
    }
  }
  return fragments.join('') + output
}

/** 尽量在换行处分段，遇到长行也保留完整的 UTF-16 代理对。 */
const pageOffsets = (text: string, length = 64 * 1024) => {
  const offsets = [0]
  let start = 0
  while (start + length < text.length) {
    const middle = start + Math.floor(length / 2)
    const line = text.slice(middle, start + length).lastIndexOf('\n')
    let end = line < 0 ? start + length : middle + line + 1
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
    start = end
    offsets.push(start)
  }
  return offsets
}

/** 只折叠末尾的内嵌映射，不处理普通 URL 或源文件中出现的字符串。 */
const splitSourceMap = (text: string) => {
  const found =
    /(?:^|\n)[ \t]*(?:\/\/[#@]|\/\*#)\s*sourceMappingURL=data:application\/json(?:;charset=[\w-]+)?;base64,[a-z0-9+/=]+(?:\s*\*\/)?\s*$/i.exec(
      text
    )
  if (!found) return { code: text, map: '' }
  return { code: text.slice(0, found.index), map: found[0].trim() }
}

const dataType = (mime: string) => {
  const value = mime.split(';', 1)[0].trim().toLowerCase()
  if (/javascript|ecmascript/.test(value)) return 'JS'
  if (value === 'application/x-www-form-urlencoded') return '表单'
  if (value === 'text/plain') return '文本'
  if (value.includes('json')) return 'JSON'
  if (value.includes('xml')) return value === 'image/svg+xml' ? 'SVG' : 'XML'
  return value.split('/')[1]?.toUpperCase() ?? ''
}

const hintFor = (reason: PreviewReason) => {
  const maximum = limit.previewBytes
  const descriptions = {
    large: '超过 ' + maximum / (1024 * 1024) + ' MB 预览上限',
    storage: '无法读取本次暂存的正文',
    encoding: '正文解码失败',
    unavailable: '浏览器未保留正文',
    binary: '暂不支持预览此格式',
    evicted: '较早的正文已释放',
    invalid: 'JSON 不完整，已隐藏敏感内容'
  }
  return descriptions[reason]
}
export { prettyJson, pageOffsets, splitSourceMap, dataType, hintFor }
