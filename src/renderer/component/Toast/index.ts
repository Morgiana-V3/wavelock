/** 使用原生浮层，保证对话框中的校验提示也可见。 */
import { h, render } from 'vue'
import { limit } from '@/config/limit'
import Toast from './Toast.vue'

let remove: (() => void) | undefined

/** 展示短消息，新消息替换旧消息。 */
const toast = (message: string) => {
  remove?.()
  const host = document.createElement('div')
  document.body.append(host)
  const dismiss = () => {
    clearTimeout(timer)
    document.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('keydown', dismiss, true)
    render(null, host)
    host.remove()
    remove = undefined
  }
  const timer = setTimeout(dismiss, limit.toastMs)
  document.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('keydown', dismiss, true)
  remove = dismiss
  render(h(Toast, { message }), host)
}

export { toast }
