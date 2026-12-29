<template>
  <div class="page--detached-browser">
    <BrowserWorkspace
      surface="detached"
      :active="true"
      :show-window-controls="true"
    />
    <ContextMenu />
  </div>
</template>
<script lang="ts" setup>
/** 独立分离出来的内置调试浏览器窗口：顶部标签栏直接融合窗口控制，关闭时安全收回主窗口。 */
import { onBeforeUnmount } from 'vue'
import ContextMenu from '@/renderer/component/ContextMenu.vue'
import { useTheme } from '@/renderer/hook/use-theme'
import { useTooltip } from '@/renderer/hook/use-tooltip'
import { workbench } from '@/renderer/store/workbench'
import BrowserWorkspace from '@/renderer/view/BrowserWorkspace.vue'

useTheme()
useTooltip()

const { subscribe } = workbench
onBeforeUnmount(subscribe())
</script>
<style lang="less" scoped>
.page--detached-browser {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--paper);
}
</style>
