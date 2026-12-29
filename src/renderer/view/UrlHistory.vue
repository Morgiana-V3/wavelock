<template>
  <div
    ref="panel"
    class="view--url-history"
    popover
    aria-label="历史网址"
    @toggle="handleToggle"
    @keydown="handleKey"
  >
    <template v-if="isOpen">
      <button
        v-for="item in history"
        :key="item.url"
        type="button"
        class="url-item"
        :aria-label="item.url"
        @click="choose(item.url)"
      >
        <span class="weak-text">{{ item.before }}</span>
        <span>{{ item.host }}</span>
        <span class="weak-text">{{ item.after }}</span>
      </button>
      <p
        v-if="!history.length"
        class="empty-text"
      >
        还没有打开过网址
      </p>
    </template>
  </div>
</template>

<script lang="ts" setup>
/** 调试浏览器地址栏的历史网址 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { splitUrl } from '@/renderer/tool/phone-url'
import { readHistory } from '@/renderer/tool/url-history'

const emit = defineEmits<{ choose: [url: string] }>()

const panel = ref<HTMLElement>()
const isOpen = ref(false)
const history = ref<({ url: string } & ReturnType<typeof splitUrl>)[]>([])

const handleToggle = (event: ToggleEvent) => {
  isOpen.value = event.newState === 'open'
  if (isOpen.value) history.value = readHistory('browser').map((url) => ({ url, ...splitUrl(url) }))
}
const close = () => panel.value?.hidePopover()
const choose = (url: string) => {
  close()
  emit('choose', url)
}

const focusItem = (step: number) => {
  const items = [...(panel.value?.querySelectorAll('button') ?? [])]
  const index = items.findIndex((item) => item === document.activeElement)
  items.at((Math.max(index, step < 0 ? 0 : -1) + step) % items.length)?.focus()
}
const handleKey = (event: KeyboardEvent) => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  focusItem(event.key === 'ArrowDown' ? 1 : -1)
}

/** 从地址栏按 ↓ 打开，并选中最近的网址。 */
const open = async () => {
  if (!readHistory('browser').length) return
  panel.value?.showPopover()
  handleToggle(new ToggleEvent('toggle', { newState: 'open' }))
  await nextTick()
  focusItem(1)
}
defineExpose({ open })

// 点击网页或开发者工具时收不到点击事件，靠窗口失焦来收起。
onMounted(() => window.addEventListener('blur', close))
onBeforeUnmount(() => window.removeEventListener('blur', close))
</script>

<style lang="less" scoped>
.view--url-history {
  position: fixed;
  inset: auto;
  top: calc(anchor(--browser-url-field bottom) + 6px);
  right: anchor(--browser-url-field right);
  left: anchor(--browser-url-field left);
  width: auto;
  max-height: min(420px, 60vh);
  margin: 0;
  padding: 4px;
  border: var(--border);
  border-radius: 8px;
  overflow-y: auto;
  background: var(--paper);
  box-shadow: var(--menu-shadow);
  color: var(--ink);

  .url-item {
    display: block;
    width: 100%;
    padding: 6px 8px;
    border-radius: 5px;
    font: 12px/18px var(--mono);
    text-align: left;
    .ellipsis();

    &:hover,
    &:focus-visible {
      outline: none;
      background: var(--hover);
    }
  }

  .weak-text {
    color: var(--muted);
  }

  .empty-text {
    padding: 10px 8px;
    font-size: 12px;
    color: var(--muted);
  }
}
</style>
