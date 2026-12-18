<template>
  <Dialog
    title="本次字段修改"
    is-wide
    hint="关闭 HTTPS 或切换环境后，所有临时字段修改都会恢复。"
    @close="emit('close')"
  >
    <div class="view--field-changes">
      <div
        v-for="item in state?.responseEdits"
        :key="item.key"
        class="row"
      >
        <code
          class="value"
          :data-tip="item.key"
        >
          {{ item.key }}
        </code>
        <button
          class="restore-btn"
          :disabled="isBusy"
          @click="restore(item.key)"
        >
          恢复 {{ item.fields.length }} 项
        </button>
      </div>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 网络页集中管理已经生效的临时响应修改。 */
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'
const { state, run, isBusy } = workbench
const emit = defineEmits<{ close: [] }>()
const restore = async (key: string) => {
  if ((await run({ kind: 'removeFields', key })) && !state.value?.responseEdits.length) emit('close')
}
</script>
<style lang="less" scoped>
.view--field-changes {
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-block: 6px;
    & + .row {
      border-top: var(--hairline);
    }
  }
  .value {
    .ellipsis();
    font: 13px/22px var(--mono);
  }
  .restore-btn {
    .secondary();
  }
}
</style>
