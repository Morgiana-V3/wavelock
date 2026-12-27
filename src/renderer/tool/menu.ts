/** 所有右键入口共用一个菜单。只保留这次点击时的对象与操作，不提前读剪贴板。 */
import { shallowRef, type Component } from 'vue'
import { Copy } from 'lucide-vue-next'
import { copy } from './copy'

type MenuItem = {
  label: string
  icon?: Component
  run?: () => unknown
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  children?: MenuItem[]
  separator?: boolean
}
type MenuChoice = MenuItem | undefined | false | null
type MenuState = {
  label: string
  items: MenuItem[]
  x: number
  y: number
  anchor: Element
  host: HTMLElement
  /** 由按钮展开的菜单放在下方或右侧，再点一次按钮会收起。 */
  side?: 'below' | 'right'
}
const menu = shallowRef<MenuState>()
const closeMenu = () => {
  menu.value = undefined
}
const items = (...choices: MenuChoice[]) => choices.filter((item): item is MenuItem => Boolean(item))
const copyItem = (label: string, value: string, shortcut?: string): MenuItem => ({
  label,
  icon: Copy,
  shortcut,
  run: () => copy(value)
})

const joinGroups = (groups: MenuChoice[][]) => {
  const entries: MenuItem[] = []
  for (const group of groups) {
    const actions = items(...group)
    if (entries.length && actions.length) actions[0] = { ...actions[0], separator: true }
    entries.push(...actions)
  }
  return entries
}

const openMenu = (event: MouseEvent, label: string, ...groups: MenuChoice[][]) => {
  if (event.defaultPrevented || !(event.target instanceof Element)) return
  const entries = joinGroups(groups)
  if (!entries.length) return
  event.preventDefault()
  event.stopPropagation()
  const anchor = event.currentTarget instanceof Element ? event.currentTarget : event.target
  const bounds = anchor.getBoundingClientRect()
  const keyboard = !event.clientX && !event.clientY
  menu.value = {
    label,
    items: entries,
    anchor,
    host: anchor.closest('dialog') ?? document.body,
    x: keyboard ? bounds.left + 12 : event.clientX,
    y: keyboard ? bounds.bottom : event.clientY
  }
}

/** 从按钮展开同一套菜单，再次点击时收起。放在下方时右边缘与按钮对齐。 */
const openDropdown = (
  anchor: HTMLElement,
  label: string,
  groups: MenuChoice[][],
  side: 'below' | 'right' = 'below'
) => {
  if (menu.value?.anchor === anchor) return closeMenu()
  const entries = joinGroups(groups)
  if (!entries.length) return
  const bounds = anchor.getBoundingClientRect()
  menu.value = {
    label,
    items: entries,
    anchor,
    host: anchor.closest('dialog') ?? document.body,
    x: side === 'right' ? bounds.right + 4 : bounds.right,
    y: side === 'right' ? bounds.top : bounds.bottom + 4,
    side
  }
}

/** 保持整块面板可见。二级菜单右边空间不足时优先移到触发项左侧。 */
const menuPosition = (
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: { width: number; height: number },
  parentLeft?: number
) => {
  const margin = 6
  if (parentLeft !== undefined && x + width + margin > viewport.width) x = parentLeft - width + 3
  return {
    left: Math.max(margin, Math.min(x, viewport.width - width - margin)),
    top: Math.max(margin, Math.min(y, viewport.height - height - margin))
  }
}
export type { MenuItem, MenuChoice }
export { menu, closeMenu, openMenu, openDropdown, items, copyItem, menuPosition }
