<template>
  <Dialog
    v-if="target"
    title="独立窗口"
    @close="emit('close')"
  >
    <section
      class="view--target-bar"
      aria-label="当前调试目标"
    >
      <div class="target">
        <AppWindow :size="17" />
        <span
          class="url"
          :data-tip="target.url"
        >
          {{ target.isDemo ? '本地示例 · 午夜鲸声' : target.url }}
        </span>
        <button
          v-if="target.hasWindow"
          class="icon-btn"
          aria-label="重新加载目标"
          data-tip="重新加载目标 · F5"
          @click="run({ kind: 'reload' })"
        >
          <RefreshCw :size="15" />
        </button>
        <button
          v-if="target.hasWindow"
          class="icon-btn"
          :aria-label="toolsLabel"
          :data-tip="toolsLabel + ' · F12'"
          :aria-pressed="target.isDevToolsOpen"
          @click="run({ kind: 'devTools' })"
        >
          <SquareTerminal :size="17" />
        </button>
      </div>
      <div class="actions">
        <button
          class="stop-btn"
          :disabled="isBusy"
          @click="finish"
        >
          <Square
            :size="11"
            fill="currentColor"
          />
          结束独立调试
        </button>
        <button
          class="open-btn"
          :disabled="isBusy"
          @click="show"
        >
          {{ target.hasWindow ? '回到独立窗口' : '重开窗口' }}
          <ArrowUpRight :size="15" />
        </button>
      </div>
    </section>
  </Dialog>
  <ConfirmDialog
    v-if="isConfirming"
    title="结束独立调试？"
    action="确认结束"
    :is-busy="isBusy"
    @close="isConfirming = false"
    @confirm="stop"
  >
    将关闭独立窗口和手机共享，清空本次 {{ sessionCount }} 条记录。本机代理和它的记录会保留。
  </ConfirmDialog>
</template>
<script lang="ts" setup>
/** 独立调试的控制只影响独立窗口与它共享的本地网页。 */
import { computed, ref } from 'vue'
import { AppWindow, ArrowUpRight, RefreshCw, Square, SquareTerminal } from 'lucide-vue-next'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'

const emit = defineEmits<{ close: [] }>()
const { state, target, requests, run, isBusy } = workbench
const isConfirming = ref(false)
const sessionCount = computed(() => requests.value.filter((item) => item.source !== 'proxy').length)
const toolsLabel = computed(() => (target.value?.isDevToolsOpen ? '关闭开发者工具' : '打开开发者工具'))
const show = async () => {
  if (await run({ kind: 'show' })) emit('close')
}
const stop = async () => {
  await run({ kind: 'stop' })
}
const finish = () => {
  if (sessionCount.value || state.value?.mobile) isConfirming.value = true
  else void stop()
}
</script>
<style lang="less" scoped>
.view--target-bar {
  .target {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border: var(--hairline);
    border-radius: 10px;
    background: var(--rail);
    color: var(--muted);
    .url {
      .ellipsis();
      flex: 1;
      font: 13px/20px var(--mono);
      color: var(--ink);
    }
  }
  .icon-btn {
    .icon-btn();
  }
  .actions {
    .confirm-actions();
    justify-content: space-between;
  }
  .stop-btn {
    .secondary();
  }
  .open-btn {
    .primary();
  }
}
</style>
