<template>
  <div class="view--phone-devtools">
    <div
      v-if="targetId"
      ref="host"
      class="viewport-host"
    >
      <img
        v-if="still"
        class="still"
        :src="still"
        alt=""
      />
      <p
        v-else
        class="hint"
      >
        正在打开开发者工具…
      </p>
    </div>
    <p
      v-else
      class="hint"
    >
      在手机上打开网页后，这里会自动打开它的开发者工具，可以查看日志、元素和样式。
    </p>
  </div>
</template>
<script lang="ts" setup>
/** 手机网页的开发者工具。内容是叠放在上面的 Chrome 开发者工具，这里负责位置和弹窗遮挡。 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useTheme } from '@/renderer/hook/use-theme'

const props = defineProps<{ active: boolean; targetId?: string | null }>()
const { theme } = useTheme()

const host = ref<HTMLElement>()
const still = ref('')
let hasOverlay = false
let isShown = false

const hide = () => {
  if (!isShown) return
  isShown = false
  void window.wavelock.debug({ kind: 'usbDevTools' })
}

const sync = () => {
  const rect = host.value?.getBoundingClientRect()
  if (!props.active || hasOverlay || !rect || rect.width < 20 || rect.height < 20) return hide()
  isShown = true
  void window.wavelock.debug({
    kind: 'usbDevTools',
    isDark: theme.value === 'dark',
    bounds: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    }
  })
}

/** 开发者工具是系统原生图层，会盖住弹窗和菜单，期间换成一张截图。 */
const checkOverlay = async () => {
  const next = Boolean(
    document.querySelector(
      'dialog[open], .component--dialog.is-leaving, .component--context-menu, .qr-panel:popover-open'
    )
  )
  if (next === hasOverlay) return
  hasOverlay = next
  if (next && isShown) {
    // 截图太慢时不等，弹窗不能被盖住。
    const reply = await Promise.race([
      window.wavelock.debug({ kind: 'usbDevToolsStill' }),
      new Promise<undefined>((resolve) => setTimeout(resolve, 160))
    ])
    if (!hasOverlay) return
    still.value = (reply?.success && reply.data.usbStill) || ''
    await nextTick()
  }
  sync()
  if (!next) setTimeout(() => !hasOverlay && (still.value = ''), 200)
}

const resize = new ResizeObserver(sync)
const overlay = new MutationObserver(() => void checkOverlay())

watch(
  [() => props.active, () => props.targetId, theme, host],
  async () => {
    await nextTick()
    resize.disconnect()
    if (host.value) resize.observe(host.value)
    sync()
  },
  { immediate: true }
)

onMounted(() => {
  window.addEventListener('resize', sync)
  document.addEventListener('toggle', checkOverlay, true)
  overlay.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['open']
  })
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', sync)
  document.removeEventListener('toggle', checkOverlay, true)
  resize.disconnect()
  overlay.disconnect()
  hide()
})
</script>
<style lang="less" scoped>
.view--phone-devtools {
  display: flex;
  flex: 1;
  min-height: 0;

  .viewport-host {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  .still {
    display: block;
    width: 100%;
    height: 100%;
  }

  .hint {
    flex: 1;
    padding: 48px 24px;
    font: 13px/1.6 var(--body);
    text-align: center;
    color: var(--muted);
  }
}
</style>
