/** 开发者工具开启选择元素后，鼠标在手机画面上移动时标出元素，点击时选中。 */
import { onBeforeUnmount, ref } from 'vue'
import type { PhoneNode } from '@/module/debug'

type Area = {
  left: number
  top: number
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

const useNodePick = (options: {
  size: () => { width: number; height: number }
  onError: (message: string) => void
}) => {
  const isPicking = ref(false)
  const hovered = ref<{ node: PhoneNode; area: Area }>()
  let next: { x: number; y: number; area: Area } | undefined
  let isBusy = false

  const locate = (event: MouseEvent) => {
    const frame = event.currentTarget as HTMLElement
    const rect = frame.getBoundingClientRect()
    const { width: pageWidth, height: pageHeight } = options.size()
    if (!rect.width || !rect.height || !pageWidth || !pageHeight) return
    return {
      x: ((event.clientX - rect.left) / rect.width) * pageWidth,
      y: ((event.clientY - rect.top) / rect.height) * pageHeight,
      area: {
        left: frame.offsetLeft,
        top: frame.offsetTop,
        width: rect.width,
        height: rect.height,
        pageWidth,
        pageHeight
      }
    }
  }

  const clear = () => {
    next = undefined
    hovered.value = undefined
  }

  /** 查询要往返手机一次，期间只保留最新的位置。 */
  const onMove = async (event: MouseEvent) => {
    next = locate(event)
    if (isBusy) return
    isBusy = true
    try {
      while (next) {
        const point = next
        const { x, y, area } = point
        const reply = await window.wavelock.debug({ kind: 'usbNode', x, y })
        // 等待期间可能已经移出画面或退出选择。
        if (!next) break
        const node = reply.success ? reply.data.usbNode : undefined
        hovered.value = node && { node, area }
        if (next === point) break
      }
    } finally {
      isBusy = false
    }
  }

  const onPick = async (event: MouseEvent) => {
    const point = locate(event)
    if (!point) return
    const reply = await window.wavelock.debug({ kind: 'usbPick', x: point.x, y: point.y })
    if (!reply.success) options.onError(reply.message)
  }

  const setPicking = (value: boolean) => {
    isPicking.value = value
    if (!value) clear()
  }

  onBeforeUnmount(clear)
  return { isPicking, hovered, onMove, onPick, clear, setPicking }
}

export { useNodePick }
