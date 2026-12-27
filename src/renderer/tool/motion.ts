/** 元素移除后的收尾动画。用副本播放，不推迟真正的关闭，也不会挡住点击和焦点。 */
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
const easing = 'cubic-bezier(0.4, 0, 1, 1)'
const leaveMs = 130

const playLeave = (box: HTMLElement) => {
  if (reduced.matches || !box.isConnected) return
  const { width, height } = box.getBoundingClientRect()
  if (!width || !height) return
  const ghost = document.createElement('div')
  for (const { name, value } of box.attributes) {
    if (name === 'class' || name.startsWith('data-v-')) ghost.setAttribute(name, value)
  }
  for (const node of box.childNodes) ghost.append(node.cloneNode(true))
  // 副本不参与焦点、单选分组和无障碍树。
  for (const node of ghost.querySelectorAll('[id], [name], [autofocus]')) {
    for (const name of ['id', 'name', 'autofocus']) node.removeAttribute(name)
  }
  // 复制节点不会带上下拉框的当前选项。
  const picked = box.querySelectorAll('select')
  ghost.querySelectorAll('select').forEach((node, index) => (node.value = picked[index]!.value))
  ghost.classList.add('is-leaving')
  ghost.inert = true
  ghost.ariaHidden = 'true'
  ghost.popover = 'manual'
  ghost.style.width = width + 'px'
  ghost.style.height = height + 'px'
  document.body.append(ghost)
  ghost.showPopover()
  const scrolled = box.querySelector('.content')?.scrollTop
  const content = ghost.querySelector('.content')
  if (content && scrolled) content.scrollTop = scrolled
  const timing = { duration: leaveMs, easing, fill: 'forwards' as const }
  ghost.animate([{ opacity: 0 }], { ...timing, pseudoElement: '::backdrop' })
  void ghost
    .animate([{ opacity: 0, scale: 0.985 }], timing)
    .finished.catch(() => undefined)
    .finally(() => ghost.remove())
}

export { playLeave, reduced, easing, leaveMs }
