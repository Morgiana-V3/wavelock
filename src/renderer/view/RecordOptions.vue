<template>
  <Dialog
    title="记录范围"
    hint="只影响「网络请求」里记录哪些请求，不影响规则生效。更改后对新请求起作用。"
    @close="emit('close')"
  >
    <div
      v-if="state"
      class="view--record-options"
    >
      <div
        class="scopes"
        role="radiogroup"
        aria-label="记录范围"
      >
        <label
          v-for="option in scopes"
          :key="option.label"
          class="choice"
        >
          <input
            type="radio"
            class="radio"
            name="scope"
            :aria-label="option.label"
            :checked="isRecordingAll === option.all"
            :disabled="isBusy"
            @change="isRecordingAll = option.all"
          />
          <span class="text">
            <span class="name">{{ option.label }}</span>
            <span class="note">{{ option.note }}</span>
          </span>
        </label>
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
import { ref } from 'vue'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'

const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const isRecordingAll = ref(state.value?.proxy.isRecordingAll ?? false)
const scopes = [
  {
    label: '只记录相关请求',
    note: '命中规则的请求，以及「HTTPS 范围」里已解密的站点。调试浏览器的请求始终记录。',
    all: false
  },
  {
    label: '记录全部请求',
    note: '所有经过 WAVELOCK 的请求，包括 USB 手机。没有解密的 HTTPS 站点只显示域名。「系统代理」只接入规则里的域名和「HTTPS 范围」里的站点，其他网站不经过 WAVELOCK，也不会被记录。',
    all: true
  }
]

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
  .scopes {
    display: grid;
    gap: 8px;
  }

  .choice {
    display: flex;
    gap: 10px;
    padding: 12px 14px;
    border: var(--border);
    border-radius: 8px;
    cursor: pointer;
    transition:
      border-color var(--speed),
      background var(--speed);

    &:hover {
      background: var(--rail);
    }

    &:has(:checked) {
      border-color: var(--accent);
      background: var(--accent-soft);
    }

    &:has(:focus-visible) {
      box-shadow: var(--ring);
    }
  }

  .radio {
    flex-shrink: 0;
    width: 15px;
    height: 15px;
    margin: 3px 0 0;
    outline: none;
  }

  .text {
    display: grid;
    gap: 2px;
  }

  .name {
    font: 500 14px/21px var(--body);
    color: var(--ink);
  }

  .note {
    font: 12px/19px var(--body);
    color: var(--muted);
  }

  .buttons {
    .confirm-actions();
  }

  .secondary-btn {
    .secondary();
  }

  .primary-btn {
    .primary();
  }
}
</style>
