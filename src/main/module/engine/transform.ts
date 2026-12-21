/** 报文改写按阶段执行。只有命中正文操作时才解压并读取完整报文。 */
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http'
import { replaceText } from './replace'
import { invokeHook } from './script'
import { pipeData } from './plugin'
import { isUtf8 } from 'node:buffer'
import { promisify } from 'node:util'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import { limit } from '@/config/limit'
import { merge, readObject } from './fields'
import type { Plan } from './match'

type Side = 'req' | 'res'
const decompress = { gzip: promisify(gunzip), deflate: promisify(inflate), br: promisify(brotliDecompress) }
const decodeBytes = async (bytes: Buffer, headers: OutgoingHttpHeaders) => {
  const encoding = String(headers['content-encoding'] ?? 'identity').toLowerCase()
  if (!encoding || encoding === 'identity' || !bytes.length) return bytes
  if (!Object.hasOwn(decompress, encoding)) throw new Error('暂不支持此压缩格式')
  return decompress[encoding as keyof typeof decompress](bytes, { maxOutputLength: limit.downloadBytes })
}
const decode = async (bytes: Buffer, headers: OutgoingHttpHeaders) =>
  (await decodeBytes(bytes, headers)).toString()
const readBuffer = async (source: AsyncIterable<Buffer>, max: number) => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of source) {
    size += part.length
    if (size > max) throw new RangeError('报文超过修改上限')
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}
const matches = (plan: Plan, side: Side, type: string) => {
  return plan.actions.filter((op) => {
    if (op.type === 'pipe') {
      const hooks = op.hook?.native?.hooks
      return hooks
        ? hooks.has(side + 'Read') || hooks.has(side + 'Write')
        : !type || /text|json|javascript|xml|form-urlencoded/i.test(type)
    }
    if (op.type === 'delete') return op.value.startsWith(side + 'Body.')
    if (['Merge', 'Replace', 'Prepend', 'Append'].some((s) => op.type === side + s)) return true
    if (side === 'req') return false
    const mode = /^(html|js|css)(Prepend|Append)$/.exec(op.type)?.[1]
    return (
      mode &&
      (type.includes('html') ||
        (mode === 'js' && type.includes('javascript')) ||
        (mode === 'css' && type.includes('css')))
    )
  })
}
const needsBody = (plan: Plan, side: Side, type = '') => matches(plan, side, type).length > 0
/** 按最终 MIME 类型选择正文，HTML 中的 CSS 和 JS 需要各自的标签。 */
const responseBody = (plan: Plan, type: string) => {
  const get = (name: string) => plan.actions.find((op) => op.type === name)?.value
  const parts = [get('resBody')]
  const mime = type.toLowerCase().split(';', 1)[0]
  if (mime.includes('html')) {
    const css = get('cssBody')
    const js = get('jsBody')
    if (css !== undefined) parts.push('<style>' + css + '</style>')
    parts.push(get('htmlBody'))
    if (js !== undefined) parts.push('<script>' + js + '</script>')
  } else if (mime.includes('javascript')) parts.push(get('jsBody'))
  else if (mime.includes('css')) parts.push(get('cssBody'))
  const values = parts.filter((value) => value !== undefined)
  return values.length ? values.join('\r\n') : undefined
}
const transform = async (
  data: Buffer,
  headers: IncomingHttpHeaders | OutgoingHttpHeaders,
  plan: Plan,
  side: Side,
  tag?: string
): Promise<Buffer> => {
  const mime = String(headers['content-type'] ?? '').toLowerCase()
  const steps = matches(plan, side, mime)
  const actions = steps.filter((op) => op.type !== 'pipe' || !op.hook?.native)
  if (actions.length !== steps.length) {
    const input = await pipeData(plan, side + 'Read', await decodeBytes(data, headers))
    const modified =
      actions.length || tag
        ? await transform(
            input,
            { ...headers, 'content-encoding': 'identity' },
            { ...plan, actions: plan.actions.filter((op) => op.type !== 'pipe') },
            side,
            tag
          )
        : input
    return pipeData(plan, side + 'Write', modified)
  }
  if (!actions.length && !tag) return data
  if (
    !mime &&
    !tag &&
    actions.every((action) => action.type === 'pipe') &&
    (!isUtf8(data) || data.includes(0))
  )
    return data
  let text = await decode(data, headers)
  for (const action of actions.reverse()) {
    const { type, value } = action
    if (type === 'pipe') {
      const output = await invokeHook(plan, action, { phase: side, body: text })
      if (output !== null && typeof output !== 'string') throw new Error('管道需要返回文本')
      if (typeof output === 'string') text = output
    } else if (type.endsWith('Replace')) {
      for (const [before, after] of Object.entries(readObject(value))) {
        text = replaceText(text, before, String(after))
      }
    } else if (type.endsWith('Merge') || type === 'delete') {
      const form = mime.includes('x-www-form-urlencoded')
      const jsonp = /^(\s*[\w.$]+\s*\()([\s\S]+)(\)\s*;?\s*)$/.exec(text)
      const object = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(jsonp?.[2] ?? text)
      if (!object || typeof object !== 'object') throw new Error('需要 JSON 对象或表单')
      if (type === 'delete') {
        const path = value.split('.').slice(1)
        const leaf = path.pop()!
        let current = object
        for (const name of path) current = current && Object.hasOwn(current, name) ? current[name] : undefined
        if (current && typeof current === 'object') delete current[leaf]
      } else merge(object, readObject(value))
      text = form
        ? new URLSearchParams(object).toString()
        : (jsonp?.[1] ?? '') + JSON.stringify(object) + (jsonp?.[3] ?? '')
    } else {
      const fragment =
        mime.includes('html') && type.startsWith('js')
          ? '<script>' + value + '</script>'
          : mime.includes('html') && type.startsWith('css')
            ? '<style>' + value + '</style>'
            : value
      text = type.endsWith('Prepend') ? fragment + text : text + fragment
    }
    if (text.length > limit.downloadBytes) throw new RangeError('改写结果过大')
  }
  if (tag) {
    const index = mime.includes('html')
      ? (/<head\b[^>]*>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text))
      : /^(?:#![^\n]*\n)?\s*(['"])use strict\1\s*;/.exec(text)
    const offset = index ? index.index + index[0].length : 0
    text = text.slice(0, offset) + tag + text.slice(offset)
  }
  return Buffer.from(text)
}
export { transform, readBuffer, needsBody, decode, decodeBytes, responseBody }
