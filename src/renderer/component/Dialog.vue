<template>
  <dialog
    ref="dialog"
    class="component--dialog"
    :aria-label="title"
    :class="{ 'is-wide': isWide, 'is-compact': isCompact }"
    autofocus
    @cancel.prevent="close"
  >
    <header class="dialog-bar">
      <h2 class="title">
        {{ title }}
        <Tooltip
          v-if="hint"
          :label="title + '说明'"
          :text="hint"
        />
      </h2>
      <slot name="tools" />
      <button
        class="close-btn"
        aria-label="关闭弹窗"
        @click="close"
      >
        <X :size="18" />
      </button>
    </header>
    <div class="content"><slot /></div>
    <footer
      v-if="$slots.footer"
      class="dialog-footer"
    >
      <slot name="footer" />
    </footer>
  </dialog>
</template>
<script lang="ts" setup>
/** 原生模态框统一管理 Esc 和焦点。 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'

import Tooltip from './Tooltip.vue'

defineProps<{ title: string; isWide?: boolean; isCompact?: boolean; hint?: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const close = () => emit('close')
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>
<style lang="less" scoped>
.component--dialog {
  // 标题栏内触发的确认框也必须接收 Windows 原生点击。
  -webkit-app-region: no-drag;
  width: min(464px, 92vw);
  max-height: 92dvh;
  overflow: hidden;
  border: var(--hairline);
  border-radius: 18px;
  background: var(--paper);
  box-shadow: var(--floating);
  animation: dialog-rise var(--speed) ease-out;

  &.is-wide {
    width: min(632px, 92vw);
  }
  &.is-compact {
    width: min(390px, 92vw);
  }

  &:focus {
    outline: none;
  }

  &[open] {
    display: flex;
    flex-direction: column;
  }

  &::backdrop {
    background: #1010142b;
  }

  .dialog-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 18px 17px 14px 24px;

    .title {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-right: auto;
      font: 600 17px/1.45 var(--body);
      letter-spacing: -0.2px;
    }

    .close-btn {
      .icon-btn();
      border-radius: 50%;
    }
  }

  .content {
    min-height: 0;
    padding: 3px 24px 22px;
    overflow: auto;
    overscroll-behavior: contain;

    &:has(+ .dialog-footer) {
      padding-bottom: 5px;
    }
  }

  .dialog-footer {
    flex-shrink: 0;
    padding: 14px 24px 20px;
    background: var(--paper);
  }

  @media (max-height: 650px) {
    .dialog-bar {
      padding-block: 12px 9px;
    }

    .dialog-footer {
      padding-block: 10px 14px;
    }
  }
}

@keyframes dialog-rise {
  from {
    opacity: 0;
    translate: 0 5px;
  }
}
</style>
