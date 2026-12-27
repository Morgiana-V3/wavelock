/** 使用原生浮层，保证对话框中的校验提示也可见。 */
import { h, render } from 'vue'
import { limit } from '@/config/limit'
import { easing, leaveMs, reduced } from '@/renderer/tool/motion'
import Toast from './Toast.vue'

let remove: ((isReplaced?: boolean) => void) | undefined

/** 展示短消息，新消息替换旧消息。 */
const toast = (message: string) => {
  remove?.(true)
  const host = document.createElement('div')
  document.body.append(host)
  const dismiss = () => close()
  const close = (isReplaced = false) => {
    clearTimeout(timer)
    document.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('keydown', dismiss, true)
    remove = undefined
    const clean = () => {
      render(null, host)
      host.remove()
    }
    const box = host.firstElementChild
    if (!box || reduced.matches || isReplaced) return clean()
    void box
      .animate([{ opacity: 0 }], { duration: leaveMs, easing, fill: 'forwards' })
      .finished.catch(() => undefined)
      .finally(clean)
  }
  const timer = setTimeout(dismiss, limit.toastMs)
  document.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('keydown', dismiss, true)
  remove = close
  render(h(Toast, { message }), host)
}

export { toast }
