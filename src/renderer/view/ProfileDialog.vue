<template>
  <ConfirmDialog
    v-if="action === 'remove'"
    title="删除环境？"
    action="确认删除"
    :is-busy="isBusy"
    @confirm="submit"
    @close="emit('close')"
  >
    将删除「{{ active?.name }}」及其中的 {{ active?.count }} 条规则。
  </ConfirmDialog>
  <Dialog
    v-else
    :title="action === 'create' ? '新建环境' : '重命名环境'"
    @close="emit('close')"
  >
    <form
      novalidate
      class="view--profile-dialog"
      @submit.prevent="submit"
    >
      <label class="field">
        环境名称
        <input
          ref="field"
          v-model="name"
          class="input"
          required
          maxlength="36"
          placeholder="例如 开发环境、测试环境"
          autocomplete="off"
        />
      </label>
      <label
        v-if="action === 'create'"
        class="choice"
      >
        <input
          v-model="isCopy"
          class="form--checkbox"
          type="checkbox"
        />
        复制「{{ active?.name }}」的 {{ active?.count }} 条规则
      </label>
      <div class="actions">
        <button
          type="button"
          class="cancel-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          type="submit"
          class="save-btn"
          :disabled="isBusy || !name.trim()"
        >
          {{ action === 'create' ? '创建并切换' : '保存名称' }}
        </button>
      </div>
    </form>
  </Dialog>
</template>
<script lang="ts" setup>
/** 环境的命名、复制与删除操作都只作用于当前选中项。 */
import { computed, onMounted, ref } from 'vue'
import { workbench } from '@/renderer/store/workbench'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Dialog from '@/renderer/component/Dialog.vue'

const { action } = defineProps<{ action: 'create' | 'rename' | 'remove' }>()
const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const active = computed(() => state.value?.profiles.find((item) => item.id === state.value?.activeId))
const name = ref(action === 'rename' ? (active.value?.name ?? '') : '')
const field = ref<HTMLInputElement>()
const isCopy = ref(false)
onMounted(() => field.value?.focus())
const submit = async () => {
  let success = false
  if (action === 'remove' && active.value) {
    success = await run({ kind: 'deleteProfile', id: active.value.id })
  } else if (action === 'rename') {
    success = await run({ kind: 'renameProfile', name: name.value })
  } else if (action === 'create') {
    success = await run({ kind: 'createProfile', name: name.value, isCopy: isCopy.value })
  }
  if (success) emit('close')
}
</script>
<style lang="less" scoped>
.view--profile-dialog {
  .field {
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 13px;
  }
  .input {
    .input-box();
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 14px;
    font-size: 13px;
    cursor: pointer;
  }
  .actions {
    .confirm-actions();
  }
  .cancel-btn {
    .secondary();
  }
  .save-btn {
    .primary();
  }
}
</style>
