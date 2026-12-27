<template>
  <dialog
    ref="dialog"
    class="component--dialog"
    :aria-label="title"
    :class="{ 'is-wide': isWide, 'is-large': isLarge, 'is-compact': isCompact }"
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
import { playLeave } from '@/renderer/tool/motion'
import Tooltip from './Tooltip.vue'

defineProps<{ title: string; isWide?: boolean; isLarge?: boolean; isCompact?: boolean; hint?: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const close = () => emit('close')
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => {
  if (!dialog.value) return
  playLeave(dialog.value)
  dialog.value.close()
})
</script>
<style lang="less" scoped>
.component--dialog {
  // 标题栏内触发的确认框也必须接收 Windows 原生点击。
  -webkit-app-region: no-drag;
  width: min(464px, 92vw);
  max-height: 92dvh;
  overflow: hidden;
  border: var(--border);
  border-radius: 12px;
  background: var(--elevated);
  box-shadow: var(--floating);
  animation: dialog-rise var(--speed-slow) var(--ease);

  &.is-wide {
    width: min(632px, 92vw);
  }
  // 左右两栏的弹窗固定高度，切换内容时不跳动。
  &.is-large {
    width: min(960px, 94vw);
    height: min(720px, 88dvh);

    .content {
      flex: 1;
    }
  }
  &.is-compact {
    width: min(390px, 92vw);
  }

  &:focus {
    outline: none;
  }

  &[open],
  &.is-leaving {
    display: flex;
    flex-direction: column;
  }

  &::backdrop {
    background: var(--backdrop);
    animation: backdrop-in var(--speed-slow) ease-out;
  }

  &.is-leaving {
    pointer-events: none;
    animation: none;
    &::backdrop {
      animation: none;
    }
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
      font: 600 16px/1.45 var(--body);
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
    padding: 14px 24px 18px;
    border-top: var(--hairline);
    background: var(--elevated);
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
    translate: 0 8px;
    scale: 0.98;
  }
}

@keyframes backdrop-in {
  from {
    opacity: 0;
  }
}
</style>
