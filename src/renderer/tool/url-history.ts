/** 地址栏打开过的网址，最近的在前，重启软件后仍保留。手机和调试浏览器各存一份。 */
type HistoryKind = 'phone' | 'browser'

const maxCount = 10
const getKey = (kind: HistoryKind) => 'wavelock-' + kind + '-history'

const readHistory = (kind: HistoryKind): string[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(getKey(kind)) ?? '[]')
    return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string').slice(0, maxCount) : []
  } catch {
    return []
  }
}

/** 重复打开的网址移到最前，不重复记录。 */
const addHistory = (kind: HistoryKind, url: string) => {
  const next = [url, ...readHistory(kind).filter((item) => item !== url)].slice(0, maxCount)
  try {
    localStorage.setItem(getKey(kind), JSON.stringify(next))
  } catch {
    // 存储不可用时只是不记录，不影响打开网页。
  }
}

export { addHistory, readHistory }
