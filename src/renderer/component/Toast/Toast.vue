<template>
  <div
    ref="box"
    class="component--toast"
    popover="manual"
    role="status"
  >
    {{ message }}
  </div>
</template>
<script lang="ts" setup>
/** 临时通知只承载文本，不接受 HTML。 */
import { onMounted, ref } from 'vue'

defineProps<{ message: string }>()
const box = ref<HTMLElement>()
onMounted(() => box.value?.showPopover())
</script>
<style lang="less" scoped>
.component--toast {
  position: fixed;
  inset: auto 0 24px;
  max-width: min(530px, 90vw);
  padding: 10px 16px;
  margin: 0 auto;
  border: none;
  border-radius: 10px;
  background: var(--ink);
  box-shadow: 0 4px 14px #00000012;
  font: 13px/1.5 var(--body);
  color: var(--paper);
  pointer-events: none;
}
</style>
