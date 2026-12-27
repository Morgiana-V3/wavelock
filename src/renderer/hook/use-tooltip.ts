/** 工作台共用一个气泡，长列表只声明提示内容。弹窗中的提示挂在当前弹窗内。 */
import { onBeforeUnmount, onMounted } from 'vue'
import { menu } from '@/renderer/tool/menu'
import { getNativeArea } from '@/renderer/tool/native-area'

const getAnchor = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null

type Pointer = { x: number; y: number }

/** 气泡可用的右边界和下边界。网页在右侧时只用侧栏的宽度，在下方时只用工具栏的高度。 */
const getLimits = (anchor: HTMLElement) => {
  const limits = { right: innerWidth, bottom: innerHeight, isTight: false }
  const native = getNativeArea()
  if (!native) return limits
  const target = anchor.getBoundingClientRect()
  if (target.right <= native.left) return { ...limits, right: native.left, isTight: true }
  if (target.bottom <= native.top) return { ...limits, bottom: native.top, isTight: true }
  return limits
}

/** 收起的侧栏放不下气泡，改用不受网页遮挡的系统提示。 */
const minWidth = 120
const needsTitle = (anchor: HTMLElement) => getLimits(anchor).right < minWidth

/** 按整行的空间选择上下方向，避免指针在行内微动时气泡反复翻转。 */
const position = (tip: HTMLElement, anchor: HTMLElement, pointer?: Pointer) => {
  // 紧邻的配置图标共用右侧空位，小窗口回退到上下方时也不拦截其他行。
  const group = anchor.closest('[data-tips="group-right"]')
  const target = (group ?? anchor).getBoundingClientRect()
  // 列表行的气泡会盖住相邻行，不能挡住移动和点击。
  const isRow = Boolean(anchor.closest('[data-tips="row"]'))
  const limits = getLimits(anchor)
  tip.style.pointerEvents =
    group || isRow || limits.isTight || anchor.hasAttribute('data-rule-preview') ? 'none' : ''
  const margin = limits.isTight ? 2 : 12
  const gap = pointer ? 16 : limits.isTight ? 6 : 8
  // 工具栏高度只够一行，放宽宽度避免换行。
  tip.style.maxWidth = !limits.isTight
    ? ''
    : limits.right < innerWidth
      ? limits.right - 16 + 'px'
      : 'min(600px, calc(100vw - 24px))'
  const { width, height } = tip.getBoundingClientRect()
  const right =
    !pointer &&
    Boolean(group || anchor.closest('[data-tips="right"]')) &&
    target.right + gap + width + margin <= limits.right
  tip.classList.toggle('is-right', right)
  if (right) {
    const center = target.top + target.height / 2
    const top = Math.max(margin, Math.min(center - height / 2, innerHeight - margin - height))
    tip.classList.remove('is-below')
    tip.style.left = Math.round(target.right + gap) + 'px'
    tip.style.top = Math.round(top) + 'px'
    tip.style.setProperty('--pointer', Math.round(center - top) + 'px')
    return
  }
  const center = pointer?.x ?? target.left + target.width / 2
  const side = limits.isTight ? 8 : margin
  const left = Math.max(side, Math.min(center - width / 2, limits.right - side - width))
  const above = target.top - gap - margin
  const below = above < height && limits.bottom - target.bottom - gap - margin > above
  const y = below ? (pointer?.y ?? target.bottom) + gap : (pointer?.y ?? target.top) - height - gap
  const top = Math.max(margin, Math.min(y, limits.bottom - height - margin))

  tip.classList.toggle('is-below', below)
  tip.style.left = Math.round(left) + 'px'
  tip.style.top = Math.round(top) + 'px'
  tip.style.setProperty('--pointer', Math.round(center - left) + 'px')
}

