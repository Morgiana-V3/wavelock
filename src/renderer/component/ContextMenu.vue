<template>
  <Teleport
    v-if="menu"
    :to="menu.host"
  >
    <div
      ref="layer"
      class="component--context-menu"
      popover="manual"
      @contextmenu.prevent.stop
      @mousedown.prevent
    >
      <div
        v-for="(panel, level) in panels"
        :key="level"
        class="panel"
        :class="{ 'is-child': level === 1 }"
        role="menu"
        :aria-label="panel.label"
        @pointerenter="cancelDelay"
      >
        <template
          v-for="(item, index) in panel.items"
          :key="index"
        >
          <div
            v-if="item.separator"
            role="separator"
            class="separator"
          />
          <button
            type="button"
            class="item"
            role="menuitem"
            :aria-label="item.label"
            :aria-keyshortcuts="item.shortcut?.replace('Ctrl+', 'Control+')"
            :disabled="item.disabled"
            :class="{ 'is-active': (level ? child : current) === index, 'is-danger': item.danger }"
            :aria-haspopup="item.children ? 'menu' : undefined"
            :aria-expanded="item.children ? index === parent : undefined"
            @pointerenter="hover(level, index)"
            @click="choose(level, index)"
          >
            <component
              :is="item.icon"
              v-if="item.icon"
              class="icon"
              :size="15"
            />
            <span
              v-else
              class="space"
            />
            <span class="label">{{ item.label }}</span>
            <ChevronRight
              v-if="item.children"
              :size="14"
              class="more"
            />
            <kbd
              v-else-if="item.shortcut"
              class="shortcut"
            >
              {{ item.shortcut }}
            </kbd>
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>
<script lang="ts" setup>
/** 使用浏览器顶层显示菜单，避免表格裁切并保留触发编辑器的焦点和选区。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import { menu, closeMenu, menuPosition } from '@/renderer/tool/menu'
import { toast } from './Toast'
import { inputMenu } from '@/renderer/tool/input-menu'

const layer = ref<HTMLElement>()
const current = ref(-1)
const child = ref(-1)
const parent = ref(-1)
let delay: number | undefined
const events = new AbortController()
const panels = computed(() => {
  const state = menu.value
  if (!state) return []
  const sub = state.items[parent.value]
  return sub?.children ? [state, { label: sub.label, items: sub.children }] : [state]
})
const panelAt = (level: number) => layer.value?.querySelectorAll<HTMLElement>('.panel')[level]
const buttonAt = (level: number, index: number) =>
  panelAt(level)?.querySelectorAll<HTMLButtonElement>('button')[index]
const cancelDelay = () => {
  clearTimeout(delay)
}
const position = (panel: HTMLElement, x: number, y: number, left?: number) => {
  const pos = menuPosition(
    x,
    y,
    panel.offsetWidth,
    panel.offsetHeight,
    { width: innerWidth, height: innerHeight },
    left
  )
  panel.style.left = pos.left + 'px'
  panel.style.top = pos.top + 'px'
}
watch(menu, async (state, _, cleanup) => {
  cancelDelay()
  current.value = child.value = parent.value = -1
  if (!state) return
  const focus = document.activeElement
  const observer = new ResizeObserver(() => {
    if (!state.anchor.isConnected || !state.anchor.getClientRects().length) closeMenu()
  })
  observer.observe(state.anchor)
  cleanup(() => {
    observer.disconnect()
    if (focus instanceof HTMLElement && focus.isConnected && layer.value?.contains(document.activeElement)) {
      focus.focus({ preventScroll: true })
    }
  })
  await nextTick()
  if (state !== menu.value || !layer.value?.isConnected) return
  if (!layer.value.matches(':popover-open')) layer.value.showPopover()
  const first = panelAt(0)
  if (first) {
    first.scrollTop = 0
    position(first, state.side === 'below' ? state.x - first.offsetWidth : state.x, state.y)
  }
})
const submenu = async (index: number, focus = false) => {
  const item = menu.value?.items[index]
  child.value = -1
  if (!item?.children || item.disabled) {
    parent.value = -1
    return
  }
  parent.value = index
  await nextTick()
  const panel = panelAt(1)
  const row = buttonAt(0, index)?.getBoundingClientRect()
  if (!panel || !row || parent.value !== index) return
  position(panel, row.right + 2, row.top - 5, row.left)
  if (focus) {
    child.value = item.children.findIndex((entry) => !entry.disabled)
    buttonAt(1, child.value)?.focus({ preventScroll: true })
  }
}
const hover = (level: number, index: number) => {
  cancelDelay()
  if (level) {
    child.value = index
    current.value = parent.value
    return
  }
  current.value = index
  delay = window.setTimeout(() => void submenu(index), 120)
}
const choose = async (level: number, index: number) => {
  cancelDelay()
  const state = menu.value
  const item = panels.value[level]?.items[index]
  if (!item || item.disabled || !state) return
  if (item.children) {
    current.value = index
    return submenu(index, true)
  }
  closeMenu()
  if (!state.anchor.isConnected || !state.anchor.getClientRects().length) return
  try {
    await item.run?.()
  } catch {
    toast('操作未完成，请重试。')
  }
}
const onKey = (event: KeyboardEvent) => {
  if (!menu.value) return
  if (
    ![
      'Escape',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Enter',
      ' ',
      'Home',
      'End',
      'Tab'
    ].includes(event.key)
  ) {
    closeMenu()
    return
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  cancelDelay()
  const level = parent.value >= 0 && child.value >= 0 ? 1 : 0
  const active = level ? child : current
  const options = panels.value[level].items
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (level && event.key === 'Escape') {
      parent.value = child.value = -1
      buttonAt(0, current.value)?.focus({ preventScroll: true })
    } else closeMenu()
    return
  }
  if (event.key === 'ArrowLeft') {
    parent.value = child.value = -1
    buttonAt(0, current.value)?.focus({ preventScroll: true })
    return
  }
  if (event.key === 'ArrowRight') {
    if (!level) void submenu(current.value, true)
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    void choose(level, active.value)
    return
  }
  if (!level) parent.value = -1
  const step = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1
  let index = event.key === 'End' ? 0 : event.key === 'Home' ? -1 : active.value
  if (index < 0 && step < 0) index = 0
  for (let i = 0; i < options.length; i++) {
    index = (index + step + options.length) % options.length
    if (options[index].disabled) continue
    active.value = index
    buttonAt(level, index)?.focus({ preventScroll: true })
    buttonAt(level, index)?.scrollIntoView({ block: 'nearest' })
    return
  }
}
const outside = (event: Event) => {
  const state = menu.value
  if (!state || !(event.target instanceof Node) || layer.value?.contains(event.target)) return
  // 点在展开按钮上时交给按钮自己收起，否则会先关闭又立刻重新打开。
  if (state.side && state.anchor.contains(event.target)) return
  closeMenu()
}
onMounted(() => {
  const options = { capture: true, signal: events.signal }
  document.addEventListener('pointerdown', outside, options)
  window.addEventListener('scroll', outside, options)
  window.addEventListener('keydown', onKey, options)
  window.addEventListener('blur', closeMenu, { signal: events.signal })
  window.addEventListener('resize', closeMenu, options)
  document.addEventListener('contextmenu', inputMenu, { signal: events.signal })
})
onBeforeUnmount(() => {
  events.abort()
  cancelDelay()
  closeMenu()
})
</script>
<style lang="less" scoped>
.component--context-menu {
  -webkit-app-region: no-drag;
  position: fixed;
  inset: 0;
  pointer-events: none;
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  border: 0;
  padding: 0;
  margin: 0;
  background: transparent;
  overflow: visible;
  .panel {
    pointer-events: auto;
    position: absolute;
    min-width: 202px;
    max-width: min(320px, calc(100vw - 12px));
    max-height: calc(100vh - 12px);
    overflow: auto;
    background: var(--elevated);
    border: var(--border);
    border-radius: 8px;
    padding: 5px;
    box-shadow: var(--menu-shadow);
    user-select: none;
    animation: menu-in var(--speed) var(--ease);
  }
  .separator {
    height: 1px;
    background: var(--line);
    margin: 5px 6px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 31px;
    white-space: nowrap;
    padding: 5px 9px;
    border-radius: 6px;
    font: 13px/20px var(--body);
    color: var(--ink);
    text-align: left;
    &:focus-visible {
      outline: none;
    }
    &.is-active:enabled {
      background: var(--soft);
    }
    &.is-danger {
      color: var(--danger);
      &.is-active:enabled {
        background: var(--alert);
      }
    }
    &:disabled {
      opacity: 0.44;
    }
  }
  .icon,
  .more,
  .space {
    flex-shrink: 0;
  }
  .space {
    width: 15px;
  }
  .label {
    .ellipsis();
    flex: 1;
  }
  .more,
  .shortcut {
    color: var(--muted);
    margin-left: 8px;
  }
  .shortcut {
    font: 11px/18px var(--body);
  }
}

@keyframes menu-in {
  from {
    opacity: 0;
    translate: 0 -4px;
  }
}
</style>
