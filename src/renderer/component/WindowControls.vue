<template>
  <div
    v-if="!isMac"
    class="component--window-controls"
  >
    <button
      class="window-btn"
      aria-label="最小化"
      @click="control('minimize')"
    >
      <Minus :size="15" />
    </button>
    <button
      class="window-btn"
      :aria-label="state?.isMaximized ? '还原窗口' : '最大化'"
      @click="control('maximize')"
    >
      <Copy
        v-if="state?.isMaximized"
        :size="12"
      />
      <Square
        v-else
        :size="12"
      />
    </button>
    <button
      class="window-btn is-close"
      :aria-label="closeLabel ?? '关闭应用'"
      @click="control('close')"
    >
      <X :size="16" />
    </button>
  </div>
</template>
<script lang="ts" setup>
/** 所有页面共用的窗口按钮，保证切换页面时大小和位置不变。macOS 使用系统自带的按钮。 */
import { Copy, Minus, Square, X } from 'lucide-vue-next'
import { workbench } from '@/renderer/store/workbench'
import { isMac } from '@/renderer/tool/platform'

defineProps<{ closeLabel?: string }>()
const { state } = workbench
const control = (action: 'minimize' | 'maximize' | 'close') => {
  void window.wavelock.run({ kind: 'window', action })
}
</script>
<style lang="less" scoped>
.component--window-controls {
  display: flex;
  align-items: stretch;
  align-self: stretch;
  flex-shrink: 0;
  margin-left: 8px;
  -webkit-app-region: no-drag;

  .window-btn {
    display: grid;
    place-items: center;
    width: 44px;
    color: var(--muted);
    transition:
      background var(--speed),
      color var(--speed);

    &:hover {
      background: var(--hover);
      color: var(--ink);
    }

    &.is-close:hover {
      background: #c42b1c;
      color: #ffffff;
    }

    &:focus-visible {
      outline-offset: -3px;
    }
  }

  @media (max-width: 970px) {
    margin-left: 4px;
    .window-btn {
      width: 38px;
    }
  }
}
</style>