const useTooltip = () => {
  const events = new AbortController()
  const bubble = document.createElement('span')
  const description = document.createElement('span')
  bubble.className = 'component--tooltip-bubble'
  bubble.role = 'tooltip'
  bubble.popover = 'hint'
  description.className = 'description'
  bubble.append(description)
  let anchor: HTMLElement | null = null
  let timer: number | undefined
  let pointer: Pointer | undefined
  let frame = 0
  let titled: HTMLElement | undefined

  const close = () => {
    window.clearTimeout(timer)
    titled?.removeAttribute('title')
    titled = undefined
    cancelAnimationFrame(frame)
    frame = 0
    pointer = undefined
    if (!anchor) return
    anchor = null
    observer.disconnect()
    changes.disconnect()
    bubble.remove()
  }

  const update = () => {
    if (!anchor?.offsetWidth || !anchor.dataset.tip) return close()
    description.textContent = anchor.dataset.tip
    bubble.classList.toggle('is-rule', anchor.hasAttribute('data-rule-preview'))
    position(bubble, anchor, pointer)
  }

  const observer = new ResizeObserver(update)
  const changes = new MutationObserver(update)
  const open = (next: HTMLElement, at?: Pointer) => {
    if (!next.offsetWidth || !next.dataset.tip) return close()
    close()
    if (needsTitle(next)) {
      titled = next
      next.title = next.dataset.tip
      return
    }
    anchor = next
    pointer = at
    const container = next.closest('dialog[open]') ?? document.body
    container.append(bubble)
    bubble.showPopover()
    update()
    observer.observe(next)
    changes.observe(next, { attributes: true, attributeFilter: ['data-tip'] })
  }

  // 等待气泡出现时也记录最新位置。键盘聚焦仍以控件为锚点。
  const handleMove = (event: MouseEvent) => {
    if (!pointer) return
    // 动态替换图标时，原节点可能收不到 mouseout。
    if (anchor && !isInside(event.target)) return close()
    pointer.x = event.clientX
    pointer.y = event.clientY
    if (!anchor || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (anchor && pointer) position(bubble, anchor, pointer)
    })
  }

  const isInside = (target: EventTarget | null) =>
    target instanceof Node && (anchor?.contains(target) || bubble.contains(target))

  const handleOver = (event: MouseEvent) => {
    if (menu.value) return
    if (isInside(event.target)) return
    const next = getAnchor(event.target)
    if (!next?.dataset.tip || next === getAnchor(event.relatedTarget)) return
    close()
    if (next.hasAttribute('data-rule-preview')) pointer = { x: event.clientX, y: event.clientY }
    timer = window.setTimeout(() => open(next, pointer), 260)
  }

  const handleOut = (event: MouseEvent) => {
    if (isInside(event.relatedTarget)) return
    const previous = getAnchor(event.target)
    const next = getAnchor(event.relatedTarget)
    if (previous && previous === next) return
    if (anchor && pointer && next?.hasAttribute('data-rule-preview') && !menu.value) {
      return open(next, { x: event.clientX, y: event.clientY })
    }
    if (previous || isInside(event.target)) close()
  }

  const handleFocus = (event: FocusEvent) => {
    const next = getAnchor(event.target)
    if (next && event.target instanceof HTMLElement && event.target.matches(':focus-visible')) open(next)
    else close()
  }

  const handleClick = (event: MouseEvent) => {
    if (event.target instanceof Node && bubble.contains(event.target)) return
    const next = getAnchor(event.target)
    if (next?.hasAttribute('data-help')) open(next)
    else close()
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && anchor) event.preventDefault()
    close()
  }

  onMounted(() => {
    const options = { capture: true, signal: events.signal }
    document.addEventListener('contextmenu', close, options)
    document.addEventListener('mouseover', handleOver, options)
    document.addEventListener('mousemove', handleMove, options)
    document.addEventListener('mouseout', handleOut, options)
    document.addEventListener('focusin', handleFocus, options)
    document.addEventListener('focusout', close, options)
    document.addEventListener('click', handleClick, options)
    window.addEventListener('keydown', handleKeyDown, options)
    window.addEventListener('scroll', close, options)
    window.addEventListener('resize', close, options)
    window.addEventListener('blur', close, { signal: events.signal })
  })

  onBeforeUnmount(() => {
    close()
    events.abort()
  })
}

export { useTooltip }
