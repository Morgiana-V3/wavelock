<template>
  <Dialog
    title="记录范围"
    hint="只影响本机代理的新增记录，暂停记录不会停用已启用的规则。独立窗口记录同源和匹配规则的请求。"
    @close="emit('close')"
  >
    <div
      v-if="state"
      class="view--record-options"
    >
      <div class="row">
        <h2 class="name">
          本机代理
          <Tooltip
            label="记录范围说明"
            text="仅命中时记录符合规则的请求和选中的 HTTPS 站点。全部请求包含所有经过本机代理的请求。两种方式都跳过「忽略请求」。"
          />
        </h2>
        <div
          class="scope"
          role="radiogroup"
          aria-label="记录范围"
        >
          <label
            v-for="option in scopes"
            :key="option.name"
            class="choice"
          >
            <input
              type="radio"
              class="radio"
              name="scope"
              :aria-label="option.name"
              :checked="isRecordingAll === option.all"
              :disabled="isBusy"
              @change="isRecordingAll = option.all"
            />
            {{ option.label }}
          </label>
        </div>
      </div>

      <div class="buttons">
        <button
          class="secondary-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          class="primary-btn"
          :disabled="isBusy"
          @click="save"
        >
          完成
        </button>
      </div>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 记录范围仅改变网络列表的收集条件，不改变转发规则。 */
import { computed, ref } from 'vue'
import Dialog from '@/renderer/component/Dialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { workbench } from '@/renderer/store/workbench'

const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const isRecordingAll = ref(state.value?.proxy.isRecordingAll ?? false)
const scopes = computed(() => [
  {
    name: '只记录命中规则的请求',
    label: state.value?.https.isEnabled ? '规则和调试站点' : '仅命中规则',
    all: false
  },
  { name: '记录通过代理的全部请求', label: '全部请求', all: true }
])

const save = async () => {
  const proxy = state.value?.proxy
  if (!proxy) return
  if (
    proxy.isRecordingAll === isRecordingAll.value ||
    (await run({ kind: 'configure', port: proxy.port, isRecordingAll: isRecordingAll.value }))
  )
    emit('close')
}
</script>
<style lang="less" scoped>
.view--record-options {
  .row,
  .name,
  .scope,
  .choice {
    display: flex;
    align-items: center;
  }
  .row {
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
  }
  .name {
    gap: 3px;
    font: 500 14px/22px var(--body);
  }
  .scope {
    padding: 3px;
    border-radius: 10px;
    background: var(--soft);
  }

  .choice {
    position: relative;
    justify-content: center;
    min-width: 98px;
    padding: 5px 14px;
    border-radius: 7px;
    font: 500 13px/20px var(--body);
    color: var(--muted);
    cursor: pointer;
    transition:
      color var(--speed),
      background var(--speed);

    &:hover {
      color: var(--ink);
    }

    &:has(:checked) {
      background: var(--paper);
      box-shadow: var(--segment-shadow);
      color: var(--ink);
    }

    &:has(:focus-visible) {
      outline: 2px solid var(--muted);
      outline-offset: 1px;
    }
  }

  .radio {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .buttons {
    .confirm-actions();
  }
  .primary-btn {
    .primary();
  }
  .secondary-btn {
    .secondary();
  }
}
</style>
