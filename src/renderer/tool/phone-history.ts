/** 手机地址栏打开过的网址，最近的在前，重启软件后仍保留。 */
const STORAGE_KEY = 'wavelock-phone-history'
const maxCount = 10

const readHistory = (): string[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string').slice(0, maxCount) : []
  } catch {
    return []
  }
}

/** 重复打开的网址移到最前，不重复记录。 */
const addHistory = (url: string) => {
  const next = [url, ...readHistory().filter((item) => item !== url)].slice(0, maxCount)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 存储不可用时只是不记录，不影响打开网页。
  }
}

export { addHistory, readHistory }
