<template>
  <header class="view--title-bar">
    <slot>
      <span
        v-if="isCompact"
        class="name"
      >
        WAVELOCK
      </span>
    </slot>
    <WindowControls />
  </header>
</template>
<script lang="ts" setup>
/** 标题栏承载全局环境与代理控制，保留原生窗口拖动体验。 */
import WindowControls from '@/renderer/component/WindowControls.vue'

defineProps<{ isCompact: boolean }>()
</script>
<style lang="less" scoped>
.view--title-bar {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: var(--title-bar);
  padding-left: 16px;
  background: var(--paper);
  user-select: none;
  -webkit-app-region: drag;

  .name {
    margin-right: auto;
    font-size: 13px;
    font-weight: 700;
  }

  @media (max-width: 970px) {
    padding-left: 12px;
  }
}
</style>
