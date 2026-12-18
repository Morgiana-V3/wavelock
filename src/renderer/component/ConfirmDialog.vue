<template>
  <Dialog
    :title="title"
    is-compact
    @close="emit('close')"
  >
    <div class="component--confirm-dialog">
      <div class="message"><slot /></div>
      <div class="actions">
        <button
          class="cancel-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          class="confirm-btn"
          :disabled="isBusy"
          @click="emit('confirm')"
        >
          {{ action }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 需要二次确认时展示受影响的对象，由调用方在操作成功后关闭。 */
import Dialog from './Dialog.vue'

defineProps<{ title: string; action: string; isBusy?: boolean }>()
const emit = defineEmits<{ close: []; confirm: [] }>()
</script>
<style lang="less" scoped>
.component--confirm-dialog {
  .message {
    font: 13px/1.7 var(--body);
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  .actions {
    .confirm-actions();
  }

  .cancel-btn {
    .secondary();
  }

  .confirm-btn {
    .primary();
  }
}
</style>
