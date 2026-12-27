/** 工作台和弹窗共用 Tab 缩进，页面切换和搜索只响应主界面。 */
import { onBeforeUnmount, onMounted } from 'vue'
import { menu } from '@/renderer/tool/menu'
import { indent } from '@/renderer/tool/indent'
import { workbench } from '@/renderer/store/workbench'
import { useTheme } from './use-theme'

/** 在工作台存续期间注册快捷键。 */
const useKeyboard = () => {
  const { toggleTheme } = useTheme()
  const handleKeyDown = (event: KeyboardEvent) => {
    if (menu.value) return
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      indent(event.target, event.shiftKey)
      return
    }
    if (document.querySelector('dialog[open]')) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '1') {
      event.preventDefault()
      workbench.selectTab('rules')
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '2') {
      event.preventDefault()
      workbench.selectTab('network')
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '3') {
      event.preventDefault()
      workbench.selectTab('console')
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '4') {
      event.preventDefault()
      workbench.selectTab('browser')
      if (!workbench.state.value?.managed) {
        void workbench.run({ kind: 'managed', action: 'open', engine: 'embedded' })
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '5') {
      event.preventDefault()
      workbench.selectTab('mobile')
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'l') {
      event.preventDefault()
      toggleTheme()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      const { value: tab } = workbench.tab
      const id = tab === 'network' ? 'request' : tab === 'console' ? 'console' : 'rule'
      document.querySelector<HTMLInputElement>('#' + id + '-search')?.focus()
    }
  }
  onMounted(() => document.addEventListener('keydown', handleKeyDown))
  onBeforeUnmount(() => document.removeEventListener('keydown', handleKeyDown))
}

export { useKeyboard }
