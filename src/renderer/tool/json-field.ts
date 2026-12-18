/** 只在点击字段时读取对应词项，保留重复键的位置、长整数和转义字符。入参来自已验证的 JSON。 */
const endOfString = (text: string, from: number) => {
  const special = /["\\]/g
  special.lastIndex = from + 1
  while (special.exec(text)?.[0] === '\\') special.lastIndex++
  return special.lastIndex || text.length
}

const endOfValue = (text: string, from: number) => {
  const first = text[from]
  if (first === '"') return endOfString(text, from)
  if (first !== '{' && first !== '[') {
    const scalar = /[^\s,\]}]+/y
    scalar.lastIndex = from
    return scalar.exec(text) ? scalar.lastIndex : from
  }
  // 复制对象或数组时才扫描末尾，忽略字符串里的括号和转义引号。
  const delimiters = /["{}\[\]]/g
  delimiters.lastIndex = from + 1
  let depth = 1
  let token: RegExpExecArray | null
  while ((token = delimiters.exec(text))) {
    if (token[0] === '"') delimiters.lastIndex = endOfString(text, token.index)
    else if (token[0] === '{' || token[0] === '[') depth++
    else if (!--depth) return delimiters.lastIndex
  }
  return from
}

const jsonField = (text: string, offset: number) => {
  if (!Number.isInteger(offset) || offset < 0 || offset >= text.length) return
  let valueAt = offset
  let name: string | undefined
  if (text[offset] === '"') {
    const end = endOfString(text, offset)
    const separator = /\s*:\s*/y
    separator.lastIndex = end
    if (separator.exec(text)) {
      try {
        name = JSON.parse(text.slice(offset, end)) as string
      } catch {
        return
      }
      valueAt = separator.lastIndex
    }
  }
  const read = () => {
    const value = text.slice(valueAt, endOfValue(text, valueAt))
    return value.startsWith('"') ? (JSON.parse(value) as string) : value
  }
  return { name, read }
}
export { jsonField }
