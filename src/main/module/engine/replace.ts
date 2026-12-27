/** 正文、路径、请求头共用有时间和大小限制的替换操作。 */
import { Script } from 'node:vm'
import { limit } from '@/config/limit'

// 正则只解析表达式和捕获组。固定代码在执行前编译，替换内容始终按数据处理。
const replaceExpression = new Script(String.raw`
  let size = text.length
  const pattern = new RegExp(source, flags)
  text.replace(pattern, (match, ...args) => {
    const result = replacement.replace(/\$(\d|&|\$)/g, (_, n) =>
      n === '$' ? '$' : n === '&' || n === '0' ? match :
      Number(n) <= args.length - (typeof args.at(-1) === 'object' ? 3 : 2) ? (args[Number(n)-1] ?? '') : ''
    )
    size += result.length - match.length
    if (size > max) throw new RangeError('替换结果过大')
    return result
  })
`)

const replaceText = (
  text: string,
  before: string,
  after: string,
  all = true,
  max: number = limit.downloadBytes
) => {
  if (!before) return text
  const regex = /^\/(.{1,1024})\/([giums]*)$/.exec(before)
  if (regex) {
    return replaceExpression.runInNewContext(
      { text, source: regex[1], flags: regex[2], replacement: after, max },
      { timeout: limit.ruleMs }
    ) as string
  }
  if (!all) {
    const result = text.replace(before, () => after)
    if (result.length > max) throw new RangeError('替换结果过大')
    return result
  }
  let count = 0
  for (let index = text.indexOf(before); index >= 0; index = text.indexOf(before, index + before.length))
    count++
  if (text.length + count * (after.length - before.length) > max) throw new RangeError('替换结果过大')
  return text.replaceAll(before, () => after)
}
export { replaceText }
