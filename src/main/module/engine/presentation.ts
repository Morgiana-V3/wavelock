/** 规则只可设置有限的颜色与字形，不接受任意 CSS。 */
import type { Traffic } from '@/type/traffic'
import type { Plan } from './match'
import { readObject } from './fields'

const rowStyle = (plan: Plan) => {
  const style: NonNullable<Traffic['style']> = {}
  for (const op of plan.actions) {
    if (op.type !== 'style') continue
    try {
      const fields = readObject(op.value)
      for (const name of ['color', 'bgColor'] as const) {
        const color = String(fields[name] ?? '').replace(/^@/, '#')
        if (/^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,24})$/i.test(color))
          style[name === 'color' ? 'color' : 'backgroundColor'] ??= color
      }
      if (fields.fontStyle === 'italic' || fields.fontStyle === 'normal' || fields.fontStyle === 'oblique')
        style.fontStyle ??= fields.fontStyle
      if (fields.fontStyle === 'bold' || fields.fontWeight === 'bold') style.fontWeight = 'bold'
    } catch {
      continue
    }
  }
  return Object.keys(style).length ? style : undefined
}
const locationPage = (value: string, url: URL, script: boolean) => {
  const raw = value.replace(/^(?:html|js|replace):/i, '').replaceAll('\\', '')
  const target = new URL(raw, url)
  if (!/^https?:$/.test(target.protocol) || target.username || target.password)
    throw new Error('跳转地址无效')
  target.hash = ''
  if (target.href === url.href) return
  const js = /^js:/i.test(value) || (script && !/^html:/i.test(value))
  const address = JSON.stringify(raw).replaceAll('<', '\\u003c')
  const code = /^replace:/i.test(value)
    ? 'window.location.replace(' + address + ');'
    : 'window.location.href = ' + address + ';'
  return {
    type: js ? 'application/javascript' : 'text/html',
    body: Buffer.from(js ? code : '<script>' + code + '</script>')
  }
}
export { rowStyle, locationPage }
