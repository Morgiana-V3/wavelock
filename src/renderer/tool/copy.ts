/** 在工作台中主动复制所选内容。 */
import { toast } from '@/renderer/component/Toast'

const copy = async (value: string, message = '已复制') => {
  try {
    await navigator.clipboard.writeText(value)
    toast(message)
    return true
  } catch {
    toast('无法写入剪贴板，请手动复制。')
    return false
  }
}

export { copy }
