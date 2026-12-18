/** 右键筛选与排序都只改变当前视图，保持采集顺序和导出数据不变。 */
import type { Traffic } from '@/type/traffic'

const columns = [
  { key: 'method', label: '方法', className: 'method' },
  { key: 'url', label: '请求地址', className: 'address' },
  { key: 'status', label: '状态', className: 'status' },
  { key: 'resource', label: '类型', className: 'resource' },
  { key: 'sizeBytes', label: '大小', className: 'size' },
  { key: 'durationMs', label: '耗时', className: 'duration' }
] as const
type Column = (typeof columns)[number]
type Sort = { key: Column['key']; direction: 1 | -1 }
type HostFilter = { hostname: string; exclude: boolean }

const byHost = (row: Traffic, filter: HostFilter) =>
  (URL.parse(row.url)?.hostname === filter.hostname) !== filter.exclude

/** 空状态、未完成的耗时和大小在两种顺序下都排最后。 */
const sortRows = (rows: Traffic[], sort?: Sort) => {
  if (!sort) return rows
  const { key, direction } = sort
  const waiting = (row: Traffic) =>
    row.status === null && (key === 'durationMs' || key === 'sizeBytes' || key === 'status')
  return rows.toSorted((a, b) => {
    const left = waiting(a) ? null : a[key]
    const right = waiting(b) ? null : b[key]
    if (left === right) return 0
    if (left === null) return 1
    if (right === null) return -1
    return (left < right ? -1 : 1) * direction
  })
}

const fieldText = (entries: [string, string][], params = false) =>
  params
    ? new URLSearchParams(entries).toString()
    : entries.map(([key, value]) => key + ': ' + value).join('\r\n')

/** 仅为已脱敏的读取请求生成 PowerShell 命令，不拼接身份标头或执行命令。 */
const curlFor = (row: Traffic) => {
  if (row.method !== 'GET' && row.method !== 'HEAD') return
  const url = URL.parse(row.url)
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return
  const address = url.href.replaceAll("'", "''")
  return `curl.exe --globoff${row.method === 'HEAD' ? ' --head' : ''} --url '${address}'`
}

export type { Column, Sort, HostFilter }
export { columns, byHost, sortRows, fieldText, curlFor }
