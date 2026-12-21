<template>
  <section
    v-if="state"
    class="view--network-bar"
    aria-label="网络请求操作"
  >
    <h1 class="title">网络请求</h1>
    <button
      class="choice-btn"
      aria-label="记录范围"
      :data-tip="'本机代理 · ' + scope"
      @click="dialog = 'record'"
    >
      <ListFilter :size="16" />
      <span class="scope">记录范围</span>
      <ChevronDown :size="13" />
    </button>
    <div class="tools">
      <button
        v-if="state.responseEdits.length"
        class="choice-btn"
        aria-label="本次字段修改"
        data-tip="本次字段修改"
        @click="dialog = 'edits'"
      >
        <FilePenLine :size="16" />
        {{ state.responseEdits.length }}
      </button>
      <button
        class="choice-btn"
        aria-label="独立窗口"
        :data-tip="target ? '独立窗口 · ' + target.url : '用独立窗口打开网页或本地示例'"
        @click="dialog = 'target'"
      >
        <AppWindow :size="16" />
        <span class="label">独立窗口</span>
        <span
          v-if="target"
          class="dot"
          :class="{ 'is-on': target.hasWindow }"
        />
      </button>
      <button
        class="choice-btn"
        aria-label="手机调试"
        data-tip="手机调试"
        @click="dialog = state.mobile ? 'mobile' : 'chooseMobile'"
      >
        <Smartphone :size="16" />
        <span class="label">手机调试</span>
        <span
          v-if="state.mobile"
          class="dot"
          :class="{ 'is-on': state.mobile.isPaired }"
        />
      </button>
      <button
        v-if="state.proxy.isRunning || target || state.isPaused"
        class="pause-btn"
        :class="{ 'is-paused': state.isPaused }"
        :disabled="isBusy"
        :data-tip="state.isPaused ? '恢复记录新请求' : '只暂停记录，代理和规则仍生效'"
        @click="run({ kind: 'pause' })"
      >
        <component
          :is="state.isPaused ? Play : Pause"
          :size="13"
          fill="currentColor"
        />
        {{ state.isPaused ? '继续记录' : '暂停记录' }}
      </button>
    </div>
  </section>
  <RecordOptions
    v-if="dialog === 'record'"
    @close="dialog = null"
  />
  <FieldChanges
    v-if="dialog === 'edits'"
    @close="dialog = null"
  />
  <Dialog
    v-if="dialog === 'chooseMobile'"
    title="手机调试"
    @close="dialog = null"
  >
    <div class="mobile-options">
      <button @click="dialog = 'lan'">
        <Smartphone :size="17" />
        手机系统代理
      </button>
      <button @click="dialog = 'mobile'">
        <AppWindow :size="17" />
        共享本地网页
      </button>
    </div>
  </Dialog>
  <DebugDialog
    v-if="dialog === 'lan'"
    initial="lan"
    :ids="[]"
    @close="dialog = null"
  />
  <TargetStart
    v-if="!target && (dialog === 'target' || dialog === 'mobile')"
    :is-mobile="dialog === 'mobile'"
    @close="dialog = null"
  />
  <TargetBar
    v-else-if="target && dialog === 'target'"
    @close="dialog = null"
  />
  <MobileConnect
    v-else-if="target && dialog === 'mobile'"
    @close="dialog = null"
  />
</template>
<script lang="ts" setup>
/** 请求来源、记录状态、临时修改仅在网络请求页面可见。 */
import { computed, ref, watch } from 'vue'
import { AppWindow, ChevronDown, FilePenLine, ListFilter, Pause, Play, Smartphone } from 'lucide-vue-next'
import { workbench } from '@/renderer/store/workbench'
import FieldChanges from './FieldChanges.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import DebugDialog from './DebugDialog.vue'
import MobileConnect from './MobileConnect.vue'
import RecordOptions from './RecordOptions.vue'
import TargetBar from './TargetBar.vue'
import TargetStart from './TargetStart.vue'

const { state, target, run, isBusy } = workbench
const dialog = ref<'record' | 'edits' | 'target' | 'mobile' | 'lan' | 'chooseMobile' | null>(null)
const scope = computed(() => {
  if (state.value?.proxy.isRecordingAll) return '全部代理请求'
  return state.value?.https.isEnabled ? '规则和调试站点' : '仅命中规则'
})
// 目标开始或结束后关闭独立窗口弹窗，手机入口则在启动后转到共享选项。
watch(
  () => Boolean(target.value),
  () => {
    if (dialog.value === 'target') dialog.value = null
  }
)
const open = (value: 'record' | 'edits' | 'target' | 'mobile') => {
  dialog.value = value
}
defineExpose({ open })
</script>
<style lang="less" scoped>
.mobile-options {
  display: grid;
  gap: 6px;
  button {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px;
    border: var(--hairline);
    border-radius: 10px;
    &:hover {
      background: var(--rail);
    }
  }
}
.view--network-bar {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 14px;
  min-width: 0;

  .title {
    flex-shrink: 0;
    margin-left: 6px;
    .page-title();
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }
  .choice-btn {
    .action();
    padding-inline: 9px;
    color: var(--muted);
    -webkit-app-region: no-drag;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--subtle);
    &.is-on {
      background: var(--recording);
    }
  }
  .pause-btn {
    .secondary();
    margin-left: 6px;
    -webkit-app-region: no-drag;
    &.is-paused {
      .primary();
    }
  }
  @media (max-width: 1070px) {
    gap: 6px;
    .label {
      display: none;
    }
    .tools {
      gap: 1px;
    }
  }
  @media (max-width: 930px) {
    .scope {
      display: none;
    }
    .choice-btn {
      padding-inline: 6px;
    }
  }
}
</style>
