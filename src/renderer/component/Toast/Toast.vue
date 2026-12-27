<template>
  <div
    ref="box"
    class="component--toast"
    :class="{ 'is-top': isTop }"
    popover="manual"
    role="status"
  >
    {{ message }}
  </div>
</template>
<script lang="ts" setup>
/** 临时通知只承载文本，不接受 HTML。 */
import { onMounted, ref } from 'vue'
import { getNativeArea } from '@/renderer/tool/native-area'

defineProps<{ message: string }>()
const box = ref<HTMLElement>()
// 底部被内置浏览器的网页占用时，改在顶部工具栏显示。
const isTop = Boolean(getNativeArea())
onMounted(() => box.value?.showPopover())
</script>
<style lang="less" scoped>
.component--toast {
  position: fixed;
  inset: auto 0 24px;
  max-width: min(530px, 90vw);
  padding: 10px 16px;
  margin: 0 auto;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: #182030;
  box-shadow: var(--menu-shadow);
  font: 13px/1.5 var(--body);
  color: #f1f5f9;
  pointer-events: none;
  animation: toast-in var(--speed-slow) var(--ease);

  &.is-top {
    inset: 4px 0 auto;
    animation-name: toast-drop;
  }
}

@keyframes toast-in {
  from {
    opacity: 0;
    translate: 0 10px;
  }
}

@keyframes toast-drop {
  from {
    opacity: 0;
    translate: 0 -8px;
  }
}
</style>
