<template>
  <span
    v-if="$slots.default"
    class="component--tooltip"
    :data-tip="text"
  >
    <slot />
  </span>
  <button
    v-else
    type="button"
    class="component--tooltip help-btn"
    :aria-label="label"
    :aria-description="text"
    :data-tip="text"
    data-help
  >
    <CircleHelp :size="15" />
  </button>
</template>
<script lang="ts" setup>
/** 问号可悬停、点击或者用键盘聚焦。图标按钮也可复用相同的提示。 */
import { CircleHelp } from 'lucide-vue-next'
const { text, label = '使用提示' } = defineProps<{ text: string; label?: string }>()
</script>
<style lang="less" scoped>
.component--tooltip {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  vertical-align: middle;
  -webkit-app-region: no-drag;

  &.help-btn {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    color: var(--subtle);
    cursor: help;
    transition:
      color var(--speed),
      background var(--speed);

    &:hover,
    &:focus-visible {
      background: var(--hover);
      color: var(--ink);
    }
  }
}
</style>
