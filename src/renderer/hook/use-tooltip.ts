/** 工作台共用一个气泡，长列表只声明提示内容。弹窗中的提示挂在当前弹窗内。 */
import { onBeforeUnmount, onMounted } from 'vue'
import { menu } from '@/renderer/tool/menu'

const getAnchor = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null

type Pointer = { x: number; y: number }
/** 按整行的空间选择上下方向，避免指针在行内微动时气泡反复翻转。 */
const position = (tip: HTMLElement, anchor: HTMLElement, pointer?: Pointer) => {
  // 紧邻的配置图标共用右侧空位，小窗口回退到上下方时也不拦截其他行。
  const group = anchor.closest('[data-tips="group-right"]')
  const target = (group ?? anchor).getBoundingClientRect()
  tip.style.pointerEvents = group || anchor.hasAttribute('data-rule-preview') ? 'none' : ''
  const margin = 12
  const gap = pointer ? 16 : 8
  const { width, height } = tip.getBoundingClientRect()
  const right =
    !pointer &&
    Boolean(group || anchor.closest('[data-tips="right"]')) &&
    target.right + gap + width + margin <= innerWidth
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
  const left = Math.max(margin, Math.min(center - width / 2, innerWidth - margin - width))
  const above = target.top - gap - margin
  const below = above < height && innerHeight - target.bottom - gap - margin > above
  const y = below ? (pointer?.y ?? target.bottom) + gap : (pointer?.y ?? target.top) - height - gap
  const top = Math.max(margin, Math.min(y, innerHeight - height - margin))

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

  const close = () => {
    window.clearTimeout(timer)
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
