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
    <div class="operation">
      <button
        class="window-btn"
        aria-label="最小化"
        @click="run({ kind: 'window', action: 'minimize' })"
      >
        <Minus :size="16" />
      </button>
      <button
        class="window-btn"
        :aria-label="state?.isMaximized ? '还原窗口' : '最大化'"
        @click="run({ kind: 'window', action: 'maximize' })"
      >
        <Copy
          v-if="state?.isMaximized"
          :size="13"
        />
        <Square
          v-else
          :size="13"
        />
      </button>
      <button
        class="window-btn is-close"
        aria-label="关闭应用"
        @click="run({ kind: 'window', action: 'close' })"
      >
        <X :size="17" />
      </button>
    </div>
  </header>
</template>
<script lang="ts" setup>
/** 标题栏只放当前页面的操作，留出窗口拖动区域。 */
import { Copy, Minus, Square, X } from 'lucide-vue-next'
import { workbench } from '@/renderer/store/workbench'

defineProps<{ isCompact: boolean }>()
const { state, run } = workbench
</script>
<style lang="less" scoped>
.view--title-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-shrink: 0;
  height: 56px;
  padding-left: 18px;
  user-select: none;
  -webkit-app-region: drag;

  .name {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.3px;
  }

  .operation {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    height: 100%;
    margin-left: auto;
    padding-left: 8px;
    &::before {
      height: 18px;
      margin-right: 8px;
      border-left: var(--hairline);
      content: '';
    }
    -webkit-app-region: no-drag;

    .window-btn {
      display: grid;
      place-items: center;
      width: 43px;
      height: 100%;
      color: var(--text);
      transition: background var(--speed);

      &:hover {
        background: var(--hover);
      }

      &.is-close:hover {
        background: #c42b1c;
        color: var(--paper);
      }
    }
  }

  @media (max-width: 970px) {
    gap: 8px;
    padding-left: 10px;

    .operation .window-btn {
      width: 36px;
    }
  }
}
</style>
