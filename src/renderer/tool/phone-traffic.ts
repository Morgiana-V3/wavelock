/** 把手机请求按时间排列，并插入用户在手机画面上的操作，方便看出每次操作引出了哪些请求。 */
import type { Traffic } from '@/type/traffic'
import { isPhoneRequest } from '@/tool/traffic'

type PhoneAction = { id: number; label: string; at: number }
type PhoneItem =
  | { kind: 'action'; key: string; action: PhoneAction; count: number }
  | { kind: 'row'; key: string; row: Traffic }

/** 网页采集与代理看到同一条请求时，两边开始时间的最大差距 */
const sameMs = 3000

/** 同步抓包和 USB 代理同时开启时，同一条请求会记录两次，保留能看到明文的那一条。 */
const pickPhoneRows = (requests: Traffic[]) => {
  const rows = requests.filter(isPhoneRequest)
  const pages = rows.filter((row) => row.source === 'usb')
  if (!pages.length || pages.length === rows.length) return rows
  const times = new Map<string, number[]>()
  const add = (key: string, at: number) => times.set(key, [...(times.get(key) ?? []), at])
  for (const row of pages) {
    add(row.method + ' ' + row.url, row.startedAt)
    const url = URL.parse(row.url)
    if (url?.protocol === 'https:') add('CONNECT ' + url.hostname, row.startedAt)
  }
  return rows.filter((row) => {
    if (row.source === 'usb') return true
    const key =
      row.method === 'CONNECT' ? 'CONNECT ' + URL.parse(row.url)?.hostname : row.method + ' ' + row.url
    return !times.get(key)?.some((at) => Math.abs(at - row.startedAt) <= sameMs)
  })
}

/** 没有引出请求的操作不显示，只保留最近一次，让用户知道操作已经发出。 */
const groupRows = (rows: Traffic[], actions: PhoneAction[]): PhoneItem[] => {
  const sorted = rows.toSorted((a, b) => a.startedAt - b.startedAt)
  const items: PhoneItem[] = []
  let at = 0
  const push = (row: Traffic) => items.push({ kind: 'row', key: row.id, row })
  actions.forEach((action, index) => {
    while (at < sorted.length && sorted[at].startedAt < action.at) push(sorted[at++])
    const next = actions[index + 1]
    let end = at
    while (end < sorted.length && (!next || sorted[end].startedAt < next.at)) end++
    if (end > at || !next) items.push({ kind: 'action', key: 'action-' + action.id, action, count: end - at })
    while (at < end) push(sorted[at++])
  })
  while (at < sorted.length) push(sorted[at++])
  return items
}

export type { PhoneAction, PhoneItem }
export { groupRows, pickPhoneRows }
