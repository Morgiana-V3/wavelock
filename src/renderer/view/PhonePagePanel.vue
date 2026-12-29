<template>
  <div
    ref="panel"
    class="view--phone-page-panel"
    popover
    aria-label="选择网页"
    @toggle="handleToggle"
  >
    <template v-if="isOpen">
      <section
        v-for="group in groups"
        :key="group.key"
        class="group"
      >
        <h3
          v-if="group.title"
          class="group-title"
        >
          {{ group.title }}
        </h3>
        <button
          v-for="item in group.list"
          :key="item.key"
          type="button"
          class="page-item"
          :class="{ 'is-current': item.isCurrent }"
          :aria-current="item.isCurrent || undefined"
          :aria-label="item.url"
          @click="handleSelect(item)"
        >
          <span class="url-text">
            <span class="weak-text">{{ item.parts.before }}</span>
            <span>{{ item.parts.host }}</span>
            <span class="weak-text">{{ item.parts.after }}</span>
          </span>
          <Check
            v-if="item.isCurrent"
            class="check-icon"
            :size="13"
          />
        </button>
      </section>
      <p
        v-if="!groups.length"
        class="empty-text"
      >
        还没有打开过网页
      </p>
    </template>
  </div>
</template>

<script lang="ts" setup>
/** 手机地址栏的下拉面板：手机上打开的网页和历史网址 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import type { UsbInspectTargetInfo } from '@/module/debug'
import { shortenUrl, splitUrl } from '@/renderer/tool/phone-url'
import { readHistory } from '@/renderer/tool/url-history'

type PageItem = {
  key: string
  url: string
  parts: { before: string; host: string; after: string }
  isCurrent: boolean
  target?: UsbInspectTargetInfo
}

const props = defineProps<{
  targets: UsbInspectTargetInfo[]
  /** 当前接入的网页，没有接入时为空 */
  current?: { socket: string | null; targetId: string | null }
}>()
const emit = defineEmits<{
  open: []
  attach: [target: UsbInspectTargetInfo]
  navigate: [url: string]
}>()

const panel = ref<HTMLElement>()
const isOpen = ref(false)
const history = ref<string[]>([])

/** 两行能放下的字符数，按面板当前宽度计算 */
const maxChars = ref(80)
const measure = () => {
  const context = document.createElement('canvas').getContext('2d')
  if (!panel.value || !context) return
  context.font = '11px ' + getComputedStyle(panel.value).getPropertyValue('--mono')
  // 扣除面板和条目的内边距，以及右侧勾选图标。
  const width = panel.value.clientWidth - 45
  maxChars.value = Math.max(40, Math.floor(width / context.measureText('0').width) * 2)
}

const getParts = (url: string) => splitUrl(shortenUrl(url, maxChars.value))

const groups = computed(() => {
  const pages = props.targets.map<PageItem>((target) => ({
    key: target.socket + '::' + target.id,
    url: target.url,
    parts: getParts(target.url),
    isCurrent: props.current?.socket === target.socket && props.current.targetId === target.id,
    target
  }))
  const recent = history.value
    .filter((url) => !pages.some((item) => item.url === url))
    .map<PageItem>((url) => ({ key: url, url, parts: getParts(url), isCurrent: false }))
  return [
    { key: 'pages', title: '', list: pages },
    { key: 'history', title: '历史网址', list: recent }
  ].filter((group) => group.list.length)
})

const handleToggle = (event: ToggleEvent) => {
  isOpen.value = event.newState === 'open'
  if (!isOpen.value) return
  measure()
  history.value = readHistory('phone')
  emit('open')
}

const close = () => panel.value?.hidePopover()

const handleSelect = (item: PageItem) => {
  close()
  if (item.target) emit('attach', item.target)
  else emit('navigate', item.url)
}

// 点击右侧的开发者工具时，网页收不到点击事件，靠窗口失焦来收起。
onMounted(() => window.addEventListener('blur', close))
onBeforeUnmount(() => window.removeEventListener('blur', close))
</script>

<style lang="less" scoped>
/* 左边与地址栏对齐，右边与预览区对齐，不超出预览区。 */
.view--phone-page-panel {
  position: fixed;
  inset: auto;
  top: calc(anchor(--phone-url-field bottom) + 6px);
  right: calc(anchor(--phone-url-bar right) + 8px);
  left: anchor(--phone-url-field left);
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

  .group + .group {
    margin-top: 4px;
    padding-top: 4px;
    border-top: var(--hairline);
  }

  .group-title {
    padding: 4px 8px;
    font-size: 11px;
    font-weight: 400;
    line-height: 16px;
    color: var(--muted);
  }

  .page-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 5px 8px;
    border-radius: 5px;
    text-align: left;

    &:hover,
    &:focus-visible {
      background: var(--hover);
    }

    &.is-current {
      background: var(--soft);
    }
  }

  .url-text {
    flex: 1;
    min-width: 0;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    word-break: break-all;
    font: 11px/16px var(--mono);
  }

  .weak-text {
    color: var(--muted);
  }

  .check-icon {
    flex-shrink: 0;
    color: var(--accent);
  }

  .empty-text {
    padding: 10px 8px;
    font-size: 12px;
    color: var(--muted);
  }
}
</style>
