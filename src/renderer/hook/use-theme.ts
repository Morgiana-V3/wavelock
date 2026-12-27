/** 管理亮色与暗色主题切换，持久化到本地存储并同步根节点属性。 */
import { ref } from 'vue'

type Theme = 'light' | 'dark'
const STORAGE_KEY = 'wavelock.theme'

const readInitial = (): Theme => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'dark' || saved === 'light') return saved
  } catch {
    // 忽略受限存储环境
  }
  return 'light'
}

const theme = ref<Theme>(readInitial())

const applyTheme = (value: Theme) => {
  theme.value = value
  document.documentElement.dataset.theme = value
  document.documentElement.style.colorScheme = value
  try {
    localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // 忽略受限存储环境
  }
}

applyTheme(theme.value)

const toggleTheme = () => {
  applyTheme(theme.value === 'dark' ? 'light' : 'dark')
}

const useTheme = () => ({
  theme,
  applyTheme,
  toggleTheme
})

export type { Theme }
export { useTheme }
