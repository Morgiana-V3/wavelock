/** 每次更新都会从主进程收到全新的请求对象。内容没变的沿用旧对象，列表只重画真正变化的行。 */
import type { Traffic } from '@/type/traffic'

const isSame = (a: Traffic, b: Traffic) => {
  const keys = Object.keys(b) as (keyof Traffic)[]
  if (keys.length !== Object.keys(a).length) return false
  return keys.every((key) => {
    const left = a[key]
    const right = b[key]
    if (left === right) return true
    if (typeof left !== 'object' || typeof right !== 'object') return false
    return JSON.stringify(left) === JSON.stringify(right)
  })
}

const keepRows = (previous: Traffic[], next: Traffic[]) => {
  const known = new Map(previous.map((item) => [item.id, item]))
  const rows = next.map((item) => {
    const old = known.get(item.id)
    return old && isSame(old, item) ? old : item
  })
  const isUnchanged = rows.length === previous.length && rows.every((item, index) => item === previous[index])
  return isUnchanged ? previous : rows
}

export { keepRows }
