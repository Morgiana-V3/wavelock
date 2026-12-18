/** 工作台和弹窗共用 Tab 缩进，刷新、开发者工具和搜索只响应主界面。 */
import { onBeforeUnmount, onMounted } from 'vue'
import { menu } from '@/renderer/tool/menu'
import { isDevToolsKey } from '@/tool/shortcut'
import { indent } from '@/renderer/tool/indent'
import { workbench } from '@/renderer/store/workbench'

/** 在工作台存续期间注册快捷键。 */
const useKeyboard = () => {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (menu.value) return
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      indent(event.target, event.shiftKey)
      return
    }
    if (document.querySelector('dialog[open]')) return
    if (
      workbench.tab.value === 'network' &&
      workbench.target.value?.hasWindow &&
      isDevToolsKey({
        key: event.key,
        control: event.ctrlKey,
        shift: event.shiftKey,
        alt: event.altKey,
        meta: event.metaKey
      })
    ) {
      event.preventDefault()
      if (!event.repeat && !event.isComposing) {
        void workbench.run({ kind: 'devTools' })
      }
      return
    }
    if (event.key === 'F5' && workbench.tab.value === 'network' && workbench.target.value?.hasWindow) {
      event.preventDefault()
      void workbench.run({ kind: 'reload' })
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      document
        .querySelector<HTMLInputElement>(
          workbench.tab.value === 'network' ? '#request-search' : '#rule-search'
        )
        ?.focus()
    }
  }
  onMounted(() => document.addEventListener('keydown', handleKeyDown))
  onBeforeUnmount(() => document.removeEventListener('keydown', handleKeyDown))
}

export { useKeyboard }
